#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

// Bridge the client's original requests so the hosted and local interfaces share
// schemas, capability negotiation, tool results, request IDs and usage accounting.
const endpoint = new URL(process.env.SHOULDIGO_MCP_URL || 'https://api.shouldigo.surf/mcp');
const partnerKey = process.env.SHOULDIGO_PARTNER_KEY;
if (partnerKey && endpoint.href !== 'https://api.shouldigo.surf/mcp' && !['127.0.0.1', '[::1]', 'localhost'].includes(endpoint.hostname)) {
  throw new Error('Use the hosted Should I Go? MCP endpoint when a partner key is configured.');
}
const local = new StdioServerTransport();
const remote = new StreamableHTTPClientTransport(endpoint, {
  requestInit: { headers: {
    'X-Shouldigo-Transport': 'stdio',
    ...(partnerKey ? { 'X-Shouldigo-Partner-Key': partnerKey } : {}),
    ...(process.env.SHOULDIGO_MCP_VERIFY === '1' ? { 'X-Shouldigo-Check': 'verification' } : {}),
  } },
  fetch: (url, init) => fetch(url, { ...init, ...(partnerKey ? { redirect: 'error' } : {}), signal: AbortSignal.any([init.signal, AbortSignal.timeout(60_000)].filter(Boolean)) }),
});
remote.onmessage = async message => {
  if (message.result?.protocolVersion) remote.setProtocolVersion(message.result.protocolVersion);
  await local.send(message);
};
local.onmessage = async message => {
  try {
    await remote.send(message);
  } catch (error) {
    if (message.id !== undefined && message.method) {
      await local.send({ jsonrpc: '2.0', id: message.id, error: { code: -32603,
        message: error.code === 429 ? 'Surf request limit reached. Retry later.' : 'Unable to reach the hosted surf service.' } });
    }
  }
};
local.onerror = error => console.error('Invalid MCP input:', error.message);
process.stdin.once('end', () => remote.close());
await remote.start();
await local.start();
