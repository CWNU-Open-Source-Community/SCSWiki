import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type StaticPageContributor = {
  name: string;
  githubLogin?: string;
  githubId?: string;
};

export const GIT_CONTRIBUTORS_LOG_FORMAT = '%x1e%an%x1f%ae%x1f%B%x1f';

const defaultRepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const githubIdNoreplyPattern = /^(\d+)\+([^@\s]+)@users\.noreply\.github\.com$/i;
const githubLoginNoreplyPattern = /^([^@+\s]+)@users\.noreply\.github\.com$/i;
const coAuthoredByPattern = /^\s*co-authored-by:\s*(.+?)\s*<([^<>]+)>\s*$/gim;
const anonymousTrailerPattern = /^\s*scs-contributor:\s*anonymous\s*$/im;
const rootNonDocMarkdown = new Set([
  'agents.md',
  'changelog.md',
  'claude.md',
  'content_guide.md',
  'contributing.md',
  'license.md',
  'readme.md',
  'security.md',
]);

function isBotIdentity(name: string, email: string): boolean {
  const cleanName = name.trim();
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanName) return true;
  if (/\[bot\]/i.test(cleanName) || /\[bot\]/i.test(cleanEmail)) return true;
  if (cleanName.toLowerCase() === 'anonymous') return true;
  if (
    /^(?:github-actions|dependabot|renovate|codecov|greenkeeper|snyk-bot|allcontributors|scswiki-bot|scswiki-sync)(?:\b|\[)/i.test(
      cleanName,
    )
  ) {
    return true;
  }
  if (/\bgithub-actions\b/i.test(cleanName) || /\bgithub-actions\b/i.test(cleanEmail)) {
    return true;
  }
  if (cleanEmail === 'noreply@anthropic.com' || /@anthropic\.com$/i.test(cleanEmail)) {
    if (/^claude\b/i.test(cleanName) || cleanEmail === 'noreply@anthropic.com') {
      return true;
    }
  }
  return false;
}

function sanitizeDisplayName(rawName: string): string {
  const trimmed = rawName.replace(/[\u0000-\u001f\u007f<>]/g, '').trim();
  if (!trimmed) return '';
  // Never allow an email address configured as git user.name to leak through `name`.
  if (trimmed.includes('@')) {
    const localPart = trimmed.split('@', 1)[0]?.trim() ?? '';
    return localPart;
  }
  return trimmed;
}

function buildContributor(rawName: string, rawEmail: string): StaticPageContributor | null {
  if (isBotIdentity(rawName, rawEmail)) return null;
  const name = sanitizeDisplayName(rawName);
  if (!name || isBotIdentity(name, rawEmail)) return null;

  const cleanEmail = rawEmail.trim();
  const idMatch = githubIdNoreplyPattern.exec(cleanEmail);
  if (idMatch) {
    const githubId = idMatch[1]!;
    const githubLogin = idMatch[2]!;
    if (!githubLogin.includes('@') && !/\[bot\]/i.test(githubLogin)) {
      return { name, githubLogin, githubId };
    }
  }

  const loginMatch = githubLoginNoreplyPattern.exec(cleanEmail);
  if (loginMatch) {
    const githubLogin = loginMatch[1]!;
    if (!githubLogin.includes('@') && !/\[bot\]/i.test(githubLogin)) {
      return { name, githubLogin };
    }
  }

  return { name };
}

function normalizeDocRelativePath(rawFileLine: string): string | null {
  const cleaned = rawFileLine.trim().replaceAll('\\', '/').replace(/^\/+/, '');
  if (!cleaned || !cleaned.endsWith('.md')) return null;

  if (cleaned.startsWith('docs/')) {
    const rel = cleaned.slice('docs/'.length);
    if (!rel || rel.startsWith('.vitepress/')) return null;
    return rel;
  }

  if (cleaned.startsWith('.vitepress/')) return null;
  if (!cleaned.includes('/') && rootNonDocMarkdown.has(cleaned.toLowerCase())) {
    return null;
  }
  return cleaned;
}

type ParsedCommitRecord = {
  authorName: string;
  authorEmail: string;
  body: string;
  files: string[];
};

function parseRecordSeparatedLog(rawLog: string): ParsedCommitRecord[] {
  const records: ParsedCommitRecord[] = [];
  for (const chunk of rawLog.split('\x1e')) {
    if (!chunk.trim()) continue;
    const parts = chunk.split('\x1f');
    if (parts.length < 3) continue;
    const authorName = parts[0] ?? '';
    const authorEmail = parts[1] ?? '';
    const body = parts[2] ?? '';
    const filesBlock = parts.slice(3).join('\n');
    const files = filesBlock
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    records.push({ authorName, authorEmail, body, files });
  }
  return records;
}

function parseStandardGitLog(rawLog: string): ParsedCommitRecord[] {
  const records: ParsedCommitRecord[] = [];
  const blocks = rawLog.split(/^commit [0-9a-f]{7,40}\b[^\n]*\r?\n/m);
  for (const block of blocks) {
    if (!block.trim()) continue;
    const lines = block.split(/\r?\n/);
    let authorName = '';
    let authorEmail = '';
    let index = 0;
    while (index < lines.length && lines[index]!.trim() !== '') {
      const line = lines[index]!;
      const authorMatch = /^Author:\s*(.+?)\s*<([^<>]+)>\s*$/i.exec(line);
      if (authorMatch) {
        authorName = authorMatch[1]!;
        authorEmail = authorMatch[2]!;
      }
      index += 1;
    }
    while (index < lines.length && lines[index]!.trim() === '') index += 1;

    const bodyLines: string[] = [];
    const files: string[] = [];
    for (; index < lines.length; index += 1) {
      const line = lines[index]!;
      if (line.startsWith('    ') || line.startsWith('\t')) {
        bodyLines.push(line.replace(/^(?:    |\t)/, ''));
      } else if (line.trim() !== '') {
        files.push(line.trim());
      }
    }
    records.push({ authorName, authorEmail, body: bodyLines.join('\n'), files });
  }
  return records;
}

function contributorIdentityKey(person: StaticPageContributor): string {
  if (person.githubId) return `ghid:${person.githubId}`;
  if (person.githubLogin) return `gh:${person.githubLogin.toLowerCase()}`;
  return `name:${person.name.toLowerCase()}`;
}

export function parseGitContributorsLog(rawLog: string): Map<string, StaticPageContributor[]> {
  const byPage = new Map<string, StaticPageContributor[]>();
  if (!rawLog.trim()) return byPage;

  const commits = rawLog.includes('\x1e')
    ? parseRecordSeparatedLog(rawLog)
    : parseStandardGitLog(rawLog);

  for (const commit of commits) {
    if (anonymousTrailerPattern.test(commit.body)) {
      continue;
    }

    const commitPeople: StaticPageContributor[] = [];
    const primary = buildContributor(commit.authorName, commit.authorEmail);
    if (primary) {
      commitPeople.push(primary);
    }

    for (const match of commit.body.matchAll(coAuthoredByPattern)) {
      const coAuthor = buildContributor(match[1] ?? '', match[2] ?? '');
      if (coAuthor) {
        commitPeople.push(coAuthor);
      }
    }

    if (commitPeople.length === 0) continue;

    const docFiles = new Set<string>();
    for (const rawFile of commit.files) {
      const rel = normalizeDocRelativePath(rawFile);
      if (rel) docFiles.add(rel);
    }
    if (docFiles.size === 0) continue;

    for (const rel of docFiles) {
      const list = byPage.get(rel) ?? [];
      for (const candidate of commitPeople) {
        const candidateKey = contributorIdentityKey(candidate);
        const existing = list.find(
          (item) =>
            contributorIdentityKey(item) === candidateKey ||
            item.name.toLowerCase() === candidate.name.toLowerCase() ||
            (item.githubLogin &&
              candidate.githubLogin &&
              item.githubLogin.toLowerCase() === candidate.githubLogin.toLowerCase()),
        );
        if (existing) {
          if (!existing.githubLogin && candidate.githubLogin) {
            existing.githubLogin = candidate.githubLogin;
          }
          if (!existing.githubId && candidate.githubId) {
            existing.githubId = candidate.githubId;
          }
        } else {
          list.push({ ...candidate });
        }
      }
      byPage.set(rel, list);
    }
  }

  return byPage;
}

export function staticContributorAvatarUrl(contributor: StaticPageContributor): string | null {
  if (contributor.githubId && /^\d+$/.test(contributor.githubId)) {
    return `https://avatars.githubusercontent.com/u/${contributor.githubId}?s=64`;
  }
  if (contributor.githubLogin) {
    return `https://github.com/${encodeURIComponent(contributor.githubLogin)}.png?size=64`;
  }
  return null;
}

const cacheByRoot = new Map<string, Map<string, StaticPageContributor[]>>();

export function loadStaticContributorsMap(
  repoRoot = defaultRepoRoot,
): Map<string, StaticPageContributor[]> {
  const resolvedRoot = path.resolve(repoRoot);
  const cached = cacheByRoot.get(resolvedRoot);
  if (cached) return cached;

  try {
    const rawLog = execFileSync(
      'git',
      [
        'log',
        '--no-merges',
        '--name-only',
        `--format=${GIT_CONTRIBUTORS_LOG_FORMAT}`,
        '--',
        'docs',
      ],
      {
        cwd: resolvedRoot,
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    const parsed = parseGitContributorsLog(rawLog);
    cacheByRoot.set(resolvedRoot, parsed);
    return parsed;
  } catch {
    const empty = new Map<string, StaticPageContributor[]>();
    cacheByRoot.set(resolvedRoot, empty);
    return empty;
  }
}

export function getStaticPageContributors(
  relativePath: string,
  repoRoot = defaultRepoRoot,
): StaticPageContributor[] {
  const normalized = relativePath
    .replaceAll('\\', '/')
    .replace(/^\/+/, '')
    .replace(/^docs\//, '');
  const list = loadStaticContributorsMap(repoRoot).get(normalized);
  return list ? list.map((item) => ({ ...item })) : [];
}
