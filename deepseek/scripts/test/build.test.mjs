import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

test('bundles a standalone Host and licenses while clearing stale build artifacts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-build-'));
  try {
    await mkdir(join(root, 'src'));
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: '@dawn0608/dsh-example', type: 'module' }));
    await mkdir(join(root, 'node_modules/example-dep'), { recursive: true });
    await writeFile(join(root, 'node_modules/example-dep/package.json'), JSON.stringify({ name: 'example-dep', version: '1.0.0', type: 'module', main: 'index.js', license: 'MIT' }));
    await writeFile(join(root, 'node_modules/example-dep/index.js'), 'export const result = 42;');
    await writeFile(join(root, 'node_modules/example-dep/LICENSE'), 'Copyright Example. Permission to redistribute.');
    await writeFile(join(root, 'src/index.js'), 'export const name = "example"; export { result } from "example-dep"; export function apply() {}');
    await mkdir(join(root, 'lib'));
    await writeFile(join(root, 'lib/stale.js'), 'obsolete');
    const build = spawnSync(process.execPath, [resolve(import.meta.dirname, '../build-plugin.mjs'), root], { encoding: 'utf8' });
    assert.equal(build.status, 0, build.stderr);
    await rm(join(root, 'src'), { recursive: true });
    assert.match(await readFile(join(root, 'lib/THIRD_PARTY_NOTICES.md'), 'utf8'), /example-dep@1.0.0[\s\S]*Copyright Example/);
    await rm(join(root, 'node_modules'), { recursive: true });
    const run = spawnSync(process.execPath, ['--input-type=module', '--eval', `import { result } from ${JSON.stringify(pathToFileURL(join(root, 'lib/index.js')).href)}; console.log(result);`], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, '42\n');
    assert.ok(!(await readdir(join(root, 'lib'))).includes('stale.js'));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('emits official meta().stylesheets in source import order, supports lazy client.<name>.js chunks, strips legacy fonts, and inlines svg/png assets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-build-client-'));
  try {
    await mkdir(join(root, 'src/client/assets'), { recursive: true });
    await writeFile(join(root, 'package.json'), JSON.stringify({
      name: '@dawn0608/dsh-sample',
      version: '2.3.4',
      type: 'module',
      dsh: { client: { platform: 'web' } },
    }));
    await writeFile(join(root, 'src/index.js'), 'export const name = "sample"; export const version = __PLUGIN_VERSION__; export function apply() {}');
    await writeFile(join(root, 'src/client/assets/font.woff2'), Buffer.from('woff2-bytes'));
    await writeFile(join(root, 'src/client/assets/font.woff'), Buffer.from('woff-bytes'));
    await writeFile(join(root, 'src/client/assets/font.ttf'), Buffer.from('ttf-bytes'));
    await writeFile(join(root, 'src/client/assets/icon.svg'), '<svg/>');
    await writeFile(join(root, 'src/client/assets/pixel.png'), Buffer.from([137, 80, 78, 71]));
    await writeFile(join(root, 'src/client/base.css'), '.base { color: red; }');
    await writeFile(join(root, 'src/client/style.css'), [
      '@font-face { font-family: Test; src: url(assets/font.woff2) format("woff2"), url(assets/font.woff) format("woff"), url(assets/font.ttf) format("truetype"); }',
      '.a { background-image: url(assets/icon.svg); }',
      '.b { background-image: url(assets/pixel.png); }',
    ].join('\n'));
    await writeFile(join(root, 'src/client/page.css'), '.lazy { display: block; }');
    await writeFile(join(root, 'src/client/index.js'), [
      'import "./base.css";',
      'import "./style.css";',
      'export const version = __PLUGIN_VERSION__;',
      'export function loadLazy() { return require.async("./client.page.js"); }',
    ].join('\n'));
    await writeFile(join(root, 'src/client/chunk.page.js'), [
      'import "./page.css";',
      'export const loaded = "lazy-ok";',
    ].join('\n'));

    const build = spawnSync(process.execPath, [resolve(import.meta.dirname, '../build-plugin.mjs'), root], { encoding: 'utf8' });
    assert.equal(build.status, 0, build.stderr);

    const files = await readdir(join(root, 'lib'));
    assert.ok(!files.includes('THIRD_PARTY_NOTICES.md'), 'plugins with no bundled third-party code omit THIRD_PARTY_NOTICES.md');
    assert.ok(files.includes('client.js'));
    assert.ok(files.includes('client.page.js'));

    const hostOut = await readFile(join(root, 'lib/index.js'), 'utf8');
    assert.match(hostOut, /"2\.3\.4"/);

    const loaded = [];
    const window = { __ModuleLoader__: { load(entry) { loaded.push(entry); } } };
    vm.runInNewContext(await readFile(join(root, 'lib/client.js'), 'utf8'), { window });
    vm.runInNewContext(await readFile(join(root, 'lib/client.page.js'), 'utf8'), { window });
    assert.equal(loaded.length, 2);

    const [entry, chunk] = loaded;
    assert.equal(entry.id, '@dawn0608/dsh-sample');
    assert.equal(entry.chunk, undefined);
    const entrySheets = entry.meta().stylesheets;
    assert.deepEqual(Object.keys(entrySheets), ['client/base.css', 'client/style.css']);
    const styleCss = entrySheets['client/style.css'].text();
    assert.match(styleCss, /data:font\/woff2;base64,/);
    assert.doesNotMatch(styleCss, /data:font\/woff;base64,/);
    assert.doesNotMatch(styleCss, /data:font\/ttf;base64,/);
    assert.match(styleCss, /data:image\/svg\+xml;base64,/);
    assert.match(styleCss, /data:image\/png;base64,/);

    assert.equal(chunk.id, '@dawn0608/dsh-sample');
    assert.equal(chunk.chunk, 'client.page.js');
    assert.deepEqual(Object.keys(chunk.meta().stylesheets), ['client/page.css']);
    assert.match(chunk.meta().stylesheets['client/page.css'].text(), /\.lazy/);

    const fakeRequire = () => ({});
    fakeRequire.async = async specifier => {
      assert.equal(specifier, './client.page.js');
      return chunk.factory(fakeRequire);
    };
    const mod = entry.factory(fakeRequire);
    assert.equal(mod.version, '2.3.4');
    const lazyMod = await mod.loadLazy();
    assert.equal(lazyMod.loaded, 'lazy-ok');
  } finally { await rm(root, { recursive: true, force: true }); }
});
