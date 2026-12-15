import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const source = readFileSync(new URL('./PrivacyControls.tsx', import.meta.url), 'utf8');
const ts = require('typescript');
const react = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }
}).outputText;
const module = { exports: {} };
vm.runInNewContext(
  compiled,
  {
    module,
    exports: module.exports,
    require: (name) =>
      name.endsWith('.module.css')
        ? new Proxy({}, { get: (_, key) => key })
        : name === './clientApi'
          ? {
              stackarrFetch: () => {
                throw new Error('Unexpected network call');
              }
            }
          : require(name)
  },
  { filename: fileURLToPath(new URL('./PrivacyControls.tsx', import.meta.url)) }
);
const { PrivacyControls, privacyConfig } = module.exports;
const props = {
  onProviderChange() {},
  wireguard: '',
  onWireguardChange() {},
  accountId: '',
  onAccountIdChange() {},
  token: '',
  onTokenChange() {}
};
const render = (provider, extra = {}) =>
  renderToStaticMarkup(react.createElement(PrivacyControls, { ...props, provider, ...extra }));

test('off is selected by default and warns without claiming protection', () => {
  const html = render('off');
  assert.match(html, /checked="" value="off"/);
  assert.match(html, /home IP address/);
  assert.match(html, /Plex and other apps stay on their usual network/);
  assert.doesNotMatch(html, /Custom WireGuard configuration/);
});

test('WARP explains exact permissions, shared credentials, and no DNS requirement', () => {
  const html = render('warp');
  for (const text of [
    'Zero Trust',
    'Apps and Policies',
    'Service Tokens',
    'Zero Trust — Read',
    'DNS and Tunnel permissions are not needed'
  ])
    assert.ok(html.includes(text), text);
  assert.match(html, /type="password"/);
  assert.match(html, /checked="" value="warp"/);
  assert.doesNotMatch(render('warp', { credentialsInConnector: true }), /type="password"/);
});

test('Gluetun offers an empty custom config input, without replaying a saved secret', () => {
  const html = render('gluetun');
  assert.match(html, /Custom WireGuard configuration/);
  assert.match(html, /Blank leaves the saved configuration unchanged/);
  assert.doesNotMatch(html, /private-key-value/);
});

test('setup payload includes selected provider and only newly entered secrets', () => {
  assert.deepEqual({ ...privacyConfig('off', '', '', '') }, { PRIVACY_PROVIDER: 'off' });
  assert.deepEqual(
    { ...privacyConfig('gluetun', 'private-key-value', '', '') },
    { PRIVACY_PROVIDER: 'gluetun', GLUETUN_WIREGUARD_CONFIG: 'private-key-value' }
  );
  assert.deepEqual(
    { ...privacyConfig('warp', '', 'account', 'token') },
    { PRIVACY_PROVIDER: 'warp', CLOUDFLARE_ACCOUNT_ID: 'account', CLOUDFLARE_API_TOKEN: 'token' }
  );
});
