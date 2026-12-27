import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { it, expect, beforeAll, afterAll } from 'vitest';
import { checkFile } from '../../../src/jobs/archive-check';

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'scs-archive-test-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});
async function sample(bytes: Buffer) {
  const file = join(dir, 'sample');
  await writeFile(file, bytes);
  return file;
}
type Entry = { name: string; data?: Buffer; encrypted?: boolean; symlink?: boolean };
function zip(items: Entry[]) {
  const bodies: Buffer[] = [];
  const table: Buffer[] = [];
  let offset = 0;
  for (const { name, data = Buffer.from('文本'), encrypted, symlink } of items) {
    const utf = Buffer.from(name);
    const bytes = deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(encrypted ? 1 : 0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(bytes.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(utf.length, 26);
    bodies.push(local, utf, bytes);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    local.copy(entry, 6, 4);
    entry.writeUInt32LE(symlink ? 0xa0000000 : 0, 38);
    entry.writeUInt32LE(offset, 42);
    table.push(entry, utf);
    offset += local.length + utf.length + bytes.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(items.length, 8);
  end.writeUInt16LE(items.length, 10);
  end.writeUInt32LE(Buffer.concat(table).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...bodies, ...table, end]);
}
it.each(['../a', '/absolute', 'C:/file', 'a\\b', 'x\0y', 'some/../path'])(
  'rejects unsafe name %s',
  async (name) => {
    await expect(checkFile(await sample(zip([{ name }])), 'zip')).rejects.toMatchObject({
      code: 'archive_path',
    });
  },
);
it('rejects encryption, symlinks, executables and nested archives even when renamed', async () => {
  for (const [entry, code] of [
    [{ name: 'x', encrypted: true }, 'archive_encrypted'],
    [{ name: 'x', symlink: true }, 'archive_path'],
    [{ name: 'run.EXE' }, 'archive_forbidden_file'],
    [{ name: 'a', data: Buffer.from('MZ') }, 'archive_forbidden_file'],
    [{ name: 'a', data: Buffer.from('7f454c46', 'hex') }, 'archive_forbidden_file'],
    [{ name: 'a', data: Buffer.from('cffaedfe', 'hex') }, 'archive_forbidden_file'],
    [{ name: 'a.7z' }, 'archive_nested'],
    [{ name: 'file', data: zip([{ name: 'a' }]) }, 'archive_nested'],
  ] as const)
    await expect(checkFile(await sample(zip([entry])), 'zip')).rejects.toMatchObject({ code });
});
it('enforces count, actual inflated bytes, ratio, Office parts and CRC', async () => {
  const data = zip([{ name: 'a.html' }, { name: 'b.js' }, { name: 'c.sh' }]);
  const file = await sample(data);
  expect(await checkFile(file, 'zip')).toMatchObject({ entries: 3, inflatedBytes: 18 });
  await expect(checkFile(file, 'docx')).rejects.toMatchObject({ code: 'type_mismatch' });
  await expect(checkFile(file, 'zip', { maxEntries: 2 })).rejects.toMatchObject({
    code: 'archive_too_many_entries',
  });
  await expect(checkFile(file, 'zip', { maxBytes: 14 })).rejects.toMatchObject({
    code: 'archive_too_large',
  });
  data[data.indexOf(Buffer.from('504b0102', 'hex')) + 16] ^= 1;
  await expect(checkFile(await sample(data), 'zip')).rejects.toMatchObject({ code: 'corrupt' });
  const bomb = zip([{ name: 'bomb', data: Buffer.alloc(1024 * 1024) }]);
  bomb.writeUInt32LE(1, bomb.indexOf(Buffer.from('504b0102', 'hex')) + 24);
  await expect(checkFile(await sample(bomb), 'zip')).rejects.toMatchObject({
    code: 'archive_ratio',
  });
  expect(
    await checkFile(
      await sample(zip([{ name: '[Content_Types].xml' }, { name: 'word/document.xml' }])),
      'docx',
    ),
  ).toMatchObject({ entries: 2 });
});
it('checks encoding and magic bytes', async () => {
  for (const input of [Buffer.from([0xff]), Buffer.from('a\0b'), Buffer.from('<html>')])
    await expect(checkFile(await sample(input), 'txt')).rejects.toMatchObject({
      code: 'type_mismatch',
    });
  await expect(checkFile(await sample(Buffer.from('正文')), 'pdf')).rejects.toMatchObject({
    code: 'type_mismatch',
  });
  expect(await checkFile(await sample(Buffer.from('正文')), 'md')).toMatchObject({
    detectedMime: 'text/markdown',
  });
});
