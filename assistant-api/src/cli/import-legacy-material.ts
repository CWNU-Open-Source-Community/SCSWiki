import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  MATERIAL_CDN_ORIGIN,
  publicNameSchema,
  sha256Schema,
  uploadExtensionOf,
} from '@scswiki/shared';
import { z } from 'zod';
import { builtinCourseMaterials } from '../../../docs/.vitepress/materials';
import { createDatabase, type Database } from '../db/client';
import { readEnv } from '../env';
import { checkFile } from '../jobs/archive-check';
import { createStorage, type Storage } from '../lib/storage';

const maxBytes = 200 * 1024 * 1024;
const positive = z.coerce.number().int().positive();
const flags = z.object({
  file: z.string().min(1),
  course: z.string().refine((k) => Object.hasOwn(builtinCourseMaterials, k)),
  name: publicNameSchema,
  operator: z.string().trim().min(1).max(80),
  'expect-bytes': positive.max(maxBytes),
  'expect-sha256': sha256Schema,
  'max-entries': positive.optional(),
  'max-bytes': positive.optional(),
  'max-ratio': positive.optional(),
  'dry-run': z.boolean().optional(),
  'allow-nested': z.boolean().optional(),
});
function parse(args: string[]) {
  const str = { type: 'string' } as const;
  return flags.parse(
    parseArgs({
      args,
      options: {
        file: str,
        course: str,
        name: str,
        operator: str,
        'expect-bytes': str,
        'expect-sha256': str,
        'max-entries': str,
        'max-bytes': str,
        'max-ratio': str,
        'dry-run': { type: 'boolean' },
        'allow-nested': { type: 'boolean' },
      },
    }).values,
  );
}

export async function fingerprint(stream: Readable, cap = maxBytes) {
  let size = 0;
  const hash = createHash('sha256');
  for await (const bytes of stream as AsyncIterable<Buffer>) {
    size += bytes.length;
    if (size > cap) return null;
    hash.update(bytes);
  }
  return { size, sha256: hash.digest('hex') };
}
type Services = { db: Database; storage: Storage };
export async function importLegacy(
  args: string[],
  services?: Services,
  log: (line: string) => void = console.log,
): Promise<number> {
  let input: z.infer<typeof flags>, actual: Awaited<ReturnType<typeof fingerprint>>;
  try {
    input = parse(args);
    const info = await stat(input.file);
    if (!info.isFile() || info.size !== input['expect-bytes']) return 2;
    actual = await fingerprint(createReadStream(input.file));
  } catch {
    return 2;
  }
  if (!actual || actual.sha256 !== input['expect-sha256'] || actual.size !== input['expect-bytes'])
    return 2;
  const { size, sha256 } = actual;
  const { file, operator, course, name } = input;
  const ext = uploadExtensionOf(file);
  if (!ext || basename(file).length > 200) return 2;
  let scan: Awaited<ReturnType<typeof checkFile>>;
  try {
    scan = await checkFile(file, ext, {
      legacy: true,
      allowNested: input['allow-nested'],
      maxEntries: input['max-entries'],
      maxBytes: input['max-bytes'],
      maxRatio: input['max-ratio'],
    });
  } catch {
    return 3;
  }
  const key = `public/materials/${course}/${sha256.slice(0, 12)}-${name}.${ext}`;
  const summary = { key, url: MATERIAL_CDN_ORIGIN + '/' + key, size, sha256, scan };
  log(JSON.stringify(summary));
  if (input['dry-run']) return 0;
  const env = services ? undefined : readEnv();
  const { db, storage } = services ?? {
    db: createDatabase(env!.databaseUrl),
    storage: createStorage(env!),
  };
  try {
    type Existing = {
      id: string;
      status: string;
      sha256: string;
      size_bytes: string;
      source: string;
    };
    const find = async () =>
      (
        await db.query<Existing>(
          `SELECT id,status,sha256,size_bytes,source FROM attachments WHERE public_key=$1 AND status IN ('promoting','public')`,
          [key],
        )
      )[0];
    let row = await find();
    if (!row) {
      await db.query(
        `INSERT INTO attachments(source,status,original_name,extension,declared_mime,detected_mime,size_bytes,sha256,sha256_verified_at,course_key,public_key,scan_result)
    VALUES('legacy_import','promoting',$1,$2,$3,$3,$4,$5,now(),$6,$7,$8::jsonb) ON CONFLICT DO NOTHING`,
        [
          basename(file),
          ext,
          scan.detectedMime,
          size,
          sha256,
          course,
          key,
          JSON.stringify({ ...scan, sha256Verified: true, av: 'not_configured' }),
        ],
      );
      row = await find();
    }
    if (
      !row ||
      row.source !== 'legacy_import' ||
      row.sha256 !== sha256 ||
      Number(row.size_bytes) !== size
    )
      return 4;
    const exists = await storage.head(key);
    if (!exists) {
      await storage.put(key, createReadStream(file), size, scan.detectedMime, basename(key));
    } else if (exists.size !== size) return 4;
    const verified = await fingerprint((await storage.get(key)).stream, size);
    if (verified?.size !== size || verified.sha256 !== sha256) return 4;
    if (row.status === 'public') {
      log('already imported');
      return 0;
    }
    await db.tx(async (tx) => {
      const changed = await tx.query(
        `UPDATE attachments SET status='public',sha256_verified_at=now(),published_at=now(),updated_at=now()
   WHERE id=$1 AND status='promoting' RETURNING id`,
        [row.id],
      );
      if (changed.length)
        await tx.query(
          `INSERT INTO audit_logs(actor_type,actor_label,action,entity_type,entity_id,after)
   VALUES('cli',$1,'material.legacy_import','attachment',$2,$3::jsonb)`,
          [operator, row.id, JSON.stringify({ operator, ...summary })],
        );
    });
    return 0;
  } catch {
    return 5;
  } finally {
    if (!services) {
      storage.close?.();
      await db.close();
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  importLegacy(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
      if (code)
        console.error(
          [
            '',
            '',
            'Invalid arguments or local file mismatch',
            'Archive validation failed',
            'Object differs, no overwrite attempted',
            'Storage or database unavailable',
          ][code],
        );
    })
    .catch(() => {
      console.error('Import unavailable');
      process.exitCode = 5;
    });
}
