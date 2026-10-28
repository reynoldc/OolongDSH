import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const manifest = JSON.parse(read('package.json'));
assert.equal(manifest.name, '@local/dsh-beautiful-talk');
assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
assert.equal(manifest.devDependencies.dompurify, '3.4.17');
assert.equal(manifest.dependencies, undefined);
assert.deepEqual(manifest.dsh.client.external, ['react']);
assert.equal(read('src/index.js'), read('lib/index.js'));
assert.ok(fs.statSync(path.join(root, 'icon.svg')).size < 256 * 1024);
for (const locale of ['en', 'zh']) {
  const { meta } = JSON.parse(read(`locale/${locale}.json`));
  assert.ok(meta.title && meta.description);
}
let registration;
// Supply the browser's baseline base64 decoder, not Node's Buffer global.
const sandbox = { atob: globalThis.atob, window: { __ModuleLoader__: { load(data) { assert.equal(registration, undefined); registration = data; } } } };
vm.runInNewContext(read('lib/client.js'), sandbox, { timeout: 5000 });
assert.equal(registration.id, manifest.name);
assert.equal(typeof registration.factory, 'function');
const requests = [];
const client = registration.factory((name) => {
  requests.push(name);
  assert.equal(name, 'react', 'Only host React may remain as a runtime external.');
  return { createElement() {}, Fragment: Symbol('Fragment') };
});
assert.equal(typeof client.apply, 'function');
assert.deepEqual(Array.from(client.inject), ['slots', 'locale', 'theme']);
assert.ok(requests.length > 0);
assert.ok(!Object.hasOwn(sandbox.window, 'DOMPurify'), 'Factory must not export global DOMPurify.');
console.log('PASS: manifest, locales, Host sync, icon size, lazy loader, React-only external, Client factory exports.');
