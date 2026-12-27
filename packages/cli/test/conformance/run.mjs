// G6 runs directly after pnpm install. Keep the official clients and their dependency trees
// outside the workspace, and exercise only the copy installed from the tarball.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'scswiki-conformance-'));
const installed = createRequire(join(dir, 'package.json'));
const modernVersion = '2026-07-28';

function npm(cwd, ...args) {
  return execFileSync('npm', args, { cwd, encoding: 'utf8', shell: process.platform === 'win32' });
}

async function within(promise, ms = 5000) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('等待响应超时。')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function check(modern) {
  const { Client } = installed(
    modern ? '@modelcontextprotocol/client' : '@modelcontextprotocol/sdk/client/index.js',
  );
  const { StdioClientTransport } = installed(
    modern ? '@modelcontextprotocol/client/stdio' : '@modelcontextprotocol/sdk/client/stdio.js',
  );
  const client = new Client(
    { name: 'scswiki-conformance', version: '1.0.0' },
    // SDK 2 defaults to the legacy handshake. Pinning prevents legacy fallback.
    modern ? { versionNegotiation: { mode: { pin: modernVersion } } } : {},
  );
  const errors = [];
  client.onerror = (error) => errors.push(error);
  const started = Promise.withResolvers();
  const cancelled = Promise.withResolvers();
  const page = {
    kind: 'page',
    title: '新生常见问题',
    path: '/start/faq',
    url: 'https://scswiki.com/start/faq',
    code: '#S-FAQ',
    editable: true,
    summary: '新生报到',
  };
  const searchResult = { items: [page], total: 1, degraded: false };
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    assert.equal(req.method, 'GET');
    assert.equal(url.pathname, '/api/v1/catalog/search');
    assert.equal(req.headers.authorization, undefined);
    assert.match(req.headers['x-scswiki-client'], /^mcp\//);
    if (url.searchParams.get('q') === '等待取消') {
      // The SDK's rejected promise alone would only prove local cancellation.
      res.once('close', () => cancelled.resolve(!res.writableEnded));
      started.resolve();
      return;
    }
    assert.equal(url.searchParams.get('q'), '新生');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(searchResult));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(dir, 'node_modules/scswiki/dist/scswiki.mjs'), 'mcp'],
    cwd: dir,
    env: {
      SCSWIKI_CONFIG_DIR: join(dir, 'empty-config'),
      SCSWIKI_API_URL: 'http://127.0.0.1:' + server.address().port,
    },
    stderr: 'inherit',
  });
  try {
    await within(client.connect(transport));
    assert.equal(client.getServerVersion().name, 'scswiki');
    assert.deepEqual(client.getServerCapabilities(), { tools: {} });
    assert.match(client.getInstructions(), /scswiki_get_page_source/);
    if (modern) {
      assert.equal(client.getProtocolEra(), 'modern');
      assert.equal(client.getNegotiatedProtocolVersion(), modernVersion);
      assert.deepEqual(client.getDiscoverResult().supportedVersions, [modernVersion]);
    }
    const list = await client.listTools();
    assert.deepEqual(
      list.tools.map((tool) => tool.name),
      [
        'scswiki_whoami',
        'scswiki_search',
        'scswiki_list_courses',
        'scswiki_get_page_source',
        'scswiki_validate_submission',
        'scswiki_upload_attachment',
        'scswiki_submit_contribution',
        'scswiki_list_my_submissions',
        'scswiki_revise_submission',
      ],
    );
    const search = { name: 'scswiki_search', arguments: { query: '新生' } };
    const answer = await client.callTool(search);
    assert.deepEqual(answer.structuredContent, searchResult);
    assert.deepEqual(JSON.parse(answer.content[0].text), searchResult);
    const failure = await client.callTool({ name: 'scswiki_whoami', arguments: {} });
    assert.equal(failure.isError, true);
    assert.equal(failure.structuredContent.error.code, 'token_invalid');
    await assert.rejects(client.callTool({ name: 'scswiki_unknown', arguments: {} }), {
      code: -32602,
    });

    const controller = new AbortController();
    const slow = { ...search, arguments: { query: '等待取消' } };
    const options = { signal: controller.signal };
    const request = modern
      ? client.callTool(slow, options)
      : client.callTool(slow, undefined, options);
    await within(started.promise);
    controller.abort();
    await assert.rejects(request);
    assert.equal(await within(cancelled.promise), true);
    assert.deepEqual((await client.callTool(search)).structuredContent, searchResult);
    assert.deepEqual(errors, []);
  } finally {
    try {
      const pid = transport.pid;
      await within(client.close(), 2000);
      if (pid) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }
  console.log((modern ? 'SDK 2.6.0 / ' + modernVersion : 'SDK 1.32.3 / 2025-11-25') + ' 通过。');
}

try {
  execFileSync(process.execPath, [join(root, 'build.mjs')], { cwd: root, stdio: 'inherit' });
  writeFileSync(join(dir, 'package.json'), '{"private":true}\n');
  const [{ filename }] = JSON.parse(npm(dir, 'pack', '--ignore-scripts', '--json', root));
  npm(
    dir,
    'install',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--prefer-offline',
    './' + filename,
    '@modelcontextprotocol/sdk@1.32.3',
    '@modelcontextprotocol/client@2.6.0',
  );
  await check(false);
  await check(true);
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
