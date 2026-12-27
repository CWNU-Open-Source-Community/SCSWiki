import { mkdir, readFile, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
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

export const SKILL_SOURCE_REL = 'packages/cli/skills/scswiki-contribute/SKILL.md';
export const SKILL_PUBLIC_PATH = '/skills/scswiki-contribute/SKILL.md';

export function resolveSkillSourcePath(repoRoot: string): string {
  return path.join(path.resolve(repoRoot), SKILL_SOURCE_REL);
}

export async function emitSkill(repoRoot: string, outDir: string): Promise<Buffer> {
  const sourceFile = resolveSkillSourcePath(repoRoot);
  const destFile = path.join(path.resolve(outDir), SKILL_PUBLIC_PATH.replace(/^\/+/, ''));
  const raw = await readFile(sourceFile);
  await mkdir(path.dirname(destFile), { recursive: true });
  await writeFile(destFile, raw);
  return raw;
}

export function skillAssetDevPlugin(repoRoot: string): VitePlugin {
  const sourceFile = resolveSkillSourcePath(repoRoot);

  return {
    name: 'scswiki-skill-asset-dev',
    configureServer(server: DevServerLike) {
      server.middlewares.use(async (req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          next();
          return;
        }

        const rawPathname = (req.url ?? '').split(/[?#]/, 1)[0] ?? '';
        const basePrefix = server.config.base.replace(/\/+$/, '');
        const candidates = basePrefix
          ? [`${basePrefix}${SKILL_PUBLIC_PATH}`, SKILL_PUBLIC_PATH]
          : [SKILL_PUBLIC_PATH];

        if (!candidates.includes(rawPathname)) {
          next();
          return;
        }

        try {
          const raw = await readFile(sourceFile);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(req.method === 'HEAD' ? undefined : raw);
        } catch (error) {
          next(error);
        }
      });
    },
  };
}
