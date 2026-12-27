import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { slugifyHeading } from '../../../scripts/assistant-index';
import { fail } from '../http/errors';

const exec = promisify(execFile);
export async function mergeBody(
  current: string,
  base: string,
  proposed: string,
): Promise<string | null> {
  if (current === base || current === proposed) return proposed;
  if (proposed === base) return current;
  const dir = await mkdtemp(join(tmpdir(), 'scs-merge-'));
  try {
    const files = ['current', 'base', 'proposed'];
    await Promise.all(
      [current, base, proposed].map((text, i) => writeFile(join(dir, files[i]), text)),
    );
    const { stdout } = await exec('git', ['merge-file', '-p', ...files], {
      cwd: dir,
      timeout: 2000,
    });
    return stdout;
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      typeof error.code === 'number' &&
      error.code >= 1 &&
      error.code <= 127
    )
      return null;
    throw error;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function matches(body: string, quote: string, anchor?: string): number[] {
  if (!quote) return [];
  let start = 0,
    end = body.length;
  if (anchor) {
    let level = 0;
    let fence = '';
    for (const line of body.matchAll(/^.*$/gm)) {
      const marker = /^ {0,3}([~]{3,}|[\x60]{3,})/.exec(line[0])?.[1];
      if (marker) {
        if (!fence) fence = marker;
        else if (marker.startsWith(fence)) fence = '';
        continue;
      }
      const heading = !fence && /^ {0,3}(#{1,6})\s+(.+)/.exec(line[0]);
      if (!heading) continue;
      if (level && heading[1].length <= level) {
        end = line.index;
        break;
      }
      if (!level && slugifyHeading(heading[2]) === anchor.replace(/^#/, '')) {
        start = line.index;
        level = heading[1].length;
      }
    }
    if (!level) return [];
  }
  const indexes: number[] = [];
  for (
    let i = body.indexOf(quote, start);
    i >= 0 && i + quote.length <= end;
    i = body.indexOf(quote, i + 1)
  )
    indexes.push(i);
  return indexes;
}
export function resolveBody(body: string, quote: string, replacement: string, anchor?: string) {
  const found = matches(body, quote, anchor);
  if (found.length !== 1) fail('quote_not_found');
  return body.slice(0, found[0]) + replacement + body.slice(found[0] + quote.length);
}
