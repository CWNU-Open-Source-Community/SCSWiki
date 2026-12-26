import type { RuntimeChunk } from '../rag';
import type { AssistantIndexInfo } from '../index-file';

export type ActivePatch = {
  id: string;
  targetUrl: string;
  op: 'add' | 'replace_page';
  chunks: RuntimeChunk[];
  createdAt: Date | string;
};
export interface KnowledgeOverlay {
  setBase(chunks: RuntimeChunk[], info: AssistantIndexInfo | null): void;
  applyPatches(patches: ActivePatch[]): void;
  effectiveChunks(): RuntimeChunk[];
}
export function normalizeUrl(url: string) {
  return (
    url
      .split(/[?#]/)[0]
      .replace(/\.html$/, '')
      .replace(/\/$/, '') || '/'
  );
}
export function createOverlay(): KnowledgeOverlay {
  let base: RuntimeChunk[] = [],
    patches: ActivePatch[] = [],
    visible: RuntimeChunk[] = [];
  function rebuild() {
    const removed = new Set(
      patches.filter((p) => p.op === 'replace_page').map((p) => normalizeUrl(p.targetUrl)),
    );
    visible = base
      .filter((c) => !removed.has(normalizeUrl(c.url)))
      .concat(patches.flatMap((p) => p.chunks));
  }
  return {
    setBase(chunks) {
      base = chunks;
      rebuild();
    },
    applyPatches(next) {
      patches = [...next].sort(
        (a, b) =>
          new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() ||
          a.id.localeCompare(b.id),
      );
      rebuild();
    },
    effectiveChunks: () => visible,
  };
}
