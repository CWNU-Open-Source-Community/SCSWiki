import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { docFileOf, pagePathOfDocFile, toQqSafeText, type QuickCode } from '@scswiki/shared';
import matter from 'gray-matter';
import {
  mergeCommunityMaterials,
  type CommunityMaterialsFile,
} from '../../../docs/.vitepress/community-materials';
import { eventSchema } from '../../../docs/.vitepress/event-schema';
import { builtinCourseMaterials } from '../../../docs/.vitepress/materials';
import { guidePages } from '../../../docs/.vitepress/theme/home/routes';
import { extractInternalLinks, resolveInternalLink } from '../../../scripts/check-internal-links';
import { checkExternalFile, isValidIsoDate } from '../../../scripts/check-materials';
import { validateFrontMatter } from '../../../scripts/content-schema';
import { splitPage } from '../content/front-matter';
import { assertPage, assertPayload } from '../content/markdown-worker';
import { overlayReader } from '../content/page-source';
import { ApiError } from '../http/errors';
import { isAllowedSyncPath } from './github-client';
import {
  communityMaterials,
  communityPages,
  quickCodes,
  type ApprovedSubmission,
  type Mutation,
  type RepoReader,
} from './render';

const RESERVED_SLUGS = new Set(['index', 'research', 'contribute']);
const EVENT_NAV_TITLES = new Set([
  '探索活动',
  '收录研究与名称核验',
  '推荐活动与补充经验',
  '竞赛学习指南',
]);
const GUIDE_SECTIONS = new Set(guidePages.map(({ section }) => `docs/guide/${section}`));
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

export class PrePushValidationError extends Error {
  readonly code = 'validation_failed' as const;
  constructor(
    readonly rule: string,
    detail?: string,
    readonly file?: string,
  ) {
    super(detail ? `${rule}: ${detail}` : rule);
    this.name = 'PrePushValidationError';
  }
}

type MarkdownLintViolation = {
  lineNumber: number;
  ruleNames: string[];
  ruleDescription: string;
  errorDetail: string | null;
};

type MarkdownLintFn = (options: {
  strings: Record<string, string>;
  config: Record<string, unknown>;
}) => Promise<Record<string, MarkdownLintViolation[]>>;

let cachedLintFn: Promise<MarkdownLintFn> | null = null;
const cachedLintConfigs = new Map<string, Record<string, unknown>>();

async function loadMarkdownLint(): Promise<MarkdownLintFn> {
  if (!cachedLintFn) {
    const specifier = 'markdownlint-cli2/markdownlint/promise';
    cachedLintFn = (import(specifier) as Promise<{ lint: MarkdownLintFn }>).then((m) => m.lint);
  }
  return cachedLintFn;
}

async function loadMarkdownLintConfig(contentRepoDir?: string): Promise<Record<string, unknown>> {
  const dir = contentRepoDir ? path.resolve(contentRepoDir) : REPO_ROOT;
  const cached = cachedLintConfigs.get(dir);
  if (cached) return cached;

  const candidatePaths = [
    path.join(dir, '.markdownlint-cli2.yaml'),
    path.join(REPO_ROOT, '.markdownlint-cli2.yaml'),
  ];
  for (const cfgPath of candidatePaths) {
    try {
      const raw = await readFile(cfgPath, 'utf8');
      const parsed = matter(`---\n${raw}\n---`).data as { config?: Record<string, unknown> };
      const config = parsed.config ?? {};
      cachedLintConfigs.set(dir, config);
      return config;
    } catch {
      // Try fallback path
    }
  }
  return {};
}

function markdownAnchors(markdown: string): Set<string> {
  const anchors = new Set<string>();
  const headingPattern = /^(#{1,6})\s+(.+)$/gm;
  for (const match of markdown.matchAll(headingPattern)) {
    const text = match[2]
      .replace(/[（）]/gu, ' ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '-');
    if (text) {
      anchors.add(text);
    }
  }
  return anchors;
}

async function safeRepoRead(repo: RepoReader, relPath: string): Promise<string | null> {
  try {
    return await repo.read(relPath);
  } catch {
    return null;
  }
}

function isDiskFile(target: string): boolean {
  try {
    return existsSync(target) && statSync(target).isFile();
  } catch {
    return false;
  }
}

async function checkInternalLinksForFile(
  relFilePath: string,
  markdownContent: string,
  afterRepo: RepoReader,
  contentRepoDir?: string,
): Promise<void> {
  const { body } = splitPage(markdownContent);
  const links = extractInternalLinks(body);
  const rootDir = path.resolve(contentRepoDir ?? REPO_ROOT);
  const isDefaultRoot = rootDir === path.resolve(process.cwd());

  for (const link of links) {
    let targetPath: string;
    let anchor: string | undefined;
    try {
      const [withoutHash, rawAnchor] = link.split('#', 2);
      const [rawTarget] = withoutHash.split('?', 1);
      targetPath = decodeURIComponent(rawTarget);
      anchor = rawAnchor ? decodeURIComponent(rawAnchor) : undefined;
    } catch {
      throw new PrePushValidationError('internal_link', `malformed URI ${link}`, relFilePath);
    }

    // Same-page anchor
    if (!targetPath) {
      if (anchor && !markdownAnchors(markdownContent).has(anchor.toLowerCase())) {
        throw new PrePushValidationError(
          'internal_link_anchor',
          `#${anchor} does not exist`,
          relFilePath,
        );
      }
      continue;
    }

    const baseRepoRel = targetPath.startsWith('/')
      ? path.posix.normalize(`docs/${targetPath.replace(/^\/+/, '')}`)
      : path.posix.normalize(path.posix.join(path.posix.dirname(relFilePath), targetPath));

    if (!baseRepoRel.startsWith('docs/') || baseRepoRel === 'docs') {
      throw new PrePushValidationError('internal_link', `${link} escapes docs/`, relFilePath);
    }

    const cleanBase = baseRepoRel.replace(/\/+$/, '');
    const ext = path.posix.extname(cleanBase);

    const repoMdCandidates: string[] = [];
    const diskCandidates: string[] = [];

    if (ext) {
      if (ext === '.md') repoMdCandidates.push(cleanBase);
      diskCandidates.push(path.join(rootDir, cleanBase));
      if (targetPath.startsWith('/')) {
        diskCandidates.push(path.join(rootDir, 'docs', 'public', targetPath.replace(/^\/+/, '')));
      }
    } else if (GUIDE_SECTIONS.has(cleanBase)) {
      diskCandidates.push(path.join(rootDir, 'docs', 'guide', '[section].md'));
    } else {
      repoMdCandidates.push(`${cleanBase}.md`, `${cleanBase}/index.md`);
      diskCandidates.push(
        path.join(rootDir, `${cleanBase}.md`),
        path.join(rootDir, cleanBase, 'index.md'),
        path.join(rootDir, cleanBase),
      );
    }

    let resolvedMarkdown: string | null = null;
    let found = false;

    for (const candidate of repoMdCandidates) {
      const overlayContent = await safeRepoRead(afterRepo, candidate);
      if (overlayContent !== null) {
        resolvedMarkdown = overlayContent;
        found = true;
        break;
      }
    }

    if (!found) {
      for (const diskPath of diskCandidates) {
        if (isDiskFile(diskPath)) {
          found = true;
          if (diskPath.endsWith('.md')) {
            resolvedMarkdown = await readFile(diskPath, 'utf8');
          }
          break;
        }
      }
    }

    if (!found && isDefaultRoot) {
      const fallback = resolveInternalLink(path.join(rootDir, relFilePath), link);
      if (fallback.ok) {
        continue;
      }
    }

    if (!found) {
      throw new PrePushValidationError(
        'internal_link',
        `${link} -> target does not exist`,
        relFilePath,
      );
    }

    if (anchor && resolvedMarkdown !== null) {
      const anchors = markdownAnchors(resolvedMarkdown);
      if (!anchors.has(anchor.toLowerCase())) {
        throw new PrePushValidationError(
          'internal_link_anchor',
          `${link} -> anchor #${anchor} does not exist`,
          relFilePath,
        );
      }
    }
  }
}

async function checkMarkdownFile(
  relFilePath: string,
  content: string,
  beforeRepo: RepoReader,
  afterRepo: RepoReader,
  contentRepoDir?: string,
): Promise<void> {
  const beforeSource = await safeRepoRead(beforeRepo, relFilePath);
  const slug = path.posix.basename(relFilePath, '.md');
  if (beforeSource === null && RESERVED_SLUGS.has(slug)) {
    throw new PrePushValidationError('reserved_slug', slug, relFilePath);
  }

  let parsed: matter.GrayMatterFile<string>;
  try {
    parsed = matter(content);
  } catch (error) {
    throw new PrePushValidationError(
      'front_matter_parse',
      error instanceof Error ? error.message : 'invalid YAML front matter',
      relFilePath,
    );
  }

  if (parsed.data.meta_exempt === true) {
    throw new PrePushValidationError('meta_exempt_forbidden', relFilePath, relFilePath);
  }

  const fmResult = validateFrontMatter(parsed.data);
  if (!fmResult.success) {
    throw new PrePushValidationError(
      'front_matter',
      fmResult.error.issues[0]?.message ?? 'invalid front matter',
      relFilePath,
    );
  }

  if (relFilePath.startsWith('docs/events/')) {
    const eventData = parsed.data.event;
    const evResult = eventSchema.safeParse(eventData);
    if (!evResult.success) {
      throw new PrePushValidationError(
        'event_schema',
        evResult.error.issues[0]?.message ?? 'invalid event schema',
        relFilePath,
      );
    }
    if (
      parsed.data.status !== 'needs-review' ||
      evResult.data.reviewRequired !== true ||
      !Array.isArray(parsed.data.sources) ||
      parsed.data.sources.length !== 0 ||
      !evResult.data.aliases?.length ||
      !evResult.data.topic ||
      !evResult.data.overview ||
      !evResult.data.artwork
    ) {
      throw new PrePushValidationError(
        'event_invariants',
        'event page violates repository event constraints',
        relFilePath,
      );
    }
    const title = String(parsed.data.title ?? '').trim();
    if (EVENT_NAV_TITLES.has(title)) {
      throw new PrePushValidationError('duplicate_event_title', title, relFilePath);
    }
    const eventFiles = await afterRepo.list('docs/events/');
    for (const otherFile of eventFiles) {
      if (!otherFile.endsWith('.md') || otherFile === relFilePath) continue;
      const otherRaw = await safeRepoRead(afterRepo, otherFile);
      if (!otherRaw) continue;
      const otherData = matter(otherRaw).data as { title?: unknown };
      if (otherData.title === title) {
        throw new PrePushValidationError('duplicate_event_title', title, relFilePath);
      }
    }
  }

  const sitePath = pagePathOfDocFile(relFilePath.slice('docs/'.length));
  try {
    await assertPage(content, beforeSource, sitePath);
  } catch (error) {
    if (error instanceof ApiError) {
      const rule =
        typeof error.details === 'object' &&
        error.details !== null &&
        'rule' in error.details &&
        typeof (error.details as { rule: unknown }).rule === 'string'
          ? (error.details as { rule: string }).rule
          : error.code;
      throw new PrePushValidationError(`unsafe_markdown:${rule}`, error.message, relFilePath);
    }
    throw new PrePushValidationError(
      'unsafe_markdown',
      error instanceof Error ? error.message : 'markdown check failed',
      relFilePath,
    );
  }

  await checkInternalLinksForFile(relFilePath, content, afterRepo, contentRepoDir);

  const [lint, config] = await Promise.all([
    loadMarkdownLint(),
    loadMarkdownLintConfig(contentRepoDir),
  ]);
  const lintResults = await lint({ strings: { [relFilePath]: content }, config });
  const violations = lintResults[relFilePath] ?? [];
  if (violations.length > 0) {
    const first = violations[0];
    const rule = first.ruleNames[0] ?? 'MD';
    throw new PrePushValidationError(
      `markdownlint:${rule}`,
      `${first.ruleDescription}${first.errorDetail ? ` (${first.errorDetail})` : ''} at line ${first.lineNumber}`,
      relFilePath,
    );
  }
}

function checkCommunityMaterialsJson(content: string): void {
  let parsed: CommunityMaterialsFile;
  try {
    parsed = JSON.parse(content) as CommunityMaterialsFile;
  } catch {
    throw new PrePushValidationError(
      'community_materials_json',
      'invalid JSON',
      communityMaterials,
    );
  }
  if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.entries)) {
    throw new PrePushValidationError(
      'community_materials_schema',
      'expected version 1 and entries array',
      communityMaterials,
    );
  }

  let merged: ReturnType<typeof mergeCommunityMaterials>;
  try {
    merged = mergeCommunityMaterials(builtinCourseMaterials, parsed);
  } catch (error) {
    throw new PrePushValidationError(
      'community_materials_merge',
      error instanceof Error ? error.message : 'merge failed',
      communityMaterials,
    );
  }

  for (const entry of parsed.entries) {
    const { courseKey, resource } = entry;
    if (!resource.files || resource.files.length === 0) {
      throw new PrePushValidationError('material_files_empty', resource.title, communityMaterials);
    }
    if (resource.status === '已授权公开') {
      if (typeof resource.permissionNote !== 'string' || !resource.permissionNote.trim()) {
        throw new PrePushValidationError(
          'material_permission_note',
          resource.title,
          communityMaterials,
        );
      }
      if (typeof resource.reviewedAt !== 'string' || !isValidIsoDate(resource.reviewedAt)) {
        throw new PrePushValidationError(
          'material_reviewed_at',
          resource.title,
          communityMaterials,
        );
      }
    }
    for (const file of resource.files) {
      const extErrors = checkExternalFile(file, courseKey);
      if (extErrors.length > 0) {
        throw new PrePushValidationError('material_file', extErrors[0], communityMaterials);
      }
      const ext = path.posix.extname(file.href).slice(1).toUpperCase();
      if (file.format !== ext) {
        throw new PrePushValidationError(
          'material_format',
          `expected ${ext}, got ${file.format}`,
          communityMaterials,
        );
      }
    }
  }

  const seenHrefs = new Set<string>();
  for (const course of Object.values(merged)) {
    for (const category of course.categories) {
      for (const resource of category.resources) {
        for (const file of resource.files) {
          if (seenHrefs.has(file.href)) {
            throw new PrePushValidationError(
              'duplicate_material_href',
              file.href,
              communityMaterials,
            );
          }
          seenHrefs.add(file.href);
        }
      }
    }
  }
}

async function checkCommunityPagesJson(content: string, afterRepo: RepoReader): Promise<void> {
  let parsed: {
    version?: unknown;
    pages?: Array<{ submissionId?: unknown; section?: unknown; path?: unknown; title?: unknown }>;
  };
  try {
    parsed = JSON.parse(content) as typeof parsed;
  } catch {
    throw new PrePushValidationError('community_pages_json', 'invalid JSON', communityPages);
  }
  if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.pages)) {
    throw new PrePushValidationError(
      'community_pages_schema',
      'expected version 1 and pages array',
      communityPages,
    );
  }
  const seenSubmissions = new Set<string>();
  const seenPaths = new Set<string>();
  for (const item of parsed.pages) {
    if (
      typeof item.submissionId !== 'string' ||
      typeof item.path !== 'string' ||
      typeof item.title !== 'string' ||
      typeof item.section !== 'string'
    ) {
      throw new PrePushValidationError('community_pages_entry', 'invalid entry', communityPages);
    }
    if (seenSubmissions.has(item.submissionId) || seenPaths.has(item.path)) {
      throw new PrePushValidationError('community_pages_duplicate', item.path, communityPages);
    }
    seenSubmissions.add(item.submissionId);
    seenPaths.add(item.path);
    const targetDoc = docFileOf(item.path);
    if ((await safeRepoRead(afterRepo, targetDoc)) === null) {
      throw new PrePushValidationError('community_pages_missing_doc', targetDoc, communityPages);
    }
  }
}

function checkQuickCodesJson(content: string): void {
  let parsed: QuickCode[];
  try {
    parsed = JSON.parse(content) as QuickCode[];
  } catch {
    throw new PrePushValidationError('quick_codes_json', 'invalid JSON', quickCodes);
  }
  if (!Array.isArray(parsed)) {
    throw new PrePushValidationError('quick_codes_schema', 'expected array', quickCodes);
  }
  const seenCodes = new Set<string>();
  const seenPaths = new Set<string>();
  for (const entry of parsed) {
    if (
      !entry ||
      typeof entry.code !== 'string' ||
      typeof entry.path !== 'string' ||
      typeof entry.title !== 'string' ||
      typeof entry.breadcrumb !== 'string' ||
      !/^[MEP]-[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(entry.code)
    ) {
      throw new PrePushValidationError(
        'quick_code_format',
        String(entry?.code ?? 'unknown'),
        quickCodes,
      );
    }
    if (seenCodes.has(entry.code) || seenPaths.has(entry.path)) {
      throw new PrePushValidationError('quick_code_duplicate', entry.code, quickCodes);
    }
    if (toQqSafeText(entry.breadcrumb) !== entry.breadcrumb) {
      throw new PrePushValidationError('quick_code_unsafe_breadcrumb', entry.code, quickCodes);
    }
    seenCodes.add(entry.code);
    seenPaths.add(entry.path);
  }
}

export interface ValidateSubmissionInput {
  submission: ApprovedSubmission;
  mutation: Mutation;
  beforeRepo: RepoReader;
  afterRepo?: RepoReader;
  contentRepoDir?: string;
}

export async function validateSubmissionMutation(input: ValidateSubmissionInput): Promise<void> {
  const { submission, mutation, beforeRepo, contentRepoDir } = input;
  if (mutation.length === 0) {
    throw new PrePushValidationError('empty_mutation', submission.id);
  }

  const p = submission.payload;
  if (p.type === 'event_entry' && RESERVED_SLUGS.has(p.slug)) {
    throw new PrePushValidationError('reserved_slug', p.slug);
  }
  if (p.type === 'faq_guide' && p.kind === 'guide' && RESERVED_SLUGS.has(p.slug)) {
    throw new PrePushValidationError('reserved_slug', p.slug);
  }

  for (const file of mutation) {
    if (!isAllowedSyncPath(file.path)) {
      throw new PrePushValidationError('forbidden_path', file.path, file.path);
    }
  }

  try {
    await assertPayload(p, submission.baseBody ?? '', submission.resolution);
  } catch (error) {
    if (error instanceof ApiError) {
      const rule =
        typeof error.details === 'object' &&
        error.details !== null &&
        'rule' in error.details &&
        typeof (error.details as { rule: unknown }).rule === 'string'
          ? (error.details as { rule: string }).rule
          : error.code;
      throw new PrePushValidationError(`unsafe_markdown:${rule}`, error.message);
    }
    throw new PrePushValidationError(
      'unsafe_markdown',
      error instanceof Error ? error.message : 'payload markdown check failed',
    );
  }

  const afterRepo =
    input.afterRepo ?? overlayReader(beforeRepo, new Map(mutation.map((f) => [f.path, f.content])));

  for (const file of mutation) {
    if (file.path.endsWith('.md')) {
      await checkMarkdownFile(file.path, file.content, beforeRepo, afterRepo, contentRepoDir);
    } else if (file.path === communityMaterials) {
      checkCommunityMaterialsJson(file.content);
    } else if (file.path === communityPages) {
      await checkCommunityPagesJson(file.content, afterRepo);
    } else if (file.path === quickCodes) {
      checkQuickCodesJson(file.content);
    }
  }
}
