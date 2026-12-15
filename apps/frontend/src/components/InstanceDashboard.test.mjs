import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = readFileSync(new URL('./InstanceDashboard.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }
}).outputText;
const calls = [];
let responseBody;
let status = 200;
const module = { exports: {} };
vm.runInNewContext(compiled, {
  module,
  exports: module.exports,
  require: (name) =>
    name === './clientApi'
      ? {
          stackarrFetch: async (url, init) => {
            calls.push({ url, init });
            return { ok: status < 400, json: async () => responseBody };
          }
        }
      : name.endsWith('.module.css')
        ? new Proxy({}, { get: (_, key) => key })
        : name === './icons'
          ? { icons: {} }
          : require(name)
});
const { loadDraftPage, loadDefinitions, createDraft, renameDraft, removeDraft } = module.exports;
const id = '123e4567-e89b-42d3-a456-426614174000';
const draft = {
  schemaVersion: 1,
  id,
  definitionId: 'sonarr',
  displayName: 'TV',
  ownership: 'managed',
  state: 'draft',
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01'
};
const audit = { id: 'audit-id', status: 'recorded' };

test('catalog and cursor pages use the versioned new DTOs and canonical IDs', async () => {
  responseBody = { schemaVersion: 1, items: [{ id: 'sonarr', displayName: 'Sonarr' }] };
  assert.equal((await loadDefinitions())[0].id, 'sonarr');
  assert.equal(calls.at(-1).url, '/api/v1/app-definitions');
  responseBody = { schemaVersion: 1, items: [draft], nextCursor: id };
  assert.equal((await loadDraftPage()).nextCursor, id);
  assert.equal((await loadDraftPage(id)).items[0].id, id);
  assert.equal(calls.at(-1).url, `/api/v1/instances?limit=100&cursor=${id}`);
});

test('mutations send only supported metadata and explicit header-only removal', async () => {
  responseBody = { ...draft, audit };
  await createDraft({ definitionId: 'sonarr', displayName: 'TV', ownership: 'managed' });
  assert.equal(calls.at(-1).url, '/api/v1/instances');
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    definitionId: 'sonarr',
    displayName: 'TV',
    ownership: 'managed'
  });
  await renameDraft(id, 'TV');
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), { displayName: 'TV' });
  responseBody = { id, audit };
  await removeDraft(id);
  assert.equal(calls.at(-1).init.method, 'DELETE');
  assert.equal(calls.at(-1).init.headers['x-stackarr-confirm'], 'true');
  assert.equal(calls.at(-1).init.body, undefined);
});

test('typed errors and unexpected DTOs fail closed without private configuration', async () => {
  status = 409;
  responseBody = { error: { code: 'conflict', message: 'Disconnect instance connections before removal.' } };
  await assert.rejects(removeDraft(id), /Disconnect instance connections/);
  status = 200;
  responseBody = { schemaVersion: 1, items: [{ ...draft, configuration: { apiKey: 'private' } }], nextCursor: null };
  // The public fields remain usable; the UI never renders or sends private extras.
  assert.equal((await loadDraftPage()).items[0].id, id);
  responseBody = { instances: [draft] };
  await assert.rejects(loadDraftPage(), /Unexpected draft instance list/);
  responseBody = { ...draft, audit: { id: 'audit-id', status: 'degraded' } };
  assert.equal(
    (await createDraft({ definitionId: 'sonarr', displayName: 'TV', ownership: 'managed' })).audit.status,
    'degraded'
  );
});
