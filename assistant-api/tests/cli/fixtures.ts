import { execFile } from 'node:child_process';
import { mkdir, open, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { crc32 } from 'node:zlib';

const run = promisify(execFile);

export async function installPackedCli(dir: string) {
  const { stdout } = await run('npm', ['pack', '--json', '--pack-destination', dir], {
    cwd: 'packages/cli',
  });
  const [{ filename }] = JSON.parse(stdout);
  await writeFile(join(dir, 'package.json'), '{"private":true}');
  await run(
    'npm',
    ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', './' + filename],
    {
      cwd: dir,
    },
  );
  return join(dir, 'node_modules/scswiki/dist/scswiki.mjs');
}

export const pagePath = '/faq/community';
export const pageBody = '\n<ContentMeta />\n\n# 同学问答\n\n这里收录同学们共建的学习经验。\n';

export async function contentRepo(dir: string) {
  const cwd = join(dir, 'content');
  await mkdir(join(cwd, 'docs/faq'), { recursive: true });
  const git = async (...args: string[]) =>
    (await run('git', args, { cwd, env: { PATH: process.env.PATH, HOME: dir } })).stdout.trim();
  await git('init', '-b', 'main');
  const update = async (body: string) => {
    const source = `---
title: 同学问答
description: 同学们共建的学习经验问答。
category: faq
audience: [本科生]
content_type: experience
status: active
maintainers: [SCSWiki 维护组]
sources: []
---
${body}`;
    await writeFile(join(cwd, 'docs/faq/community.md'), source);
    await git('add', 'docs/faq/community.md');
    await git(
      '-c',
      'user.name=G7',
      '-c',
      'user.email=g7@example.invalid',
      'commit',
      '-m',
      '更新问答',
    );
    return { commit: await git('rev-parse', 'HEAD'), source };
  };
  return { cwd, update, initial: await update(pageBody) };
}

// A one-page PDF with a real page tree, content stream and byte-accurate xref table.
export function pdf(number: number) {
  const stream = `BT /F1 14 Tf 50 700 Td (OS notes ${number}) Tj ET\n`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let contents = '%PDF-1.4\n';
  let xref = 'xref\n0 6\n0000000000 65535 f \n';
  for (const [i, object] of objects.entries()) {
    xref += String(contents.length).padStart(10, '0') + ' 00000 n \n';
    contents += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  return (
    contents + xref + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${contents.length}\n%%EOF\n`
  );
}

export const zipSize = 90 * 1024 * 1024;

// One stored ZIP entry with matching local header, CRC and central directory.
// Reuse a 1 MiB buffer so the fixture does not mask a buffering bug in a child.
export async function writeZip(path: string, fill: string) {
  const name = Buffer.from('notes.txt');
  const local = Buffer.alloc(30 + name.length);
  const central = Buffer.alloc(46 + name.length);
  const end = Buffer.alloc(22);
  const size = zipSize - local.length - central.length - end.length;
  const block = Buffer.alloc(1024 * 1024, fill);
  const file = await open(path, 'wx');
  try {
    let crc = 0;
    await file.writeFile(local);
    for (let remaining = size; remaining > 0; remaining -= block.length) {
      const part = block.subarray(0, remaining);
      crc = crc32(part, crc);
      await file.writeFile(part);
    }
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(33, 12); // 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(size, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 30);
    name.copy(central, 46);
    end.writeUInt32LE(0x06054b50);
    end.writeUInt16LE(1, 8);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(central.length, 12);
    end.writeUInt32LE(local.length + size, 16);
    await file.writeFile(Buffer.concat([central, end]));
    await file.write(local, 0, local.length, 0);
  } finally {
    await file.close();
  }
}
