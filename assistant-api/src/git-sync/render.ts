import { docFileOf, pagePathOf, type SubmissionPayload, type QuickCode } from '@scswiki/shared';
import { format, type Options } from 'prettier';
import prettierOptions from '../../../.prettierrc.json';
import { courseMaterial } from './mutations/course-material';
import { eventEntry } from './mutations/event-entry';
import { faqGuide } from './mutations/faq-guide';
import { pageRevision } from './mutations/page-revision';
import { quickFix } from './mutations/quick-fix';
import { splitPage } from '../content/front-matter';

export type RepoReader = {
  read(path: string): Promise<string | null>;
  list(prefix: string): Promise<string[]>;
};
export type Resolution =
  | { resolvedBody: string; againstBody: string; againstSha256: string }
  | { resolvedQuote: string; resolvedReplacement: string };
export type ApprovedSubmission = {
  id: string;
  payload: SubmissionPayload;
  baseBody?: string | null;
  attachments?: { id: string; publicKey: string; sha256: string; sizeBytes: number; ext: string }[];
  resolution?: Resolution | null;
  creditTrailer?: string | null;
  approvedAt?: Date;
};
export type Mutation = { path: string; content: string }[];
export class MutationError extends Error {
  constructor(
    readonly code:
      | 'base_conflict'
      | 'target_exists'
      | 'quote_not_found'
      | 'validation_failed'
      | 'no_change'
      | 'attachments_not_ready',
    rule: string = code,
  ) {
    super(rule);
  }
}
export const communityMaterials = 'docs/.vitepress/data/community-materials.json';
export const quickCodes = 'packages/shared/src/data/quick-codes.json';
export const communityPages = 'docs/.vitepress/data/community-pages.json';
export function approvedDate(s: ApprovedSubmission) {
  return new Date((s.approvedAt ?? new Date()).getTime() + 8 * 3600_000).toISOString().slice(0, 10);
}
export async function addCode(repo: RepoReader, entry: QuickCode) {
  const registry: QuickCode[] = JSON.parse((await repo.read(quickCodes)) ?? '[]');
  if (registry.some((r) => r.code === entry.code || r.path === entry.path))
    throw new MutationError('target_exists', 'quick_code');
  registry.push(entry);
  return { path: quickCodes, content: JSON.stringify(registry) };
}
export async function assertNewPage(repo: RepoReader, path: string, slug: string) {
  if (
    ['index', 'research', 'contribute'].includes(slug) ||
    (await repo.read(path)) !== null ||
    (await repo.list(path.slice(0, -3) + '/')).length
  )
    throw new MutationError('target_exists');
}
export function newline(body: string) {
  return body.replace(/\r\n/g, '\n').replace(/\n*$/, '\n');
}

// The caller supplies a snapshot. A later mutation in a batch sees earlier changes through RepoReader.
export async function mutate(s: ApprovedSubmission, repo: RepoReader): Promise<Mutation> {
  const p = s.payload;
  const path = docFileOf(pagePathOf(p));
  let changes: Mutation;
  let old: string | null = null;
  switch (p.type) {
    case 'course_material':
      changes = await courseMaterial(s, p, repo);
      break;
    case 'event_entry':
      changes = await eventEntry(s, p, repo, path);
      break;
    case 'faq_guide':
      changes = await faqGuide(s, p, repo, path);
      break;
    case 'quick_fix':
    case 'page_revision': {
      old = await repo.read(path);
      if (!old) throw new MutationError('base_conflict');
      const { front, body } = splitPage(old);
      const next = p.type === 'quick_fix' ? quickFix(s, p, body) : await pageRevision(s, p, body);
      if (newline(next) === newline(body)) throw new MutationError('no_change');
      changes = [{ path, content: front + newline(next) }];
      break;
    }
  }
  return Promise.all(
    changes.map(async (file) => {
      const options = {
        ...(prettierOptions as Options),
        parser: file.path.endsWith('.md') ? 'markdown' : 'json',
      } as const;
      if (old && (await format(old, options)) !== old) return file;
      const content = await format(file.content, options);
      if (old) {
        const { front, body } = splitPage(content);
        const original = splitPage(old);
        if (body === original.body) throw new MutationError('no_change');
        if (front !== original.front) return { ...file, content: original.front + body };
      }
      return { ...file, content };
    }),
  );
}
