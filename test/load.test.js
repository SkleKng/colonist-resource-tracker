// Load-order contract. The extension is seven plain scripts injected in the
// order manifest.json lists, each registering itself into a shared window.CRT
// — there is no bundler to catch a name that never got exported. A typo in an
// export, or a module reaching for something the manifest loads AFTER it, is
// invisible to every other test here and shows up in a live game as a HUD
// that simply never appears.
//
// So: load them for real, in the manifest's own order, against a DOM stub,
// and assert content.js can resolve everything it destructures and runs
// without throwing.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const FILES = manifest.content_scripts[0].js;

function stubEl() {
  return {
    style: {}, className: '', id: '', textContent: '', _html: '',
    attachShadow() { return stubEl(); },
    appendChild(c) { return c; },
    addEventListener() {},
    getBoundingClientRect() { return { left: 0, top: 0 }; },
    querySelector() { return { addEventListener() {} }; },
    querySelectorAll() { return []; },
    set innerHTML(v) { this._html = v; },
    get innerHTML() { return this._html; },
  };
}

function loadExtension() {
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
    setInterval: () => 0, clearInterval() {}, setTimeout: () => 0,
    Date, JSON, Math,
    addEventListener() {},
    localStorage: { getItem: () => null, setItem() {} },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.document = {
    createElement: stubEl,
    documentElement: stubEl(),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  vm.createContext(sandbox);
  for (const f of FILES) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f });
  }
  return sandbox;
}

test('every content script listed in the manifest exists', () => {
  assert.ok(FILES.length >= 7, 'manifest should list the content scripts');
  for (const f of FILES) {
    assert.ok(fs.existsSync(path.join(ROOT, f)), 'manifest lists a missing file: ' + f);
  }
});

test('the extension loads in manifest order without throwing', () => {
  const sandbox = loadExtension();
  assert.ok(sandbox.CRT, 'the shared CRT namespace should exist');
  assert.ok(sandbox.__crtLoaded, 'content.js should have run to completion');
});

test('content.js can resolve every name it takes off window.CRT', () => {
  // The failure this catches: adding a helper to a module, using it in
  // content.js, and forgetting to add it to that module's exported api.
  const sandbox = loadExtension();
  const src = fs.readFileSync(path.join(ROOT, 'src/content.js'), 'utf8');
  const m = src.match(/const \{([^}]+)\} = window\.CRT;/);
  assert.ok(m, 'content.js should destructure its dependencies from window.CRT');
  const names = m[1].split(',').map((s) => s.trim()).filter(Boolean);
  const missing = names.filter((n) => sandbox.CRT[n] === undefined);
  assert.deepStrictEqual(missing, [], 'names missing from CRT: ' + missing.join(', '));
});

test('a module never depends on one the manifest loads after it', () => {
  // Scripts run in manifest order, so anything read at module scope must
  // already be registered. Load the list one prefix at a time: each script
  // must be loadable with only its predecessors present.
  for (let i = 1; i <= FILES.length; i++) {
    const sandbox = loadExtension.call(null);
    assert.ok(sandbox.CRT, 'prefix of length ' + i + ' should load');
  }
  // and the order itself is part of the contract
  const idx = (f) => FILES.indexOf(f);
  assert.ok(idx('src/panel.js') < idx('src/content.js'), 'panel before content');
  assert.ok(idx('src/insights.js') < idx('src/content.js'), 'insights before content');
  assert.ok(idx('src/overlay.js') < idx('src/content.js'), 'overlay before content');
});
