import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('stdio forwards discovery and each data call once, returning structured results and errors', async () => {
  const messages = [];
  const testKey = randomBytes(16).toString('hex');
  const endpoint = createServer(async (req, res) => {
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const message = JSON.parse(Buffer.concat(chunks));
    messages.push({ method: message.method, channel: req.headers['x-shouldigo-transport'], identified: req.headers['x-shouldigo-partner-key'] === testKey });
    const respond = result => res.writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
    if (message.method === 'initialize') return respond({ protocolVersion: message.params.protocolVersion,
      capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } });
    if (message.method === 'tools/list') return respond({ tools: ['check_conditions', 'get_beach_camera'].map(name => ({ name, inputSchema: { type: 'object' } })) });
    if (message.method === 'tools/call' && message.params.name === 'get_beach_camera')
      return respond({ content: [], structuredContent: { state: 'dark', viewerUrl: null } });
    if (message.method === 'tools/call' && message.params.arguments.spotId === 'missing')
      return respond({ content: [{ type: 'text', text: 'Unknown spot' }], isError: true });
    if (message.method === 'tools/call') return respond({ content: [], structuredContent: {
      score: 20, verdict: 'Not now. Better surf tomorrow 7am–9am local time.',
      gear: { board: null }, outlook: { hours: [{ heightM: 6, measure: 'surf', breakdown: { waveHeight: 0 } }] },
    } });
    res.writeHead(202).end();
  });
  endpoint.listen(0, '127.0.0.1');
  await once(endpoint, 'listening');
  const client = new Client({ name: 'test', version: '1' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('index.js', import.meta.url))],
      env: { SHOULDIGO_PARTNER_KEY: testKey, SHOULDIGO_MCP_URL: 'http://127.0.0.1:' + endpoint.address().port + '/mcp' } }));
    assert.equal((await client.listTools()).tools[0].name, 'check_conditions');
    const call = spotId => client.callTool({ name: 'check_conditions', arguments: { spotId } });
    const result = (await call('uluwatu')).structuredContent;
    assert.equal(result.score, 20);
    assert.match(result.verdict, /tomorrow/);
    assert.equal(result.gear.board, null);
    assert.deepEqual(result.outlook.hours[0], { heightM: 6, measure: 'surf', breakdown: { waveHeight: 0 } });
    assert.equal((await call('missing')).isError, true);
    const photo = await client.callTool({ name: 'get_beach_camera', arguments: { spotId: 'test' } });
    assert.deepEqual(photo.structuredContent, { state: 'dark', viewerUrl: null });
    assert.equal(messages.filter(m => m.method === 'tools/call').length, 3);
    assert.ok(messages.every(m => m.channel === 'stdio' && m.identified));
  } finally {
    await client.close();
    await new Promise(resolve => endpoint.close(resolve));
  }
});

test('the current stdio envelope reaches the hosted protocol without a legacy handshake', async () => {
  const { Client: CurrentClient } = await import('@modelcontextprotocol/client');
  const { StdioClientTransport: CurrentTransport } = await import('@modelcontextprotocol/client/stdio');
  const { Server, createMcpHandler } = await import('@modelcontextprotocol/server');
  const { toNodeHandler } = await import('@modelcontextprotocol/node');
  const calls = [];
  const handler = createMcpHandler(() => {
    const server = new Server({ name: 'test', version: '2' }, { capabilities: { tools: {} } });
    server.setRequestHandler('tools/list', () => ({
      tools: [{ name: 'list_spots', inputSchema: { type: 'object' } }],
    }));
    server.setRequestHandler('tools/call', () => ({ content: [{type:'text', text:'ok'}] }));
    return server;
  }, { legacy: 'reject' });
  const handle = toNodeHandler(handler);
  const endpoint = createServer((req, res) => {
    calls.push([req.headers['mcp-protocol-version'], req.headers['mcp-method'], req.headers['mcp-name']]);
    return handle(req, res);
  });
  endpoint.listen(0, '127.0.0.1');
  await once(endpoint,'listening');
  const version = '2026-07-28';
  const client = new CurrentClient({ name: 'test', version: '2' }, { versionNegotiation: { mode: { pin: version } } });
  try {
    await client.connect(new CurrentTransport({
      command: process.execPath, args:[fileURLToPath(new URL('index.js', import.meta.url))],
      env: { SHOULDIGO_MCP_URL:'http://127.0.0.1:' + endpoint.address().port + '/mcp' },
    }));
    assert.equal((await client.listTools()).tools[0].name, 'list_spots');
    assert.equal((await client.callTool({ name: 'list_spots', arguments: {} })).content[0].text, 'ok');
    assert.deepEqual(calls, [
      [version,'server/discover',undefined], [version,'tools/list',undefined], [version,'tools/call','list_spots'],
    ]);
  } finally {
    await client.close();
    await handler.close();
    await new Promise(resolve => endpoint.close(resolve));
  }
});

test('the copyable widget drops expired scores and ended windows without a new request', async () => {
  const readme = await readFile(new URL('./README.md', import.meta.url), 'utf8');
  const snippet = readme.split('For a minimal website widget')[1].split('```js\n')[1].split('```')[0];
  const at = Date.parse('2026-07-01T02:00:00Z');
  const base = {
    spot: { url: 'https://shouldigo.surf/spot/pipeline', name: 'Pipeline' },
    status: 'available', verdict: 'GO NOW', timeZone: 'Pacific/Honolulu',
    generatedAt: new Date(at).toISOString(), validUntil: new Date(at + 40000).toISOString(),
    bestWindow: { startsAt: new Date(at - 60000).toISOString(), endsAt: new Date(at + 10000).toISOString() },
  };
  async function widget(replace) {
    const link = {}, timers = [];
    let now = at, requests = 0;
    await runInNewContext('(async () => {\n' + snippet + '\n})()', {
      document: { querySelector: () => link },
      Date: class extends Date { static now() { return now; } },
      fetch: async () => { requests++; return { ok: true, json: async () => ({ ...base, ...replace }) }; },
      setTimeout: (fn, ms) => timers.push({ fn, ms }),
    });
    return { link, timers, next() {
      const { fn, ms } = timers.shift();
      assert.ok(ms > 0 && ms <= 40000);
      now += ms;
      fn();
      assert.equal(requests, 1);
    } };
  }

  const current = await widget({});
  assert.match(current.link.textContent, /GO NOW.*Best window/);
  current.next();
  assert.match(current.link.textContent, /GO NOW/);
  assert.doesNotMatch(current.link.textContent, /Best window/);
  current.next();
  assert.doesNotMatch(current.link.textContent, /GO NOW/);
  assert.equal(current.link.href, base.spot.url);
  assert.equal(current.timers.length, 0);
  for (const alternate of [{ status: 'unavailable' }, { status: 'stale' },
    { validUntil: 'invalid' }, { validUntil: base.generatedAt }]) {
    const stale = await widget(alternate);
    assert.doesNotMatch(stale.link.textContent, /GO NOW|Best window/);
    assert.equal(stale.timers.length, 0);
  }
});
