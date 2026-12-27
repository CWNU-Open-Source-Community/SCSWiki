import { readFile } from 'node:fs/promises';
import { parse as parsePath } from 'node:path';
import { submissionTypes, type SubmissionType, uuidSchema } from '@scswiki/shared';
import { CliError } from '../core/api';
import type { Flags } from './index';

export function submissionType(value: string): SubmissionType {
  const type = submissionTypes.find((t) => t === value);
  if (!type) throw new CliError('usage', '未知投稿类型，请运行 scswiki --help。', 2);
  return type;
}

export function submissionId(value: string) {
  if (!uuidSchema.safeParse(value).success)
    throw new CliError('usage', '请输入有效的投稿编号（UUID）。', 2);
  return value;
}

async function textFile(path: string) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(await readFile(path));
  } catch {
    throw new CliError('file_error', '无法读取 UTF-8 文件 ' + path, 4);
  }
}

async function readObject(path: string): Promise<Record<string, unknown>> {
  const text = await textFile(path);
  try {
    const object: unknown = JSON.parse(text);
    if (object && typeof object === 'object' && !Array.isArray(object))
      return object as Record<string, unknown>;
  } catch {
    /* Report one consistent error without including file contents. */
  }
  throw new CliError('invalid_json', '稿件必须是 JSON 对象。');
}

function readFirst(): never {
  throw new CliError(
    'missing_base',
    '缺少或无法确认原始版本，请先使用 scswiki read <路径> -o 文件.md，再在原文上修改。',
    2,
  );
}

export async function loadPayload(
  type: SubmissionType,
  flags: Flags,
  current?: Record<string, unknown>,
) {
  if (!flags.file && !current) throw new CliError('usage', '请用 --file 指定稿件 JSON 文件。', 2);
  const payload = flags.file ? await readObject(flags.file) : { ...current };
  if (Object.hasOwn(payload, 'type') && payload.type !== type)
    throw new CliError('validation_failed', '稿件类型与命令或原稿不一致。');
  payload.type = type;
  const bodyFile = flags['body-file'];
  if (bodyFile) {
    const field =
      type === 'page_revision'
        ? 'proposedBody'
        : type === 'event_entry'
          ? 'body'
          : type === 'faq_guide'
            ? payload.kind === 'faq'
              ? 'answer'
              : 'body'
            : undefined;
    if (!field || (flags.file && Object.hasOwn(payload, field)))
      throw new CliError('usage', '此类型不支持 --body-file，或 JSON 已有正文。', 2);
    if (type === 'page_revision') {
      let sidecar: Record<string, unknown>;
      try {
        sidecar = await readObject(bodyFile + '.scswiki.json');
      } catch {
        readFirst();
      }
      for (const key of ['pagePath', 'baseCommit', 'baseSha256']) {
        if (flags.file && payload[key] !== undefined && payload[key] !== sidecar[key]) readFirst();
        payload[key] = sidecar[key];
      }
    }
    payload[field] = await textFile(bodyFile);
  }
  if (
    ['page_revision', 'quick_fix'].includes(type) &&
    (!payload.pagePath || !payload.baseCommit || !payload.baseSha256)
  )
    readFirst();

  if (
    !flags.file &&
    Array.isArray(payload.files) &&
    payload.files.some((f) => f && typeof f === 'object' && Object.hasOwn(f, 'path'))
  ) {
    throw new CliError(
      'validation_failed',
      '草稿不能指定本地文件。请用 --file 明确指定要上传的资料。',
    );
  }
  if (flags.attach) {
    if (type !== 'course_material') throw new CliError('usage', '只有课程资料能使用 --attach。', 2);
    if (payload.files !== undefined && !Array.isArray(payload.files))
      throw new CliError('validation_failed', 'files 应为数组。');
    payload.files = [
      ...(payload.files ?? []),
      ...flags.attach.map((path) => ({ path, title: parsePath(path).name })),
    ];
  }
  return payload;
}
