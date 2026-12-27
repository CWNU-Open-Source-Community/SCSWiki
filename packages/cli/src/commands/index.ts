import { parseArgs } from 'node:util';
import { type Api, CliError } from '../core/api';
import { login } from './login';
import { logout } from './logout';
import { whoami } from './whoami';
import { courses } from './courses';
import { search } from './search';
import { read } from './read';
import { validateFile } from './validate';
import { submit } from './submit';
import { submissions } from './submissions';
import { revise } from './revise';
import { withdraw } from './withdraw';

const options = {
  json: { type: 'boolean' },
  'api-url': { type: 'string' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
  'read-only': { type: 'boolean' },
  'no-browser': { type: 'boolean' },
  'token-stdin': { type: 'boolean' },
  kind: { type: 'string' },
  limit: { type: 'string' },
  output: { type: 'string', short: 'o' },
  force: { type: 'boolean' },
  file: { type: 'string' },
  'body-file': { type: 'string' },
  attach: { type: 'string', multiple: true },
  anonymous: { type: 'boolean' },
  draft: { type: 'boolean' },
  yes: { type: 'boolean' },
  id: { type: 'string' },
  status: { type: 'string' },
  type: { type: 'string' },
  'allow-dir': { type: 'string', multiple: true },
} as const;
function parseRaw(args: string[]) {
  return parseArgs({ args, options, allowPositionals: true, strict: true });
}
export type Flags = ReturnType<typeof parseRaw>['values'];
type Command = (api: Api, flags: Flags, arg: string) => Promise<{ data: unknown; text?: string }>;
const commands: Record<string, { args: [number, number]; options: string[]; run?: Command }> = {
  login: { args: [0, 0], options: ['read-only', 'no-browser', 'token-stdin'], run: login },
  logout: { args: [0, 0], options: [], run: logout },
  whoami: { args: [0, 0], options: [], run: whoami },
  courses: { args: [0, 1], options: [], run: courses },
  search: { args: [1, 1], options: ['kind', 'limit'], run: search },
  read: { args: [1, 1], options: ['output', 'force'], run: read },
  validate: { args: [1, 1], options: ['file', 'body-file'], run: validateFile },
  submit: {
    args: [1, 1],
    options: ['file', 'body-file', 'attach', 'anonymous', 'draft', 'yes'],
    run: submit,
  },
  submissions: { args: [0, 0], options: ['id', 'status', 'type', 'limit'], run: submissions },
  revise: { args: [1, 1], options: ['file', 'body-file', 'attach', 'draft', 'yes'], run: revise },
  withdraw: { args: [1, 1], options: ['yes'], run: withdraw },
  mcp: { args: [0, 0], options: ['allow-dir'] },
};

export const help = `用法：scswiki <命令> [--json] [--api-url <地址>] [--help] [--version]

  login [--read-only] [--no-browser] [--token-stdin]    在浏览器授权，或从标准输入读取令牌
  logout                                               撤销令牌并清除本机凭据
  whoami                                               查看登录状态
  courses [课程编号]                                   查看课程、资料分类和标题
  search <关键词> [--kind page|material|event] [--limit n]
  read <站内路径或快捷编号> [-o 文件.md] [--force]
  validate <类型> --file 稿件.json [--body-file 文件.md]
  submit <类型> --file 稿件.json [--body-file 文件.md] [--attach 文件]... [--anonymous] [--draft] [--yes]
  submissions [--id 编号] [--status 状态] [--type 类型] [--limit n]
  revise <编号> [--file 稿件.json] [--body-file 文件.md] [--attach 文件]... [--draft] [--yes]
  withdraw <编号> [--yes]                               永久撤回投稿
  mcp [--allow-dir 目录]...                             启动标准输入输出服务

类型：course_material、event_entry、page_revision、faq_guide、quick_fix。
`;

export function parse(args: string[]) {
  let parsed: ReturnType<typeof parseRaw>;
  try {
    parsed = parseRaw(args);
  } catch {
    throw new CliError(
      'usage',
      '参数有误，请运行 scswiki --help。令牌只能通过 login --token-stdin 输入。',
      2,
    );
  }
  const {
    values: flags,
    positionals: [command, ...positionals],
  } = parsed;
  const spec = Object.hasOwn(commands, command) ? commands[command] : undefined;
  const globals = ['json', 'api-url', 'help', 'version'];
  if (
    (command !== undefined && !spec) ||
    Object.keys(flags).some((key) => !globals.includes(key) && !spec?.options.includes(key)) ||
    (spec &&
      !flags.help &&
      !flags.version &&
      (positionals.length < spec.args[0] || positionals.length > spec.args[1]))
  ) {
    throw new CliError('usage', '命令或参数有误，请运行 scswiki --help。', 2);
  }
  return { command, positionals, flags };
}

export function execute(command: string, api: Api, flags: Flags, positionals: string[]) {
  return commands[command].run!(api, flags, positionals[0]);
}
