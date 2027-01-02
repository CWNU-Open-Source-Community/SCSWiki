<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, useId, watch } from 'vue';
import type { PayloadOf } from '@scswiki/shared/contracts/submissions';
import type { SubmissionDetail } from '@scswiki/shared/contracts/submission-endpoints';
import { uploadPolicy } from '@scswiki/shared/upload-policy';
import { courseAliases, normalizeSearchText } from '../../../course-search';
import { courseMaterials } from '../../../materials';
import { apiAvailable, withSiteBase } from '../../api/base';
import { ApiError } from '../../api/client';
import { useQueryParams } from '../composables/useQueryParams';
import { useSession } from '../composables/useSession';
import { useSubmissionDraft } from '../composables/useSubmissionDraft';
import { useUpload, type UploadItem } from '../composables/useUpload';
import FieldRow from '../ui/FieldRow.vue';
import FileUploader from '../ui/FileUploader.vue';
import FormShell from '../ui/FormShell.vue';
import FormTypeTabs from '../ui/FormTypeTabs.vue';
import StateBlock from '../ui/StateBlock.vue';

type CourseKey = keyof typeof courseMaterials;

type FileMetaState = {
  title: string;
  rolePreset: string;
  roleCustom: string;
};

const ROLE_PRESETS = ['试卷', '答案', '笔记', '实验报告', '源码'] as const;

const SEMESTER_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '2026-Fall', label: '2026-2027 学年秋' },
  { value: '2026-Spring', label: '2025-2026 学年春' },
  { value: '2025-Fall', label: '2025-2026 学年秋' },
  { value: '2025-Spring', label: '2024-2025 学年春' },
  { value: '2024-Fall', label: '2024-2025 学年秋' },
  { value: '2024-Spring', label: '2023-2024 学年春' },
  { value: '2023-Fall', label: '2023-2024 学年秋' },
];

const FIELD_LABELS: Record<string, string> = {
  courseKey: '所属课程',
  semester: '学年学期',
  category: '资料类型',
  title: '资料名称',
  description: '资料说明',
  'rights.basis': '授权方式',
  'rights.statement': '授权与来源说明',
  'rights.sourceName': '公开来源名称',
  'rights.sourceUrl': '公开来源链接',
  files: '上传资料文件',
  note: '给审核员的说明',
  confirmPrivacy: '个人信息脱敏确认',
  confirmLicense: '资料原创与合法授权确认',
};

const uid = useId();
const courseFilterId = `scs-course-filter-${uid}`;

const session = useSession();
const query = useQueryParams(['course', 'draft'] as const);

const courseEntries = Object.entries(courseMaterials).map(([key, course]) => ({
  key: key as CourseKey,
  title: course.title,
  searchTerms: [key, course.title, ...(courseAliases[key] ?? [])].map(normalizeSearchText),
}));

function isValidCourseKey(raw: string): raw is CourseKey {
  return Boolean(raw && Object.hasOwn(courseMaterials, raw));
}

function defaultCourseKey(): CourseKey {
  const fromQuery = query.values.value.course.trim();
  if (isValidCourseKey(fromQuery)) {
    return fromQuery;
  }
  return isValidCourseKey('computer-os') ? 'computer-os' : courseEntries[0]!.key;
}

function defaultCategoryForCourse(key: string): string {
  if (isValidCourseKey(key)) {
    return courseMaterials[key].categories[0]?.title ?? '知识点笔记';
  }
  return '知识点笔记';
}

function createInitialPayload(): PayloadOf<'course_material'> {
  const courseKey = defaultCourseKey();
  return {
    type: 'course_material',
    courseKey,
    category: defaultCategoryForCourse(courseKey),
    title: '',
    description: '',
    semester: undefined,
    files: [],
    rights: {
      basis: 'author',
      statement: '',
    },
    note: undefined,
  };
}

const contextKey = computed(() => {
  const fromQuery = query.values.value.course.trim();
  if (isValidCourseKey(fromQuery)) return fromQuery;
  return 'new';
});

const draft = useSubmissionDraft({
  type: 'course_material',
  contextKey,
  initial: createInitialPayload,
});

const upload = useUpload({
  ensureSubmissionId: async () => draft.submissionId.value ?? (await draft.saveRemote()),
  policy: uploadPolicy,
});

const courseSearch = ref('');
const confirmPrivacy = ref(false);
const confirmLicense = ref(false);
const submitting = ref(false);
const cooldownSeconds = ref(0);
const actionError = ref<string | null>(null);
const loginRequiredBanner = ref(false);
const submittedResult = ref<SubmissionDetail | null>(null);
const fileMetaByKey = reactive<Record<string, FileMetaState>>({});

const filteredCourses = computed(() => {
  const q = normalizeSearchText(courseSearch.value);
  if (!q) return courseEntries;
  return courseEntries.filter(
    (c) => c.key === draft.value.value.courseKey || c.searchTerms.some((term) => term.includes(q)),
  );
});

const activeCategories = computed(() => {
  const key = draft.value.value.courseKey;
  if (isValidCourseKey(key)) {
    return courseMaterials[key].categories;
  }
  return [
    { title: '知识点笔记', description: '章节知识点、复习提纲和概念梳理。', resources: [] },
    { title: '实验资料', description: '实验指导、实验报告参考结构与源码。', resources: [] },
    { title: '试题资料', description: '历年试卷、练习题和对应参考答案。', resources: [] },
  ];
});

const semesterValue = computed<string>({
  get: () => draft.value.value.semester ?? '',
  set: (val) => {
    draft.value.value.semester = val ? val : undefined;
    draft.clearFieldError('semester');
  },
});

const noteValue = computed<string>({
  get: () => draft.value.value.note ?? '',
  set: (val) => {
    draft.value.value.note = val ? val : undefined;
    draft.clearFieldError('note');
  },
});

const sourceNameValue = computed<string>({
  get: () => draft.value.value.rights.sourceName ?? '',
  set: (val) => {
    draft.value.value.rights.sourceName = val ? val : undefined;
    draft.clearFieldError('rights.sourceName');
  },
});

const sourceUrlValue = computed<string>({
  get: () => draft.value.value.rights.sourceUrl ?? '',
  set: (val) => {
    draft.value.value.rights.sourceUrl = val ? val : undefined;
    draft.clearFieldError('rights.sourceUrl');
  },
});

function deriveDefaultFileTitle(fileName: string): string {
  const base = fileName
    .replace(/\.[^.]+$/, '')
    .replace(/[<>{}`\u0000-\u001f]/g, ' ')
    .trim();
  if (base.length >= 2) {
    return base.slice(0, 60);
  }
  const fallback = fileName.replace(/[<>{}`\u0000-\u001f]/g, ' ').trim();
  return (fallback.length >= 2 ? fallback : `附件-${fallback || '资料'}`).slice(0, 60);
}

function metaKeyOf(item: UploadItem): string {
  return item.attachmentId ?? item.localId;
}

function ensureFileMeta(item: UploadItem): FileMetaState {
  const key = metaKeyOf(item);
  if (!fileMetaByKey[key]) {
    const fromLocal = fileMetaByKey[item.localId];
    if (fromLocal) {
      fileMetaByKey[key] = fromLocal;
    } else {
      const existingInPayload = item.attachmentId
        ? draft.value.value.files.find((f) => f.attachmentId === item.attachmentId)
        : undefined;
      const existingRole = existingInPayload?.role ?? '';
      const isPreset = (ROLE_PRESETS as readonly string[]).includes(existingRole);

      fileMetaByKey[key] = {
        title: existingInPayload?.title || deriveDefaultFileTitle(item.name),
        rolePreset: !existingRole ? '' : isPreset ? existingRole : '其他',
        roleCustom: !existingRole || isPreset ? '' : existingRole,
      };
    }
  }
  return fileMetaByKey[key]!;
}

function resolvedRoleOf(meta: FileMetaState): string | undefined {
  if (!meta.rolePreset) return undefined;
  if (meta.rolePreset === '其他') {
    const custom = meta.roleCustom.trim();
    return custom ? custom : undefined;
  }
  return meta.rolePreset;
}

function syncReadyFilesToPayload(): void {
  const readyItems = upload.items.value.filter(
    (item) => item.phase === 'ready' && Boolean(item.attachmentId),
  );

  draft.value.value.files = readyItems.map((item) => {
    const meta = ensureFileMeta(item);
    const role = resolvedRoleOf(meta);
    return {
      attachmentId: item.attachmentId!,
      title: meta.title,
      ...(role ? { role } : {}),
    };
  });

  if (readyItems.length > 0) {
    draft.clearFieldError('files');
  }
}

watch(
  () => upload.items.value,
  () => {
    syncReadyFilesToPayload();
  },
  { deep: true },
);

watch(
  fileMetaByKey,
  () => {
    syncReadyFilesToPayload();
  },
  { deep: true },
);

let hydratedRemoteDraftId: string | null = null;
watch(
  () => draft.remoteDetail.value,
  (detail) => {
    if (
      detail &&
      detail.attachments.length > 0 &&
      hydratedRemoteDraftId !== detail.id &&
      upload.items.value.length === 0 &&
      !upload.busy.value
    ) {
      hydratedRemoteDraftId = detail.id;
      upload.hydrateExisting(detail.attachments.map((att) => ({ ...att })));
    }
  },
);

watch(
  () => query.values.value.course,
  (nextCourse) => {
    const clean = nextCourse.trim();
    if (!query.values.value.draft && isValidCourseKey(clean)) {
      if (draft.value.value.courseKey !== clean) {
        draft.value.value.courseKey = clean;
        const validCats = courseMaterials[clean].categories.map((c) => c.title);
        if (!validCats.includes(draft.value.value.category)) {
          draft.value.value.category = validCats[0] ?? '知识点笔记';
        }
      }
    }
  },
);

watch(
  () => draft.value.value.courseKey,
  (nextCourse) => {
    if (!isValidCourseKey(nextCourse)) return;
    const validCats = courseMaterials[nextCourse].categories.map((c) => c.title);
    if (!validCats.includes(draft.value.value.category)) {
      draft.value.value.category = validCats[0] ?? '知识点笔记';
    }
  },
);

watch(
  () => draft.value.value.rights.basis,
  (basis) => {
    if (basis !== 'public_source') {
      delete draft.value.value.rights.sourceName;
      delete draft.value.value.rights.sourceUrl;
      draft.clearFieldError('rights.sourceName');
      draft.clearFieldError('rights.sourceUrl');
    }
  },
);

function checkCourseMaterialCustomRules(): Record<string, string> {
  const custom: Record<string, string> = {};
  const payload = draft.value.value;

  if (!isValidCourseKey(payload.courseKey)) {
    custom.courseKey = '请选择知识库中已收录的课程';
  } else {
    const course = courseMaterials[payload.courseKey];
    const matchedCategory = course.categories.find((c) => c.title === payload.category);
    if (!matchedCategory) {
      custom.category = '所选资料类型不在该课程分类中，请重新选择';
    } else {
      const normalizedTitle = payload.title.normalize('NFC').trim();
      if (
        normalizedTitle.length >= 2 &&
        matchedCategory.resources.some(
          (res) => res.title.normalize('NFC').trim() === normalizedTitle,
        )
      ) {
        custom.title = '该课程当前分类下已存在同名资料，请补充年份或区分名称';
      }
    }
  }

  if (upload.busy.value) {
    custom.files = '部分附件仍在上传或安全校验中，请等待显示“已安全上传至云端”后再提交';
  } else if (payload.files.length === 0) {
    const hasFailed = upload.items.value.some((i) => i.phase === 'failed');
    custom.files = hasFailed
      ? '上传的文件尚未就绪，请点击“重试”或移除失败项并上传有效文件'
      : '请至少上传 1 个资料文件（支持 PDF / ZIP / Office / 图片）';
  }

  return custom;
}

function handleTitleBlur(): void {
  draft.validateField('title');
  const custom = checkCourseMaterialCustomRules();
  if (custom.title) {
    draft.setFieldErrors({ title: custom.title });
  }
}

async function applyRateLimitCooldown(seconds?: number): Promise<void> {
  cooldownSeconds.value = 0;
  await nextTick();
  cooldownSeconds.value = seconds && seconds > 0 ? seconds : 30;
}

async function handleApiFailure(err: unknown): Promise<void> {
  if (err instanceof ApiError) {
    if (err.kind === 'rate_limited') {
      actionError.value = err.message;
      await applyRateLimitCooldown(err.retryAfterSeconds);
      return;
    }
    if (err.kind === 'unauthenticated') {
      loginRequiredBanner.value = true;
      return;
    }
    if (err.kind === 'validation') {
      return;
    }
    actionError.value = err.message;
    return;
  }
  actionError.value = err instanceof Error ? err.message : '请求未能完成，请稍后再试。';
}

async function handleSaveDraft(): Promise<void> {
  actionError.value = null;
  loginRequiredBanner.value = false;
  syncReadyFilesToPayload();

  if (session.status.value === 'unknown' || session.status.value === 'loading') {
    await session.ensure();
  }
  if (session.status.value === 'anonymous') {
    loginRequiredBanner.value = true;
    session.openAuthModal();
    return;
  }

  try {
    await draft.saveRemote();
  } catch (err) {
    await handleApiFailure(err);
  }
}

async function handleSubmit(): Promise<void> {
  actionError.value = null;
  loginRequiredBanner.value = false;
  syncReadyFilesToPayload();

  const zodOk = draft.validate();
  const customErrors = checkCourseMaterialCustomRules();
  if (!confirmPrivacy.value) {
    customErrors.confirmPrivacy = '请勾选确认资料不含个人隐私或内部系统信息';
  }
  if (!confirmLicense.value) {
    customErrors.confirmLicense = '请勾选确认该资料为原创整理或已获合法公开授权';
  }
  if (Object.keys(customErrors).length > 0) {
    draft.setFieldErrors(customErrors);
  }

  if (!zodOk || Object.keys(customErrors).length > 0) {
    return;
  }

  if (session.status.value === 'unknown' || session.status.value === 'loading') {
    await session.ensure();
  }
  if (session.status.value === 'anonymous') {
    loginRequiredBanner.value = true;
    session.openAuthModal();
    return;
  }

  submitting.value = true;
  try {
    const result = await draft.submit({
      confirmPrivacy: confirmPrivacy.value,
      confirmLicense: confirmLicense.value,
    });
    submittedResult.value = result;
  } catch (err) {
    await handleApiFailure(err);
  } finally {
    submitting.value = false;
  }
}

function handleDiscard(): void {
  for (const item of [...upload.items.value]) {
    void upload.remove(item.localId);
  }
  for (const key of Object.keys(fileMetaByKey)) {
    delete fileMetaByKey[key];
  }
  confirmPrivacy.value = false;
  confirmLicense.value = false;
  actionError.value = null;
  draft.discard();
}

function startAnotherSubmission(): void {
  submittedResult.value = null;
  handleDiscard();
}

function handleAddFiles(files: File[]): void {
  actionError.value = null;
  if (session.status.value === 'anonymous') {
    loginRequiredBanner.value = true;
    session.openAuthModal();
    return;
  }
  upload.add(files);
}

onMounted(() => {
  if (apiAvailable) {
    void session.ensure();
  }
});
</script>

<template>
  <div class="scs-form-view">
    <template v-if="!apiAvailable">
      <FormTypeTabs current="course_material" />
      <div class="scs-form-view__disabled">
        <StateBlock state="disabled" />
      </div>
    </template>

    <template v-else-if="submittedResult">
      <FormTypeTabs current="course_material" />
      <section class="scs-card scs-submit-done" role="status">
        <div class="scs-submit-done__badge" aria-hidden="true">✓</div>
        <h2 class="scs-submit-done__title">课程资料已提交后台审核</h2>
        <p class="scs-submit-done__desc">
          工单 <strong>{{ submittedResult.title }}</strong
          >（编号
          <span class="scs-mono">#{{ submittedResult.id.slice(0, 8) }}</span>
          ）已进入维护者审核队列，通常在 24
          小时内处理完毕。过审后将秒级更新课程检索并自动归档至公开仓库。
        </p>
        <div class="scs-submit-done__actions">
          <a
            :href="
              withSiteBase(`/account/contribution?id=${encodeURIComponent(submittedResult.id)}`)
            "
            class="scs-btn scs-btn--primary"
          >
            查看审核进度
          </a>
          <button type="button" class="scs-btn scs-btn--secondary" @click="startAnotherSubmission">
            继续上传其他资料
          </button>
          <a :href="withSiteBase('/contribute/')" class="scs-btn scs-btn--secondary">
            返回共建中心
          </a>
        </div>
      </section>
    </template>

    <FormShell
      v-else
      type="course_material"
      title="补充课程资料"
      subtitle="上传已获授权公开的课程复习笔记、实验指导报告或历年试题"
      :save-state="draft.saveState.value"
      :busy="submitting || draft.loadingRemoteDraft.value"
      :errors="draft.errors.value"
      :restored="draft.restored.value"
      :auth-expired="draft.authExpired.value"
      :conflict="Boolean(draft.conflictError.value)"
      :cooldown="cooldownSeconds"
      :field-labels="FIELD_LABELS"
      :remote-detail="draft.remoteDetail.value"
      @save="handleSaveDraft"
      @submit="handleSubmit"
      @discard="handleDiscard"
      @reload-remote="draft.reloadRemote"
      @keep-local="draft.keepLocal"
    >
      <template #header>
        <FormTypeTabs current="course_material" :active-draft="draft.remoteDetail.value" />
      </template>

      <div
        v-if="
          (session.status.value === 'anonymous' || loginRequiredBanner) && !draft.authExpired.value
        "
        class="scs-anon-banner"
        role="status"
      >
        <span>登录后即可上传文件并提交审核，当前填写的文字内容会自动保存在本机。</span>
        <div class="scs-anon-banner__actions">
          <button type="button" class="scs-btn scs-btn--primary" @click="session.openAuthModal()">
            立即登录
          </button>
          <a :href="session.loginHref()" class="scs-btn scs-btn--secondary">独立登录页</a>
        </div>
      </div>

      <div v-if="actionError" class="scs-action-error" role="alert">
        {{ actionError }}
      </div>

      <!-- Row 1: Two equal columns (Course * + Semester) -->
      <div class="scs-row-2col">
        <FieldRow
          id="courseKey"
          label="所属课程"
          required
          help="找不到课程？可先在“新建导学 / FAQ”中反馈。"
          :error="draft.errors.value.courseKey"
        >
          <template #default="{ id, describedBy, invalid }">
            <div class="scs-course-select-group">
              <label :for="courseFilterId" class="scs-visually-hidden">筛选课程名称</label>
              <input
                :id="courseFilterId"
                v-model="courseSearch"
                type="search"
                class="scs-input scs-course-filter"
                placeholder="搜索课程（如：操作系统、408、C语言）"
                autocorrect="off"
                autocapitalize="none"
                spellcheck="false"
              />
              <select
                :id="id"
                v-model="draft.value.value.courseKey"
                name="courseKey"
                class="scs-select"
                required
                :aria-describedby="describedBy"
                :aria-invalid="invalid ? 'true' : 'false'"
                @change="draft.validateField('courseKey')"
              >
                <option v-for="c in filteredCourses" :key="c.key" :value="c.key">
                  {{ c.title }}
                </option>
              </select>
            </div>
          </template>
        </FieldRow>

        <FieldRow
          id="semester"
          label="学年学期"
          help="选择后会写入资料说明，例如“（2026 秋）”。"
          :error="draft.errors.value.semester"
        >
          <template #default="{ id, describedBy, invalid }">
            <select
              :id="id"
              v-model="semesterValue"
              name="semester"
              class="scs-select"
              :aria-describedby="describedBy"
              :aria-invalid="invalid ? 'true' : 'false'"
            >
              <option value="">不限定具体学期</option>
              <option v-for="sem in SEMESTER_OPTIONS" :key="sem.value" :value="sem.value">
                {{ sem.label }}
              </option>
            </select>
          </template>
        </FieldRow>
      </div>

      <!-- Row 2: Material Category Radio Cards (8px radius, Klein Blue selected card) -->
      <fieldset class="scs-fieldset" data-field="category">
        <legend class="scs-fieldset__legend">
          <span>资料类型</span>
          <span class="scs-field-row__req" aria-hidden="true">*</span>
        </legend>
        <p
          v-if="activeCategories.some((cat) => cat.title === '试题资料')"
          class="scs-field-row__help"
        >
          试卷与参考答案建议打包或放在同一份资料投稿中。
        </p>
        <div class="scs-radio-cards scs-radio-cards--3">
          <label
            v-for="cat in activeCategories"
            :key="cat.title"
            class="scs-radio-card"
            :class="{ 'is-selected': draft.value.value.category === cat.title }"
          >
            <input
              v-model="draft.value.value.category"
              type="radio"
              name="category"
              :value="cat.title"
              @change="draft.clearFieldError('category')"
            />
            <span class="scs-radio-card__label">{{ cat.title }}</span>
          </label>
        </div>
        <p v-if="draft.errors.value.category" class="scs-field-row__error">
          <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
          <span>{{ draft.errors.value.category }}</span>
        </p>
      </fieldset>

      <!-- Row 3: Material Title * & Single-line Description * -->
      <FieldRow
        id="title"
        label="资料名称"
        required
        help="2–60 字，例如：操作系统期末核心考点与进程调度复习整理"
        :error="draft.errors.value.title"
      >
        <template #default="{ id, describedBy, invalid }">
          <input
            :id="id"
            v-model="draft.value.value.title"
            name="title"
            type="text"
            class="scs-input"
            minlength="2"
            maxlength="60"
            required
            placeholder="请输入清晰准确的资料标题"
            :aria-describedby="describedBy"
            :aria-invalid="invalid ? 'true' : 'false'"
            @input="draft.clearFieldError('title')"
            @blur="handleTitleBlur"
          />
        </template>
      </FieldRow>

      <FieldRow
        id="description"
        label="资料说明"
        required
        help="5–200 字单行说明，写明适用年级、章节范围与包含内容（勿含尖括号、花括号或反引号）。"
        :error="draft.errors.value.description"
      >
        <template #default="{ id, describedBy, invalid }">
          <input
            :id="id"
            v-model="draft.value.value.description"
            name="description"
            type="text"
            class="scs-input"
            minlength="5"
            maxlength="200"
            required
            placeholder="例如：覆盖进程管理、死锁避免、内存分页置换与文件系统核心考点整理"
            :aria-describedby="describedBy"
            :aria-invalid="invalid ? 'true' : 'false'"
            @input="draft.clearFieldError('description')"
            @blur="draft.validateField('description')"
          />
        </template>
      </FieldRow>

      <!-- Row 4: Rights Basis * + Conditional Public Source + Rights Statement * -->
      <fieldset class="scs-fieldset" data-field="rights.basis">
        <legend class="scs-fieldset__legend">
          <span>授权方式</span>
          <span class="scs-field-row__req" aria-hidden="true">*</span>
        </legend>
        <p class="scs-field-row__help">未获明确授权的教师课件、教材扫描件和保密试卷不能投稿。</p>
        <div class="scs-radio-cards scs-radio-cards--3">
          <label
            class="scs-radio-card"
            :class="{ 'is-selected': draft.value.value.rights.basis === 'author' }"
          >
            <input
              v-model="draft.value.value.rights.basis"
              type="radio"
              name="rights.basis"
              value="author"
            />
            <span class="scs-radio-card__label">我是作者</span>
          </label>
          <label
            class="scs-radio-card"
            :class="{ 'is-selected': draft.value.value.rights.basis === 'group' }"
          >
            <input
              v-model="draft.value.value.rights.basis"
              type="radio"
              name="rights.basis"
              value="group"
            />
            <span class="scs-radio-card__label">小组成员共同授权</span>
          </label>
          <label
            class="scs-radio-card"
            :class="{ 'is-selected': draft.value.value.rights.basis === 'public_source' }"
          >
            <input
              v-model="draft.value.value.rights.basis"
              type="radio"
              name="rights.basis"
              value="public_source"
            />
            <span class="scs-radio-card__label">来自可公开转载的来源</span>
          </label>
        </div>
      </fieldset>

      <div v-if="draft.value.value.rights.basis === 'public_source'" class="scs-row-2col">
        <FieldRow
          id="rights-sourceName"
          label="来源名称"
          required
          help="2–80 字，填写原公开仓库、网站或发布机构名称"
          :error="draft.errors.value['rights.sourceName']"
        >
          <template #default="{ id, describedBy, invalid }">
            <input
              :id="id"
              v-model="sourceNameValue"
              name="rights.sourceName"
              type="text"
              class="scs-input"
              minlength="2"
              maxlength="80"
              required
              placeholder="例如：华中科技大学开源课程资料库"
              :aria-describedby="describedBy"
              :aria-invalid="invalid ? 'true' : 'false'"
              @blur="draft.validateField('rights.sourceName')"
            />
          </template>
        </FieldRow>

        <FieldRow
          id="rights-sourceUrl"
          label="来源链接"
          required
          help="仅支持 https:// 链接，仅供审核核验，不直接公开展示。"
          :error="draft.errors.value['rights.sourceUrl']"
        >
          <template #default="{ id, describedBy, invalid }">
            <input
              :id="id"
              v-model="sourceUrlValue"
              name="rights.sourceUrl"
              type="url"
              class="scs-input"
              required
              placeholder="https://..."
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
              :aria-describedby="describedBy"
              :aria-invalid="invalid ? 'true' : 'false'"
              @blur="draft.validateField('rights.sourceUrl')"
            />
          </template>
        </FieldRow>
      </div>

      <FieldRow
        id="rights-statement"
        label="授权与来源说明"
        required
        help="5–300 字，写明作者整理背景、小组成员同意情况或允许转载的许可证依据（仅供审核）。"
        :error="draft.errors.value['rights.statement']"
      >
        <template #default="{ id, describedBy, invalid }">
          <textarea
            :id="id"
            v-model="draft.value.value.rights.statement"
            name="rights.statement"
            class="scs-textarea"
            rows="2"
            minlength="5"
            maxlength="300"
            required
            placeholder="例如：本人 2025 年秋季学期结合教材与课堂板书自主整理，授权以 CC BY-SA 4.0 协议在 SCSWiki 公开共享。"
            :aria-describedby="describedBy"
            :aria-invalid="invalid ? 'true' : 'false'"
            @input="draft.clearFieldError('rights.statement')"
            @blur="draft.validateField('rights.statement')"
          />
        </template>
      </FieldRow>

      <!-- Row 5: File Uploader * (8px outer dashed zone -> 5px inner file rows) -->
      <div id="files" class="scs-upload-block" data-field="files" tabindex="-1">
        <div class="scs-upload-block__head">
          <span class="scs-field-row__label">
            <span>上传资料文件</span>
            <span class="scs-field-row__req" aria-hidden="true">*</span>
          </span>
          <span class="scs-upload-block__sub">
            支持 PDF / ZIP / Office / 图片直传云端存储（单文件 PDF ≤ 50 MB，ZIP ≤ 100 MB）
          </span>
        </div>

        <FileUploader
          :items="upload.items.value"
          :policy="uploadPolicy"
          :disabled="submitting"
          @add="handleAddFiles"
          @retry="upload.retry"
          @cancel="upload.cancel"
          @remove="upload.remove"
        >
          <template #item-meta="{ item, index }">
            <div class="scs-file-meta-grid">
              <div class="scs-file-meta-field">
                <label :for="`file-title-${item.localId}`" class="scs-file-meta-label">
                  展示名称 <span class="scs-field-row__req" aria-hidden="true">*</span>
                </label>
                <input
                  :id="`file-title-${item.localId}`"
                  v-model="ensureFileMeta(item).title"
                  :name="`files.${index}.title`"
                  type="text"
                  class="scs-input scs-file-meta-input"
                  minlength="2"
                  maxlength="60"
                  placeholder="显示在资料列表中的文件名称"
                  @blur="draft.validateField(`files.${index}.title`)"
                />
                <p v-if="draft.errors.value[`files.${index}.title`]" class="scs-field-row__error">
                  <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
                  <span>{{ draft.errors.value[`files.${index}.title`] }}</span>
                </p>
              </div>

              <div class="scs-file-meta-field">
                <label :for="`file-role-${item.localId}`" class="scs-file-meta-label">
                  文件用途
                </label>
                <div class="scs-file-role-row">
                  <select
                    :id="`file-role-${item.localId}`"
                    v-model="ensureFileMeta(item).rolePreset"
                    class="scs-select scs-file-meta-input"
                  >
                    <option value="">不标注用途</option>
                    <option v-for="role in ROLE_PRESETS" :key="role" :value="role">
                      {{ role }}
                    </option>
                    <option value="其他">其他（自定义）</option>
                  </select>
                  <input
                    v-if="ensureFileMeta(item).rolePreset === '其他'"
                    v-model="ensureFileMeta(item).roleCustom"
                    :aria-label="`${item.name} 自定义用途`"
                    type="text"
                    class="scs-input scs-file-meta-input"
                    maxlength="20"
                    placeholder="填写用途（1-20字）"
                  />
                </div>
              </div>
            </div>
          </template>
        </FileUploader>

        <p v-if="draft.errors.value.files" class="scs-field-row__error">
          <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
          <span>{{ draft.errors.value.files }}</span>
        </p>
      </div>

      <!-- Common Bottom Section: Reviewer Note, Credit Mode, Required Confirmations -->
      <div class="scs-form-divider" />

      <FieldRow
        id="note"
        label="给审核员的说明"
        help="可选（0–500 字），补充背景或注意事项，仅供审核员查阅，绝不公开。"
        :error="draft.errors.value.note"
      >
        <template #default="{ id, describedBy, invalid }">
          <textarea
            :id="id"
            v-model="noteValue"
            name="note"
            class="scs-textarea"
            rows="2"
            maxlength="500"
            placeholder="如有补充说明可在此留言（选填）"
            :aria-describedby="describedBy"
            :aria-invalid="invalid ? 'true' : 'false'"
          />
        </template>
      </FieldRow>

      <fieldset class="scs-fieldset">
        <legend class="scs-fieldset__legend">
          <span>署名方式</span>
          <span class="scs-field-row__req" aria-hidden="true">*</span>
        </legend>
        <div class="scs-radio-cards scs-radio-cards--2">
          <label
            class="scs-radio-card"
            :class="{ 'is-selected': draft.creditMode.value === 'public' }"
          >
            <input v-model="draft.creditMode.value" type="radio" name="creditMode" value="public" />
            <span class="scs-radio-card__label">公开署名（计入本页共建者与排行榜）</span>
          </label>
          <label
            class="scs-radio-card"
            :class="{ 'is-selected': draft.creditMode.value === 'anonymous' }"
          >
            <input
              v-model="draft.creditMode.value"
              type="radio"
              name="creditMode"
              value="anonymous"
            />
            <span class="scs-radio-card__label">匿名发布（公开页面与 Git 不展示昵称）</span>
          </label>
        </div>
        <p class="scs-field-row__help">署名写入公开的 Git 历史后无法撤回。</p>
      </fieldset>

      <div class="scs-check-group">
        <label class="scs-check-item" for="confirmLicense">
          <input
            id="confirmLicense"
            v-model="confirmLicense"
            name="confirmLicense"
            type="checkbox"
            :aria-invalid="draft.errors.value.confirmLicense ? 'true' : 'false'"
            @change="draft.clearFieldError('confirmLicense')"
          />
          <span>我确认该资料为原创整理或已获合法授权，不含涉密内容与侵权扫描件</span>
        </label>
        <p v-if="draft.errors.value.confirmLicense" class="scs-field-row__error">
          <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
          <span>{{ draft.errors.value.confirmLicense }}</span>
        </p>

        <label class="scs-check-item" for="confirmPrivacy">
          <input
            id="confirmPrivacy"
            v-model="confirmPrivacy"
            name="confirmPrivacy"
            type="checkbox"
            :aria-invalid="draft.errors.value.confirmPrivacy ? 'true' : 'false'"
            @change="draft.clearFieldError('confirmPrivacy')"
          />
          <span>内容不含姓名、学号、手机号、群号、内部系统链接等个人或内部信息</span>
        </label>
        <p v-if="draft.errors.value.confirmPrivacy" class="scs-field-row__error">
          <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
          <span>{{ draft.errors.value.confirmPrivacy }}</span>
        </p>
      </div>
    </FormShell>
  </div>
</template>

<style scoped>
.scs-form-view {
  min-width: 0;
}

.scs-form-view__disabled {
  margin-top: 16px;
}

.scs-anon-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 14px;
  margin-block-end: 18px;
  padding: 12px 14px;
  border: 1px solid var(--scs-brand-border);
  border-radius: var(--scs-radius-control);
  background: var(--scs-brand-soft);
  color: var(--scs-info-text);
  font-size: 13.5px;
  line-height: 1.5;
}

.scs-anon-banner__actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-action-error {
  margin-block-end: 18px;
  padding: 12px 14px;
  border: 1px solid var(--scs-danger-border);
  border-radius: var(--scs-radius-control);
  background: var(--scs-danger-bg);
  color: var(--scs-danger-text);
  font-size: 13.5px;
  font-weight: 550;
}

.scs-row-2col {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 16px;
  margin-block-end: 18px;
}

.scs-row-2col :deep(.scs-field-row) {
  margin-block-end: 0;
}

.scs-course-select-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.scs-fieldset {
  margin: 0 0 18px;
  padding: 0;
  border: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.scs-fieldset__legend {
  padding: 0;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: var(--scs-text-primary);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
}

.scs-radio-cards {
  display: grid;
  gap: 10px;
  margin-top: 2px;
}

.scs-radio-cards--3 {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.scs-radio-cards--2 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.scs-radio-card {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 8px 12px;
  border: 1px solid var(--scs-line-strong);
  border-radius: var(--scs-radius-control);
  background: var(--scs-bg-page);
  color: var(--scs-text-primary);
  font-size: 13.5px;
  font-weight: 520;
  line-height: 1.35;
  cursor: pointer;
  transition:
    border-color 140ms ease,
    background-color 140ms ease,
    color 140ms ease;
}

.scs-radio-card:hover {
  border-color: var(--scs-brand);
}

.scs-radio-card.is-selected {
  border-color: var(--scs-brand);
  background: var(--scs-brand-soft);
  color: var(--scs-brand);
  font-weight: 600;
}

.scs-radio-card input[type='radio'] {
  flex: none;
  margin: 0;
  width: 16px;
  height: 16px;
}

.scs-upload-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-block-end: 18px;
}

.scs-upload-block__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 12px;
}

.scs-upload-block__sub {
  color: var(--scs-text-subtle);
  font-size: 12.5px;
}

.scs-file-meta-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr);
  gap: 10px;
}

.scs-file-meta-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.scs-file-meta-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--scs-text-secondary);
}

.scs-file-meta-input {
  min-height: 34px;
  padding: 5px 10px;
  font-size: 13px;
}

.scs-file-role-row {
  display: flex;
  gap: 6px;
  min-width: 0;
}

.scs-form-divider {
  height: 1px;
  background: var(--scs-line);
  margin: 6px 0 18px;
}

.scs-check-group {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.scs-check-item {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  color: var(--scs-text-primary);
  font-size: 13.5px;
  line-height: 1.5;
  cursor: pointer;
}

.scs-check-item input[type='checkbox'] {
  flex: none;
  width: 17px;
  height: 17px;
  margin-top: 2px;
}

.scs-submit-done {
  margin-top: 18px;
  padding: 28px 24px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
}

.scs-submit-done__badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 9999px;
  background: var(--scs-success-bg);
  border: 1px solid var(--scs-success-border);
  color: var(--scs-success-text);
  font-size: 18px;
  font-weight: 700;
}

.scs-submit-done__title {
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 20px !important;
  font-weight: 650 !important;
}

.scs-submit-done__desc {
  margin: 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 14px !important;
  line-height: 1.65 !important;
  max-width: 64ch;
}

.scs-submit-done__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 6px;
}

@media (max-width: 760px) {
  .scs-row-2col,
  .scs-radio-cards--3,
  .scs-radio-cards--2,
  .scs-file-meta-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .scs-file-meta-input {
    min-height: 44px;
    font-size: max(16px, 1em);
  }

  .scs-radio-card {
    min-height: 44px;
  }
}
</style>
