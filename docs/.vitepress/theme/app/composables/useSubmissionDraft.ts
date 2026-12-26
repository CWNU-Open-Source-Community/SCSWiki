import {
  getCurrentInstance,
  onBeforeUnmount,
  onMounted,
  readonly,
  ref,
  unref,
  watch,
  type ComputedRef,
  type Ref,
} from 'vue';
import {
  payloadSchemaByType,
  type PayloadOf,
  type SubmissionType,
} from '@scswiki/shared/contracts/submissions';
import {
  submissionResponseSchema,
  type SubmissionDetail,
} from '@scswiki/shared/contracts/submission-endpoints';
import { validationDetailsSchema } from '@scswiki/shared/contracts/common';
import { ROUTES } from '@scswiki/shared/routes';
import { ApiError, useApi } from '../../api/client';
import { QUERY_CHANGE_EVENT } from './useQueryParams';

export type DraftSaveState = 'idle' | 'dirty' | 'saved-local' | 'saving' | 'saved-remote' | 'error';

export const DRAFT_STORAGE_PREFIX = 'scs:draft:v1:';
export const DRAFT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type StoredLocalDraft<P = unknown> = {
  version: 1;
  savedAt: number;
  submissionId: string | null;
  lockVersion: number;
  creditMode: 'public' | 'anonymous';
  payload: P;
};

function resolveDefaultStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function buildDraftStorageKey(type: SubmissionType, contextKey: string): string {
  const normalizedContext = contextKey.trim() || 'new';
  return `${DRAFT_STORAGE_PREFIX}${type}:${normalizedContext}`;
}

export function readLocalDraft<P>(
  key: string,
  nowMs = Date.now(),
  storage: Storage | null | undefined = undefined,
): StoredLocalDraft<P> | null {
  const store = storage === undefined ? resolveDefaultStorage() : storage;
  if (!store) return null;

  try {
    const raw = store.getItem(key);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as Partial<StoredLocalDraft<P>>;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.version !== 1 ||
      typeof parsed.savedAt !== 'number' ||
      !Number.isFinite(parsed.savedAt) ||
      !parsed.payload ||
      typeof parsed.payload !== 'object'
    ) {
      try {
        store.removeItem(key);
      } catch {
        // Ignore removal failure.
      }
      return null;
    }

    if (nowMs - parsed.savedAt > DRAFT_TTL_MS) {
      try {
        store.removeItem(key);
      } catch {
        // Ignore removal failure.
      }
      return null;
    }

    return {
      version: 1,
      savedAt: parsed.savedAt,
      submissionId: typeof parsed.submissionId === 'string' ? parsed.submissionId : null,
      lockVersion:
        typeof parsed.lockVersion === 'number' && parsed.lockVersion >= 1 ? parsed.lockVersion : 1,
      creditMode: parsed.creditMode === 'anonymous' ? 'anonymous' : 'public',
      payload: parsed.payload,
    };
  } catch {
    return null;
  }
}

export function writeLocalDraft<P>(
  key: string,
  draft: {
    submissionId?: string | null;
    lockVersion?: number;
    creditMode?: 'public' | 'anonymous';
    payload: P;
    savedAt?: number;
  },
  storage: Storage | null | undefined = undefined,
): boolean {
  const store = storage === undefined ? resolveDefaultStorage() : storage;
  if (!store) return false;

  const record: StoredLocalDraft<P> = {
    version: 1,
    savedAt: draft.savedAt ?? Date.now(),
    submissionId: draft.submissionId ?? null,
    lockVersion: draft.lockVersion && draft.lockVersion >= 1 ? draft.lockVersion : 1,
    creditMode: draft.creditMode ?? 'public',
    payload: draft.payload,
  };

  try {
    store.setItem(key, JSON.stringify(record));
    return true;
  } catch {
    // Handles QuotaExceededError / SecurityError gracefully without crashing user input.
    return false;
  }
}

export function clearLocalDraft(
  key: string,
  storage: Storage | null | undefined = undefined,
): void {
  const store = storage === undefined ? resolveDefaultStorage() : storage;
  if (!store) return;
  try {
    store.removeItem(key);
  } catch {
    // Ignore blocked storage.
  }
}

function normalizeTextNodes(node: unknown, path = ''): unknown {
  if (typeof node === 'string') {
    const nfc = node.normalize('NFC');
    // F4.5: `quote` and `replacement` in quick_fix are exact source text and must not be trimmed.
    if (path === 'quote' || path === 'replacement') {
      return nfc;
    }
    return nfc.trim();
  }
  if (Array.isArray(node)) {
    return node.map((item, idx) => normalizeTextNodes(item, path ? `${path}.${idx}` : String(idx)));
  }
  if (node && typeof node === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(node)) {
      const childPath = path ? `${path}.${key}` : key;
      result[key] = normalizeTextNodes(val, childPath);
    }
    return result;
  }
  return node;
}

function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `draft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export type UseSubmissionDraftOptions<T extends SubmissionType> = {
  type: T;
  contextKey: string | Ref<string> | ComputedRef<string>;
  initial: () => PayloadOf<T>;
  debounceMs?: number;
};

export type SubmitDraftOptions = {
  confirmPrivacy?: boolean;
  confirmLicense?: boolean;
  creditMode?: 'public' | 'anonymous';
};

export function useSubmissionDraft<T extends SubmissionType>(
  options: UseSubmissionDraftOptions<T>,
) {
  const debounceMs = options.debounceMs ?? 800;
  const value = ref<PayloadOf<T>>(options.initial()) as Ref<PayloadOf<T>>;
  const creditMode = ref<'public' | 'anonymous'>('public');
  const submissionIdRef = ref<string | null>(null);
  const lockVersionRef = ref(1);
  const remoteDetailRef = ref<SubmissionDetail | null>(null);
  const saveStateRef = ref<DraftSaveState>('idle');
  const restoredRef = ref(false);
  const loadingRemoteRef = ref(false);
  const authExpiredRef = ref(false);
  const conflictErrorRef = ref<ApiError | null>(null);
  const errorsRef = ref<Record<string, string>>({});

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let suppressDirtyWatch = false;
  let loadedQueryDraftId: string | null = null;

  const getStorageKey = () => buildDraftStorageKey(options.type, unref(options.contextKey));

  function applyPayloadSilently(nextPayload: PayloadOf<T>, nextCredit?: 'public' | 'anonymous') {
    suppressDirtyWatch = true;
    value.value = nextPayload;
    if (nextCredit) {
      creditMode.value = nextCredit;
    }
    queueMicrotask(() => {
      suppressDirtyWatch = false;
    });
  }

  function flushLocalSave(): boolean {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    const ok = writeLocalDraft(getStorageKey(), {
      submissionId: submissionIdRef.value,
      lockVersion: lockVersionRef.value,
      creditMode: creditMode.value,
      payload: value.value,
    });
    if (ok && saveStateRef.value === 'dirty') {
      saveStateRef.value = 'saved-local';
    }
    return ok;
  }

  function restoreFromLocalStorage(): boolean {
    const stored = readLocalDraft<PayloadOf<T>>(getStorageKey());
    if (!stored) return false;

    const merged = {
      ...options.initial(),
      ...stored.payload,
      type: options.type,
    } as PayloadOf<T>;

    submissionIdRef.value = stored.submissionId;
    lockVersionRef.value = stored.lockVersion;
    restoredRef.value = true;
    saveStateRef.value = 'saved-local';
    applyPayloadSilently(merged, stored.creditMode);
    return true;
  }

  async function loadRemoteDraft(id: string): Promise<SubmissionDetail | null> {
    const trimmedId = id.trim();
    if (!trimmedId || typeof window === 'undefined') return null;

    loadingRemoteRef.value = true;
    try {
      const detail = await useApi().request(ROUTES.submission(trimmedId), {
        method: 'GET',
        schema: submissionResponseSchema,
      });

      if (
        detail.type !== options.type ||
        (detail.status !== 'draft' && detail.status !== 'changes_requested')
      ) {
        return null;
      }

      remoteDetailRef.value = detail;
      submissionIdRef.value = detail.id;
      lockVersionRef.value = detail.lockVersion;

      // Preserve newer local draft edits for the exact same submissionId if present.
      const local = readLocalDraft<PayloadOf<T>>(getStorageKey());
      const remoteUpdatedMs = Date.parse(detail.updatedAt);
      if (
        local &&
        local.submissionId === detail.id &&
        Number.isFinite(remoteUpdatedMs) &&
        local.savedAt > remoteUpdatedMs
      ) {
        restoredRef.value = true;
        saveStateRef.value = 'saved-local';
        applyPayloadSilently(
          {
            ...options.initial(),
            ...local.payload,
            type: options.type,
          } as PayloadOf<T>,
          local.creditMode,
        );
      } else {
        const merged = {
          ...options.initial(),
          ...(detail.payload as Partial<PayloadOf<T>>),
          type: options.type,
        } as PayloadOf<T>;
        restoredRef.value = false;
        saveStateRef.value = 'saved-remote';
        applyPayloadSilently(merged, detail.creditMode);
      }

      return detail;
    } catch (err) {
      if (err instanceof ApiError && err.kind === 'unauthenticated') {
        authExpiredRef.value = true;
      }
      return null;
    } finally {
      loadingRemoteRef.value = false;
    }
  }

  function computeValidationErrors(): Record<string, string> {
    const schema = payloadSchemaByType[options.type];
    const normalized = normalizeTextNodes(value.value);
    const parsed = schema.safeParse(normalized);
    if (parsed.success) {
      return {};
    }
    const nextErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.length > 0 ? issue.path.map(String).join('.') : '_form';
      if (!nextErrors[key]) {
        nextErrors[key] = issue.message;
      }
    }
    return nextErrors;
  }

  function validate(): boolean {
    const nextErrors = computeValidationErrors();
    errorsRef.value = nextErrors;
    return Object.keys(nextErrors).length === 0;
  }

  function validateField(fieldPath: string): boolean {
    const all = computeValidationErrors();
    const next = { ...errorsRef.value };
    // Clear previous errors matching this field or its nested children, then re-apply if still invalid.
    for (const existingKey of Object.keys(next)) {
      if (existingKey === fieldPath || existingKey.startsWith(`${fieldPath}.`)) {
        delete next[existingKey];
      }
    }
    let valid = true;
    for (const [key, msg] of Object.entries(all)) {
      if (key === fieldPath || key.startsWith(`${fieldPath}.`)) {
        next[key] = msg;
        valid = false;
      }
    }
    errorsRef.value = next;
    return valid;
  }

  function clearFieldError(fieldPath: string): void {
    if (!errorsRef.value[fieldPath]) return;
    const next = { ...errorsRef.value };
    delete next[fieldPath];
    errorsRef.value = next;
  }

  function setFieldErrors(customErrors: Record<string, string>): void {
    errorsRef.value = { ...errorsRef.value, ...customErrors };
  }

  function applyServerValidationDetails(details: unknown): void {
    const parsed = validationDetailsSchema.safeParse(details);
    if (!parsed.success) return;
    const mapped: Record<string, string> = { ...errorsRef.value };
    for (const issue of parsed.data.issues) {
      const cleanPath = issue.path.replace(/^payload\./, '') || '_form';
      if (!mapped[cleanPath]) {
        mapped[cleanPath] = issue.message;
      }
    }
    errorsRef.value = mapped;
  }

  async function saveRemote(): Promise<string> {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }

    authExpiredRef.value = false;
    conflictErrorRef.value = null;
    saveStateRef.value = 'saving';

    const normalizedPayload = normalizeTextNodes(value.value) as PayloadOf<T>;

    try {
      let detail: SubmissionDetail;
      if (!submissionIdRef.value) {
        detail = await useApi().request(ROUTES.submissions, {
          method: 'POST',
          body: {
            creditMode: creditMode.value,
            payload: normalizedPayload,
          },
          idempotencyKey: newIdempotencyKey(),
          schema: submissionResponseSchema,
        });
      } else {
        detail = await useApi().request(ROUTES.submission(submissionIdRef.value), {
          method: 'PATCH',
          body: {
            lockVersion: lockVersionRef.value,
            creditMode: creditMode.value,
            payload: normalizedPayload,
          },
          schema: submissionResponseSchema,
        });
      }

      submissionIdRef.value = detail.id;
      lockVersionRef.value = detail.lockVersion;
      remoteDetailRef.value = detail;
      saveStateRef.value = 'saved-remote';

      writeLocalDraft(getStorageKey(), {
        submissionId: detail.id,
        lockVersion: detail.lockVersion,
        creditMode: creditMode.value,
        payload: value.value,
      });

      return detail.id;
    } catch (err) {
      // Persist locally first so zero text is ever lost on 401 / offline / conflict.
      writeLocalDraft(getStorageKey(), {
        submissionId: submissionIdRef.value,
        lockVersion: lockVersionRef.value,
        creditMode: creditMode.value,
        payload: value.value,
      });

      if (err instanceof ApiError) {
        if (err.kind === 'unauthenticated') {
          authExpiredRef.value = true;
          saveStateRef.value = 'saved-local';
          throw err;
        }
        if (err.code === 'version_conflict') {
          conflictErrorRef.value = err;
        }
        if (err.code === 'validation_failed') {
          applyServerValidationDetails(err.details);
        }
      }

      saveStateRef.value = 'error';
      throw err;
    }
  }

  async function reloadRemote(): Promise<void> {
    if (!submissionIdRef.value) return;
    conflictErrorRef.value = null;
    const detail = await useApi().request(ROUTES.submission(submissionIdRef.value), {
      method: 'GET',
      schema: submissionResponseSchema,
    });
    remoteDetailRef.value = detail;
    lockVersionRef.value = detail.lockVersion;
    const merged = {
      ...options.initial(),
      ...(detail.payload as Partial<PayloadOf<T>>),
      type: options.type,
    } as PayloadOf<T>;
    applyPayloadSilently(merged, detail.creditMode);
    writeLocalDraft(getStorageKey(), {
      submissionId: detail.id,
      lockVersion: detail.lockVersion,
      creditMode: detail.creditMode,
      payload: merged,
    });
    saveStateRef.value = 'saved-remote';
  }

  async function keepLocal(): Promise<void> {
    if (!submissionIdRef.value) return;
    const detail = await useApi().request(ROUTES.submission(submissionIdRef.value), {
      method: 'GET',
      schema: submissionResponseSchema,
    });
    lockVersionRef.value = detail.lockVersion;
    conflictErrorRef.value = null;
    await saveRemote();
  }

  async function submit(submitOpts?: SubmitDraftOptions): Promise<SubmissionDetail> {
    if (submitOpts?.creditMode) {
      creditMode.value = submitOpts.creditMode;
    }

    const payloadOk = validate();
    const nextErrors = { ...errorsRef.value };
    if (submitOpts?.confirmPrivacy === false) {
      nextErrors.confirmPrivacy = '请勾选确认不包含个人隐私或内部涉密信息';
    }
    if (submitOpts?.confirmLicense === false) {
      nextErrors.confirmLicense = '请勾选同意内容发布授权协议';
    }
    errorsRef.value = nextErrors;

    if (!payloadOk || Object.keys(nextErrors).length > 0) {
      throw new ApiError({
        kind: 'validation',
        status: 400,
        code: 'validation_failed',
        serverMessage: '请先检查并修正表单中未通过校验的字段。',
      });
    }

    applyPayloadSilently(normalizeTextNodes(value.value) as PayloadOf<T>);
    const id = await saveRemote();

    try {
      const submitted = await useApi().request(ROUTES.submissionSubmit(id), {
        method: 'POST',
        body: {
          lockVersion: lockVersionRef.value,
          confirmPrivacy: true,
          confirmLicense: true,
        },
        idempotencyKey: newIdempotencyKey(),
        schema: submissionResponseSchema,
      });

      lockVersionRef.value = submitted.lockVersion;
      remoteDetailRef.value = submitted;
      clearLocalDraft(getStorageKey());
      restoredRef.value = false;
      saveStateRef.value = 'idle';
      return submitted;
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.kind === 'unauthenticated') {
          authExpiredRef.value = true;
          flushLocalSave();
        } else if (err.code === 'version_conflict') {
          conflictErrorRef.value = err;
        } else if (err.code === 'validation_failed') {
          applyServerValidationDetails(err.details);
        }
      }
      saveStateRef.value = 'error';
      throw err;
    }
  }

  function discard(): void {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    clearLocalDraft(getStorageKey());
    submissionIdRef.value = null;
    lockVersionRef.value = 1;
    remoteDetailRef.value = null;
    errorsRef.value = {};
    restoredRef.value = false;
    authExpiredRef.value = false;
    conflictErrorRef.value = null;
    saveStateRef.value = 'idle';
    applyPayloadSilently(options.initial(), 'public');
  }

  watch(
    [value, creditMode],
    () => {
      if (suppressDirtyWatch || typeof window === 'undefined') return;
      saveStateRef.value = 'dirty';
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        const ok = writeLocalDraft(getStorageKey(), {
          submissionId: submissionIdRef.value,
          lockVersion: lockVersionRef.value,
          creditMode: creditMode.value,
          payload: value.value,
        });
        if (ok && saveStateRef.value === 'dirty') {
          saveStateRef.value = 'saved-local';
        }
      }, debounceMs);
    },
    { deep: true },
  );

  const checkDraftParam = () => {
    if (typeof window === 'undefined') return;
    const draftId = new URLSearchParams(window.location.search).get('draft')?.trim() ?? '';
    if (draftId && draftId !== loadedQueryDraftId) {
      loadedQueryDraftId = draftId;
      void loadRemoteDraft(draftId);
    }
  };

  const handleBeforeUnload = (event: BeforeUnloadEvent) => {
    if (saveStateRef.value === 'dirty' || saveStateRef.value === 'saving') {
      flushLocalSave();
      event.preventDefault();
    }
  };

  if (getCurrentInstance()) {
    onMounted(() => {
      const draftId = new URLSearchParams(window.location.search).get('draft')?.trim() ?? '';
      if (draftId) {
        loadedQueryDraftId = draftId;
        void loadRemoteDraft(draftId);
      } else {
        restoreFromLocalStorage();
      }
      window.addEventListener('beforeunload', handleBeforeUnload);
      window.addEventListener('popstate', checkDraftParam);
      window.addEventListener(QUERY_CHANGE_EVENT, checkDraftParam);
    });

    onBeforeUnmount(() => {
      if (debounceTimer) {
        flushLocalSave();
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('beforeunload', handleBeforeUnload);
        window.removeEventListener('popstate', checkDraftParam);
        window.removeEventListener(QUERY_CHANGE_EVENT, checkDraftParam);
      }
    });
  } else if (typeof window !== 'undefined') {
    restoreFromLocalStorage();
  }

  return {
    value,
    creditMode,
    submissionId: readonly(submissionIdRef),
    lockVersion: readonly(lockVersionRef),
    remoteDetail: readonly(remoteDetailRef),
    loadingRemoteDraft: readonly(loadingRemoteRef),
    authExpired: readonly(authExpiredRef),
    conflictError: readonly(conflictErrorRef),
    saveState: readonly(saveStateRef),
    restored: readonly(restoredRef),
    errors: readonly(errorsRef),
    validate,
    validateField,
    clearFieldError,
    setFieldErrors,
    loadRemoteDraft,
    reloadRemote,
    keepLocal,
    saveRemote,
    submit,
    discard,
  };
}
