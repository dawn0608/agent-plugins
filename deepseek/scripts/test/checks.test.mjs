import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const repository = resolve(import.meta.dirname, '../..');
const run = (script, directory) => spawnSync(process.execPath, [join(repository, 'scripts', script), directory], { encoding: 'utf8' });

async function fixture(fn) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-checks-'));
  try {
    const plugin = join(root, 'plugins/example');
    await cp(join(repository, 'templates/plugin'), plugin, { recursive: true });
    await mkdir(join(plugin, 'lib'), { recursive: true });
    await writeFile(join(plugin, 'lib/index.js'), 'export const name = "example"; export function apply() {}\n');
    await writeFile(
      join(plugin, 'lib/client.js'),
      'window.__ModuleLoader__.load({ id: "@dawn0608/dsh-example", factory: () => ({}), meta: () => ({ stylesheets: { "client/style.css": { text: () => "" } } }) });\n',
    );
    await fn(root, plugin);
  } finally { await rm(root, { recursive: true, force: true }); }
}

test('valid plugin and bilingual details pass the layout check', () => fixture(async root => {
  const result = run('check-plugin.mjs', root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /passed \(1\)/);
}));

test('rejects a patch whose insert id differs from its package directory', () => fixture(async (root, plugin) => {
  await writeFile(join(plugin, 'cordis.patch.yml'), '- insert:\n    - id: wrong\n      name: "@dawn0608/dsh-example"\n');
  const result = run('check-plugin.mjs', root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /insert id/);
}));

test('rejects Chinese details pointing at English or an unpackaged document', () => fixture(async (root, plugin) => {
  const file = join(plugin, 'locale/zh.json');
  const locale = JSON.parse(await readFile(file, 'utf8'));
  locale.meta.detail = 'README.md';
  await writeFile(file, JSON.stringify(locale));
  const result = run('check-plugin.mjs', root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /meta.detail/);
}));

test('rejects a README whose bilingual section structure has drifted or contains relative links', () => fixture(async (root, plugin) => {
  const file = join(plugin, 'README.zh.md');
  await writeFile(file, (await readFile(file, 'utf8')).replace('## 使用与配置', '## 其他说明') + '\n[MIT](LICENSE)\n');
  const result = run('check-plugin.mjs', root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /five bilingual README sections/);
  assert.match(result.stderr, /relative Markdown links/);
}));

test('rejects runtime imports of internal Client components and manual style injection', () => fixture(async (root, plugin) => {
  await writeFile(join(plugin, 'lib/client.js'), 'window.__ModuleLoader__.load({ id: "@dawn0608/dsh-example", factory: (require) => require("@deepseek-ai/dsh-client-ui-primitives") });');
  await writeFile(join(plugin, 'src/client/index.js'), 'export function apply() { document.createElement("style"); }\n');
  const result = run('check-plugin.mjs', root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /runtime import/);
  assert.match(result.stderr, /meta\(\)\.stylesheets/);
  assert.match(result.stderr, /do not inject <style> manually/);
}));

test('rejects immediately: true, non-sentence-case titles, non-36x36 icons, and non-Loader Host exports', () => fixture(async (root, plugin) => {
  const pkgFile = join(plugin, 'package.json');
  const pkg = JSON.parse(await readFile(pkgFile, 'utf8'));
  pkg.dsh.client.immediately = true;
  delete pkg.dsh.manifestVersion;
  await writeFile(pkgFile, JSON.stringify(pkg));

  const enFile = join(plugin, 'locale/en.json');
  const en = JSON.parse(await readFile(enFile, 'utf8'));
  en.meta.title = 'Example Plugin';
  en.meta.description = 'Missing trailing period';
  await writeFile(enFile, JSON.stringify(en));

  await writeFile(join(plugin, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" fill="#4D6BFE"/></svg>');
  await writeFile(join(plugin, 'lib/index.js'), 'export const name = "example"; export function helper() {} export function apply() {}\n');

  const result = run('check-plugin.mjs', root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /immediately/);
  assert.match(result.stderr, /manifestVersion/);
  assert.match(result.stderr, /sentence case/);
  assert.match(result.stderr, /sentence punctuation/);
  assert.match(result.stderr, /width="36" height="36" viewBox="0 0 36 36"/);
  assert.match(result.stderr, /full-bleed background tile/);
  assert.match(result.stderr, /non-Loader value "helper"/);
}));

test('rejects missing patch exports and client dictionary mismatches', () => fixture(async (root, plugin) => {
  const file = join(plugin, 'package.json');
  const pkg = JSON.parse(await readFile(file, 'utf8'));
  delete pkg.exports['./cordis.patch.yml'];
  await writeFile(file, JSON.stringify(pkg));
  await writeFile(join(plugin, 'src/client/i18n.js'), 'export const DICTS = { en: { title: "Title" }, zh: {} };');
  const result = run('check-plugin.mjs', root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /cordis.patch.yml/);
  assert.match(result.stderr, /dictionary/);
}));

test('detects duplicate insert ids even when aliases contain the same package name', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-profile-check-'));
  try {
    await writeFile(join(root, 'package.json'), '{"private":true}');
    for (const alias of ['original', 'alias']) {
      const dir = join(root, 'node_modules', alias);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'package.json'), JSON.stringify({ name: '@dawn0608/dsh-example' }));
      await writeFile(join(dir, 'cordis.patch.yml'), '- insert:\n    - id: example\n      name: "@dawn0608/dsh-example"\n');
    }
    const result = run('check-profile.mjs', root);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /duplicate plugin insert ids/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('detects duplicate insert ids when name precedes id and tolerates !!js YAML tags', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-profile-yaml-'));
  try {
    await writeFile(join(root, 'package.json'), '{"private":true}');
    const dirA = join(root, 'node_modules', 'pkg-a');
    const dirB = join(root, 'node_modules', 'pkg-b');
    await mkdir(dirA, { recursive: true });
    await mkdir(dirB, { recursive: true });
    await writeFile(join(dirA, 'package.json'), JSON.stringify({ name: '@dawn0608/dsh-a' }));
    await writeFile(join(dirA, 'cordis.patch.yml'), [
      '- insert:',
      '    - name: "@dawn0608/dsh-a"',
      '      id: shared-id',
      '      config:',
      '        pattern: !!js/regexp /abc/i',
    ].join('\n'));
    await writeFile(join(dirB, 'package.json'), JSON.stringify({ name: '@dawn0608/dsh-b' }));
    await writeFile(join(dirB, 'cordis.patch.yml'), '- insert:\n    - id: shared-id\n      name: "@dawn0608/dsh-b"\n');
    const result = run('check-profile.mjs', root);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /duplicate plugin insert ids/);
    assert.match(result.stderr, /shared-id/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('rejects source or secret files in the publication allowlist', () => fixture(async (root, plugin) => {
  const file = join(plugin, 'package.json');
  const pkg = JSON.parse(await readFile(file, 'utf8'));
  pkg.files.push('src', '.env');
  await writeFile(file, JSON.stringify(pkg));
  const result = run('check-plugin.mjs', root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unexpected publication path/);
}));

test('rejects orphaned script imports', () => fixture(async root => {
  await mkdir(join(root, 'scripts'));
  const script = join(root, 'scripts', 'orphan.mjs');
  await writeFile(script, "import '../plugins/example/lib/missing.js';\n");
  const result = run('check-plugin.mjs', root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing local import/);
}));
