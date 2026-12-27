import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

export async function buildBin() {
  await promisify(execFile)(process.execPath, [
    fileURLToPath(new URL('../build.mjs', import.meta.url)),
  ]);
  return fileURLToPath(new URL('../dist/scswiki.mjs', import.meta.url));
}
