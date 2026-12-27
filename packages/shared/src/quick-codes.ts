import registry from './data/quick-codes.json';

// M- is a course, E- an event, P- any other page. `breadcrumb` is the text the bots print.
export type QuickCode = { code: string; path: string; title: string; breadcrumb: string };

const byCode = new Map<string, QuickCode>(registry.map((entry) => [entry.code, entry]));

/** Accepts '#M-OS', '＃m-os' or 'M-OS'. Only registry entries are ever returned. */
export function resolveQuickCode(input: string): QuickCode | null {
  const code = input.normalize('NFKC').trim().toUpperCase().replace(/^#/, '');
  return /^(?:M|E|P)-[A-Z0-9-]+$/.test(code) ? (byCode.get(code) ?? null) : null;
}

const byPath = new Map<string, QuickCode>(registry.map((entry) => [entry.path, entry]));

/** Registry entry of a site path such as '/materials/computer-os'; null when the page has no code. */
export function quickCodeOf(path: string): QuickCode | null {
  return byPath.get(path) ?? null;
}
