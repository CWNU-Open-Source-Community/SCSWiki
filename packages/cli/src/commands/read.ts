import { lstat, writeFile } from 'node:fs/promises';
import { type Api, CliError } from '../core/api';
import type { Flags } from './index';

async function canWrite(path: string, force: boolean) {
  try {
    const current = await lstat(path);
    if (!force || !current.isFile())
      throw new CliError(
        'file_exists',
        '输出文件或版本信息已存在。仅可用 --force 覆盖普通文件。',
        2,
      );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export async function read(api: Api, flags: Flags, page: string) {
  const data = await api.page(page);
  if (!flags.output) return { data, text: data.body };
  const body = flags.output;
  const sidecar = body + '.scswiki.json';
  const { path: pagePath, baseCommit, baseSha256 } = data;
  try {
    await Promise.all([canWrite(body, !!flags.force), canWrite(sidecar, !!flags.force)]);
    const options = { flag: flags.force ? 'w' : 'wx' };
    await writeFile(body, data.body, options);
    await writeFile(
      sidecar,
      JSON.stringify({ pagePath, baseCommit, baseSha256 }, null, 2) + '\n',
      options,
    );
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError('file_error', '无法写入正文或版本信息，请检查目录和文件权限。', 2);
  }
  return {
    data: { pagePath, baseCommit, baseSha256, file: body },
    text: `已保存 ${body} 和 ${sidecar}。\n`,
  };
}
