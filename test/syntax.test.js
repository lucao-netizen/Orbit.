const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');

function jsFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return jsFiles(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });
}

test('Alle JS-Dateien sind syntaktisch gültig', () => {
  const files = [
    path.join(ROOT, 'index.js'),
    ...jsFiles(path.join(ROOT, 'api')),
    ...jsFiles(path.join(ROOT, 'modules')),
    ...jsFiles(path.join(ROOT, 'utils')),
    ...jsFiles(path.join(ROOT, 'scripts')),
    ...jsFiles(path.join(ROOT, 'test')),
  ];
  assert.ok(files.length >= 15);
  for (const file of files) {
    assert.doesNotThrow(
      () => new vm.Script(fs.readFileSync(file, 'utf8'), { filename: file }),
      file,
    );
  }
});

test('Inline-Skript in index.html ist syntaktisch gültig', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 1);
  for (const script of scripts) {
    assert.doesNotThrow(() => new vm.Script(script));
  }
});
