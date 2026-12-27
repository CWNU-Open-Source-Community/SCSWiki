import { build } from 'esbuild';
import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const { metafile, outputFiles } = await build({
  absWorkingDir: root,
  entryPoints: ['src/main.ts'],
  outfile: 'dist/scswiki.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  minify: true,
  legalComments: 'none',
  banner: {
    js: '#!/usr/bin/env node\nimport {createRequire} from "node:module";const require=createRequire(import.meta.url);',
  },
  define: { __VERSION__: JSON.stringify(pkg.version) },
  metafile: true,
  write: false,
});

const packages = new Set();
for (const output of Object.values(metafile.outputs)) {
  for (const item of output.imports) {
    if (!item.path.startsWith('node:')) throw new Error('未打包的外部依赖 ' + item.path);
  }
  // pnpm nests one node_modules inside another. Start from the innermost one,
  // including the scope for packages such as @scope/name.
  for (const [path, input] of Object.entries(output.inputs)) {
    if (!input.bytesInOutput) continue;
    const parts = resolve(root, path).split(sep);
    const index = parts.lastIndexOf('node_modules');
    if (index < 0) continue;
    const end = index + (parts[index + 1].startsWith('@') ? 3 : 2);
    packages.add(parts.slice(0, end).join(sep));
  }
}

const licenses = [];
for (const dir of packages) {
  const { name, version } = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
  const files = (await readdir(dir)).filter((file) =>
    /^(?:licen[cs]e|copying)(?:[.-].+)?$/i.test(file),
  );
  if (!files.length) throw new Error('找不到依赖许可证 ' + name);
  for (const file of files.sort()) {
    const text = (await readFile(join(dir, file), 'utf8')).trim();
    if (!text) throw new Error('依赖许可证为空 ' + name);
    licenses.push(name + '@' + version + ' (' + file + ')\n\n' + text);
  }
}

// Parallel test suites can start the binary while another suite builds it.
await mkdir(join(root, 'dist'), { recursive: true });
async function publish(file, data, mode) {
  const dest = join(root, 'dist', file);
  const tmp = join(root, '.' + file + '.' + process.pid);
  try {
    await writeFile(tmp, data, { flag: 'wx', mode });
    await chmod(tmp, mode);
    await rename(tmp, dest);
  } finally {
    await rm(tmp, { force: true });
  }
}
await publish('THIRD_PARTY_LICENSES.txt', licenses.sort().join('\n\n-----\n\n') + '\n', 0o644);
await publish('scswiki.mjs', outputFiles[0].contents, 0o755);
