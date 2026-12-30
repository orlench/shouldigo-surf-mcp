import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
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
