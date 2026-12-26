import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import fg from 'fast-glob';
import matter from 'gray-matter';
import type { UserConfig } from 'vitepress';

type VitePlugin = NonNullable<NonNullable<UserConfig['vite']>['plugins']>[number];
type DevServerLike = {
  config: { base: string };
  middlewares: {
    use(
      fn: (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => void,
    ): void;
  };
};

export type PageSourceEntry = {
  sha256: string;
  bytes: number;
  title: string;
};

export type PageSourcesManifest = {
  version: 1;
  commit: string;
  pages: Record<string, PageSourceEntry>;
};

export const FALLBACK_GIT_COMMIT = '0000000000000000000000000000000000000000';

export function resolvePageSourcesCommit(cwd: string): string {
  try {
    const out = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return /^[0-9a-f]{40}$/i.test(out) ? out.toLowerCase() : FALLBACK_GIT_COMMIT;
  } catch {
    return FALLBACK_GIT_COMMIT;
  }
}

export function shouldIncludePageSource(
  relativePath: string,
  frontmatter: Record<string, unknown>,
): boolean {
  const normalized = relativePath.replaceAll('\\', '/').replace(/^\/+/, '');
  if (!normalized.endsWith('.md') || normalized.startsWith('.vitepress/')) {
    return false;
  }
  return frontmatter.meta_exempt !== true && normalized !== 'events/index.md';
}

export function computePageSourceEntry(
  rawBytes: Buffer | Uint8Array,
  frontmatter?: Record<string, unknown>,
): PageSourceEntry {
  const data =
    frontmatter ?? (matter(Buffer.from(rawBytes).toString('utf8')).data as Record<string, unknown>);
  return {
    sha256: createHash('sha256').update(rawBytes).digest('hex'),
    bytes: rawBytes.byteLength,
    title: typeof data.title === 'string' ? data.title : '',
  };
}

async function scanEligiblePageSources(docsDir: string) {
  const root = path.resolve(docsDir);
  const files = (
    await fg('**/*.md', {
      cwd: root,
      ignore: ['.vitepress/**'],
    })
  )
    .map((file) => file.replaceAll('\\', '/'))
    .sort();

  const entries: Array<{ relativePath: string; raw: Buffer; entry: PageSourceEntry }> = [];
  for (const relativePath of files) {
    const raw = await readFile(path.join(root, relativePath));
    const data = matter(raw.toString('utf8')).data as Record<string, unknown>;
    if (!shouldIncludePageSource(relativePath, data)) {
      continue;
    }
    entries.push({
      relativePath,
      raw,
      entry: computePageSourceEntry(raw, data),
    });
  }
  return entries;
}

export async function buildPageSourcesManifest(
  docsDir: string,
  options?: { commit?: string },
): Promise<PageSourcesManifest> {
  const commit = options?.commit ?? resolvePageSourcesCommit(docsDir);
  const entries = await scanEligiblePageSources(docsDir);
  const pages: Record<string, PageSourceEntry> = {};
  for (const { relativePath, entry } of entries) {
    pages[relativePath] = entry;
  }
  return {
    version: 1,
    commit,
    pages,
  };
}

export async function emitPageSources(
  docsDir: string,
  outDir: string,
  options?: { commit?: string },
): Promise<PageSourcesManifest> {
  const commit = options?.commit ?? resolvePageSourcesCommit(docsDir);
  const entries = await scanEligiblePageSources(docsDir);
  const destRoot = path.join(path.resolve(outDir), 'page-source');
  await mkdir(destRoot, { recursive: true });

  const pages: Record<string, PageSourceEntry> = {};
  for (const { relativePath, raw, entry } of entries) {
    pages[relativePath] = entry;
    const targetFile = path.join(destRoot, relativePath);
    await mkdir(path.dirname(targetFile), { recursive: true });
    await writeFile(targetFile, raw);
  }

  const manifest: PageSourcesManifest = {
    version: 1,
    commit,
    pages,
  };
  await writeFile(path.join(destRoot, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

export function pageSourcesDevPlugin(docsDir: string): VitePlugin {
  const rootResolved = path.resolve(docsDir);

  return {
    name: 'scswiki-page-sources-dev',
    configureServer(server: DevServerLike) {
      server.middlewares.use(async (req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          next();
          return;
        }

        const rawPathname = (req.url ?? '').split(/[?#]/, 1)[0] ?? '';
        const basePrefix = server.config.base.replace(/\/+$/, '');
        const candidates = basePrefix
          ? [`${basePrefix}/page-source/`, '/page-source/']
          : ['/page-source/'];
        const matchedPrefix = candidates.find((prefix) => rawPathname.startsWith(prefix));
        if (!matchedPrefix) {
          next();
          return;
        }

        let subPath: string;
        try {
          subPath = decodeURIComponent(rawPathname.slice(matchedPrefix.length));
        } catch {
          res.statusCode = 400;
          res.end('Bad Request');
          return;
        }

        if (!subPath || subPath.includes('\0')) {
          res.statusCode = 404;
          res.end('Not Found');
          return;
        }

        if (subPath === 'manifest.json') {
          try {
            const manifest = await buildPageSourcesManifest(rootResolved);
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            res.end(req.method === 'HEAD' ? undefined : JSON.stringify(manifest));
          } catch (error) {
            next(error);
          }
          return;
        }

        const targetResolved = path.resolve(rootResolved, subPath);
        const rel = path.relative(rootResolved, targetResolved).replaceAll('\\', '/');
        if (
          !rel ||
          rel.startsWith('..') ||
          path.isAbsolute(rel) ||
          rel.startsWith('.vitepress/') ||
          !rel.endsWith('.md')
        ) {
          res.statusCode = 404;
          res.end('Not Found');
          return;
        }

        try {
          const raw = await readFile(targetResolved);
          const data = matter(raw.toString('utf8')).data as Record<string, unknown>;
          if (!shouldIncludePageSource(rel, data)) {
            res.statusCode = 404;
            res.end('Not Found');
            return;
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(req.method === 'HEAD' ? undefined : raw);
        } catch {
          res.statusCode = 404;
          res.end('Not Found');
        }
      });
    },
  };
}
