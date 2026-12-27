// Keep this bootstrap free of static imports. A dependency that logs during
// initialization must never write onto the MCP transport.
const { protectStreams, terminal } = await import('./core/output');
const write = protectStreams();
const args = process.argv.slice(2);
const shutdown = new AbortController();
let json = args.includes('--json');
let mcp = false;
const { Api, CliError } = await import('./core/api');
const { parse, help, execute } = await import('./commands');

function emit(data: unknown, text?: string) {
  const body =
    json || text === undefined ? JSON.stringify(data, null, json ? undefined : 2) + '\n' : text;
  write(terminal(body, process.stdout.isTTY));
}

try {
  const { command, positionals, flags } = parse(args);
  json = Boolean(flags.json);
  mcp = command === 'mcp' && !flags.help && !flags.version;
  if (flags.version) {
    emit({ version: __VERSION__ }, __VERSION__ + '\n');
  } else if (flags.help || !command) {
    emit({ help }, help);
  } else {
    const api = new Api(mcp ? 'mcp' : 'cli', flags['api-url'], shutdown.signal);
    if (mcp) {
      const { serve } = await import('./mcp/server');
      await serve(api, flags['allow-dir'] ?? [], write, shutdown);
    } else {
      process.once('SIGINT', () => {
        shutdown.abort();
        process.exit(130);
      });
      const result = await execute(command, api, flags, positionals);
      emit(result.data, result.text);
    }
  }
} catch (failure) {
  const error =
    failure instanceof CliError ? failure : new CliError('unexpected_error', '命令执行失败。', 1);
  const { code, message, details = null, requestId = null } = error;
  if (json && !mcp) emit({ error: { code, message, details, requestId } });
  else {
    console.error(message);
    if (details !== null) console.error(JSON.stringify(details, null, 2));
    if (requestId) console.error('请求编号 ' + requestId);
  }
  process.exitCode = error.exit;
}
declare const __VERSION__: string;
export {};
