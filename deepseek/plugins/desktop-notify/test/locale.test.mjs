import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DICTS, format } from '../src/client/i18n.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

test('client zh/en dictionaries expose identical key sets', () => {
  assert.deepEqual(Object.keys(DICTS.en).sort(), Object.keys(DICTS.zh).sort());
  for (const lang of ['en', 'zh']) {
    for (const [key, value] of Object.entries(DICTS[lang])) {
      assert.equal(typeof value, 'string', `${lang}.${key} must be a string`);
      assert.notEqual(value.trim(), '', `${lang}.${key} must not be empty`);
    }
  }
});

test('each plugin locale points to its own packaged detail document and matches top-level title', () => {
  for (const [lang, expectedFile] of [['en', 'README.md'], ['zh', 'README.zh.md']]) {
    const locale = JSON.parse(readFileSync(join(root, `locale/${lang}.json`), 'utf8'));
    assert.equal(locale.meta.detail, expectedFile);
    assert.ok(pkg.files.includes(expectedFile));
    assert.ok(existsSync(join(root, expectedFile)));
    const firstHeading = readFileSync(join(root, expectedFile), 'utf8').match(/^# (.+)$/m)?.[1]?.trim();
    assert.equal(firstHeading, locale.meta.title);
  }
});

test('format interpolates named placeholders and leaves unknown ones intact', () => {
  assert.equal(format('{session} · Done ({unknown})', { session: 'Demo' }), 'Demo · Done ({unknown})');
});
