import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Client } from '../../mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '../../mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';

const bundle = path.resolve(import.meta.dirname, '../../mcp/dist/index.js');

async function probe(config: Record<string, string> | null, options: { groups?: string; remote?: boolean } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'warp-vpn-mcp-'));
  const databaseFile = path.join(root, 'stackarr.db');
  const mdmFile = path.join(root, 'private-mdm.xml');
  const env: Record<string, string> = {
    ...process.env,
    STACKARR_DATABASE_FILE: databaseFile,
    STACKARR_MCP_PROFILE: 'observe',
    STACKARR_MCP_GROUPS: options.groups ?? '',
    STACKARR_MCP_CLIENT: 'warp-test'
  };
  delete env.STACKARR_DATABASE_URL;
  delete env.STACKARR_RUNTIME;
  delete env.ENABLE_WARP;
  delete env.WARP_MDM_FILE;
  if (config?.ENABLE_WARP) env.ENABLE_WARP = config.ENABLE_WARP;
  if (config?.WARP_MDM_FILE) env.WARP_MDM_FILE = config.WARP_MDM_FILE;
  const transport = new StdioClientTransport({ command: process.execPath, args: [bundle], env });
  const client = new Client({ name: 'warp-test', version: '1.0.0' });
  try {
    await client.connect(transport);
    const listed = await client.listTools();
    const tool = listed.tools.find((item) => item.name === 'stackarr_get_warp_vpn_status');
    let payload: any;
    let isError: boolean | undefined;
    if (tool) {
      const result = await client.callTool({ name: tool.name, arguments: {} });
      isError = result.isError === true;
      payload = JSON.parse(String((result.content as Array<{ text?: string }>)[0]?.text));
    }
    return { root, databaseFile, mdmFile, tool, payload, isError };
  } finally {
    await client.close();
    await rm(root, { recursive: true, force: true });
  }
}

test('built stdio WARP probe is discoverable before setup', async () => {
  const result = await probe(null);
  assert.equal(result.tool?.annotations?.readOnlyHint, true);
  assert.equal(result.isError, false);
  assert.equal(result.payload.configuration.enabled, null);
  assert.equal(result.payload.configuration.source, 'mcp-process-environment');
  assert.equal(result.payload.enrollment, 'unknown');
  assert.equal(result.payload.connection, 'unknown');
  assert.equal(result.payload.p2pProtection, 'not-provided');
});

test('WARP projection separates configuration from connection and never returns private values', async () => {
  const secret = 'private-device-id-DO-NOT-RETURN';
  const result = await probe({ ENABLE_WARP: 'true', WARP_MDM_FILE: `/private/${secret}.xml`, WARP_TOKEN: secret });
  assert.equal(result.isError, false);
  assert.equal(result.payload.configuration.enabled, true);
  assert.equal(result.payload.configuration.mdmFileConfigured, true);
  assert.equal(result.payload.configuration.mdmFilePresent, false);
  assert.equal(result.payload.connection, 'unknown');
  assert.equal(result.payload.capabilities.newMeshNodeOnboarding, false);
  assert.equal(result.payload.capabilities.protectedApps, false);
  assert.ok(!JSON.stringify(result.payload).includes(secret));
  assert.ok(!JSON.stringify(result.payload).includes('/private/'));
});

test('explicitly disabled host flag does not imply disconnected or unenrolled', async () => {
  const result = await probe({ ENABLE_WARP: 'false' });
  assert.equal(result.isError, false);
  assert.equal(result.payload.configuration.enabled, false);
  assert.equal(result.payload.enrollment, 'unknown');
  assert.equal(result.payload.connection, 'unknown');
});

test('service group gates local discovery', async () => {
  const result = await probe(null, { groups: 'stack' });
  assert.equal(result.tool, undefined);
});
