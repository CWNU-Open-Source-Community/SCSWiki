import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineLoader } from 'vitepress';

export type MaterialSizesMap = Record<string, number>;

declare const data: MaterialSizesMap;
export { data };

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const publicRoot = path.resolve(currentDir, '../public');
const materialsRoot = path.join(publicRoot, 'materials');

function collectMaterialSizes(directory: string, result: MaterialSizesMap) {
  if (!fs.existsSync(directory)) return;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      collectMaterialSizes(fullPath, result);
    } else if (entry.isFile()) {
      const href = `/${path.relative(publicRoot, fullPath).split(path.sep).join('/')}`;
      result[href] = fs.statSync(fullPath).size;
    }
  }
}

export default defineLoader({
  watch: ['../public/materials/**'],
  load(): MaterialSizesMap {
    const sizes: MaterialSizesMap = {};
    collectMaterialSizes(materialsRoot, sizes);
    return sizes;
  },
});
