import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
assert(args.length <= 1, '用法：node smoke-pack.mjs [tarball]');
const work = await mkdtemp(join(tmpdir(), 'scswiki-pack-'));
const project = join(work, 'project');
const env = { ...process.env, SCSWIKI_CONFIG_DIR: join(work, 'private') };
delete env.SCSWIKI_TOKEN;
delete env.SCSWIKI_API_URL;

function npm(cwd, ...argv) {
  const windows = process.platform === 'win32';
  if (windows) argv.unshift(join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'));
  return execFileSync(windows ? process.execPath : 'npm', argv, { cwd, env, encoding: 'utf8' });
}

async function packAndCheck() {
  const [info] = JSON.parse(npm(root, 'pack', '--json', '--pack-destination', work));
  const files = [
    'package.json',
    'README.md',
    'LICENSE',
    'dist/scswiki.mjs',
    'dist/THIRD_PARTY_LICENSES.txt',
    'skills/scswiki-contribute/SKILL.md',
  ];
  assert.deepEqual(info.files.map((file) => file.path).sort(), files.sort());
  assert(
    info.unpackedSize <= 600_000 &&
      info.files.find((f) => f.path === 'dist/scswiki.mjs').size <= 600_000,
  );
  const tarball = join(work, info.filename);
  // Git Bash on Windows finds GNU tar first, which takes the C: of a full path for a host name.
  execFileSync('tar', ['-xzf', info.filename], { cwd: work });
  for (const file of files) {
    const content = await readFile(join(work, 'package', file), 'utf8');
    if (file === 'package.json') {
      const manifest = JSON.parse(content);
      assert(!('dependencies' in manifest) && !('devDependencies' in manifest));
    }
    const local = [root, resolve(root, '../..'), homedir(), work].flatMap((path) => [
      path,
      path.replaceAll('\\', '/'),
      JSON.stringify(path).slice(1, -1),
    ]);
    assert(
      !local.some((path) => path.length > 1 && content.includes(path)),
      '打包文件中有本机路径 ' + file,
    );
    assert(
      !/workspace:|scs_pat_[A-Za-z0-9_-]{43}|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(content),
      '打包文件中有工作区引用或密钥 ' + file,
    );
  }
  console.log('检查通过，共 6 个文件，解包后 ' + info.unpackedSize + ' 字节');
  return tarball;
}

function run(bin, code, ...argv) {
  const result = spawnSync(process.execPath, [bin, ...argv], {
    cwd: project,
    env,
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.equal(result.status, code, argv[0] + ' ' + (result.error ?? result.stderr));
  return result.stdout.trim();
}

async function handshake(bin, version) {
  const child = spawn(process.execPath, [bin, 'mcp'], { cwd: project, env });
  const done = once(child, 'close');
  const modern = version === '2026-07-28';
  const meta = {
    'io.modelcontextprotocol/protocolVersion': version,
    'io.modelcontextprotocol/clientCapabilities': {},
  };
  let output = '';
  let diagnostic = '';
  let deadline;
  const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
  const send = (id, method, params) =>
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    diagnostic += chunk;
  });
  child.stdin.on('error', () => {}); // close status and the full stdout transcript are checked below
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    output += chunk;
    const lines = output.split('\n').length - 1;
    if (lines === 1 && !deadline) {
      if (!modern) send(undefined, 'notifications/initialized', {});
      send(2, 'tools/list', modern ? { _meta: meta } : {});
    }
    if (lines >= 2 && !deadline) {
      deadline = setTimeout(() => child.kill('SIGKILL'), 2000);
      child.stdin.end();
    }
  });
  try {
    if (modern) send(1, 'server/discover', { _meta: meta });
    else
      send(1, 'initialize', {
        protocolVersion: version,
        capabilities: {},
        clientInfo: { name: 'smoke', version: '1.0.0' },
      });
    const [code] = await done;
    assert.equal(code, 0, diagnostic);
    const lines = output.split('\n');
    assert.equal(lines.pop(), '');
    assert.equal(lines.length, 2);
    const results = lines.map((line, i) => {
      const rpc = JSON.parse(line);
      assert.equal(rpc.jsonrpc, '2.0');
      assert.equal(rpc.id, i + 1);
      assert(!('error' in rpc));
      if (modern) {
        assert.equal(rpc.result.resultType, 'complete');
        assert.equal(rpc.result._meta['io.modelcontextprotocol/serverInfo'].name, 'scswiki');
      }
      return rpc.result;
    });
    if (modern) assert.deepEqual(results[0].supportedVersions, [version]);
    else assert.equal(results[0].protocolVersion, version);
    assert.deepEqual(results[0].capabilities, { tools: {} });
    assert.equal(results[1].tools.length, 9);
  } finally {
    clearTimeout(timer);
    clearTimeout(deadline);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
}

try {
  const tarball = args.length ? resolve(args[0]) : await packAndCheck();
  await mkdir(project);
  await writeFile(join(project, 'package.json'), '{"private":true}');
  npm(project, 'install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', tarball);
  const installed = join(project, 'node_modules', 'scswiki');
  const pkg = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
  const bin = join(installed, pkg.bin.scswiki);
  assert.equal(run(bin, 0, '--version'), pkg.version);
  const faq = {
    type: 'faq_guide',
    kind: 'faq',
    sourceType: 'experience',
    target: '/faq/community',
    question: '如何准备复习笔记？',
    answer: '我先列出课程目录，再按章节补充例题。',
  };
  for (const [value, code] of [
    [faq, 0],
    [{ ...faq, answer: '' }, 4],
  ]) {
    await writeFile(join(project, 'faq.json'), JSON.stringify(value));
    run(bin, code, 'validate', 'faq_guide', '--file', 'faq.json');
  }
  run(bin, 3, 'whoami');
  for (const version of ['2025-11-25', '2026-07-28']) await handshake(bin, version);
  console.log('离线安装、命令行和两种 MCP 握手通过，Node ' + process.version);
} finally {
  await rm(work, { recursive: true, force: true, maxRetries: 3 });
}
