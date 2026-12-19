#!/usr/bin/env node
/**
 * Validate every package under `plugins/` against the DeepSeek Harness 0.3.0
 * official plugin standards and repository conventions.
 * Run after `npm run build`: the check reads the built `lib/` artifacts.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { parseDocument } from 'yaml';

const root = resolve(process.argv[2] ?? resolve(import.meta.dirname, '..'));
const pluginsDir = join(root, 'plugins');
const failures = [];
/** Every plugin in this repository uses the owner's npm scope and the dsh- prefix. */
const PACKAGE_SCOPE = '@dawn0608';
const PACKAGE_PREFIX = 'dsh-';
const CLIENT_CHUNK_FILE = /^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/;
const ALLOWED_HOST_EXPORTS = new Set(['name', 'inject', 'Config', 'apply']);
const PROPER_NOUNS = new Set([
  'API', 'CLI', 'CSS', 'DSH', 'DeepSeek', 'GitHub', 'HTML', 'HTTP', 'HTTPS',
  'JSON', 'Linux', 'MCP', 'Markdown', 'Node.js', 'OS', 'SVG', 'URL', 'Windows', 'macOS',
]);
const domParser = new (new JSDOM('')).window.DOMParser();

function check(condition, plugin, message) {
  if (!condition) failures.push(`${plugin}: ${message}`);
}

function listTestFiles(dir) {
  const testDir = join(dir, 'test');
  if (!existsSync(testDir)) return [];
  return readdirSync(testDir).filter(name => name.endsWith('.test.mjs'));
}

function listFilesRecursive(dir) {
  if (!existsSync(dir)) return [];
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) results.push(...listFilesRecursive(file));
    else results.push(file);
  }
  return results;
}

/** Validate official SVG icon rules (verify-package-meta.ts + artwork.md). */
function validateSvgIcon(svgText, dirName) {
  const doc = domParser.parseFromString(svgText, 'image/svg+xml');
  if (doc.querySelector('parsererror') !== null) {
    check(false, dirName, 'icon.svg must contain well-formed XML');
    return;
  }
  const svg = doc.documentElement;
  if (svg.localName !== 'svg' || svg.namespaceURI !== 'http://www.w3.org/2000/svg') {
    check(false, dirName, 'icon.svg must have an <svg> root in the SVG namespace');
    return;
  }
  check(
    svg.getAttribute('viewBox') === '0 0 36 36'
      && svg.getAttribute('width') === '36'
      && svg.getAttribute('height') === '36',
    dirName,
    'icon.svg must use width="36" height="36" viewBox="0 0 36 36"',
  );
  check(
    svg.querySelector('path, rect, circle, ellipse, line, polyline, polygon') !== null,
    dirName,
    'icon.svg must contain geometry',
  );
  check(
    svg.querySelector('script, style, image, foreignObject, text, animate, animateTransform, animateMotion, set') === null,
    dirName,
    'icon.svg must omit scripts, styles, images, foreignObject, text, and animation',
  );
  const elements = [svg, ...svg.querySelectorAll('*')];
  const ids = elements.flatMap(el => (el.hasAttribute('id') ? [el.id] : []));
  const uniqueIds = new Set(ids);
  check(uniqueIds.size === ids.length, dirName, 'icon.svg must use unique ids');
  for (const el of elements) {
    if (el.localName === 'rect') {
      const w = Number(el.getAttribute('width'));
      const h = Number(el.getAttribute('height'));
      const fill = (el.getAttribute('fill') ?? '').trim().toLowerCase();
      check(
        !(Number.isFinite(w) && Number.isFinite(h) && w >= 32 && h >= 32 && fill !== '' && fill !== 'none' && fill !== 'transparent'),
        dirName,
        'icon.svg must not draw a full-bleed background tile',
      );
    }
    for (const attr of el.attributes) {
      check(!/^on/iu.test(attr.name), dirName, `icon.svg must not use event handler ${attr.name}`);
      const refs = [...attr.value.matchAll(/url\(([^)]+)\)/gu)].map(m => (m[1] ?? '').replace(/['"]/gu, '').trim());
      if (attr.localName === 'href') refs.push(attr.value.trim());
      for (const ref of refs) {
        check(ref.startsWith('#') && uniqueIds.has(ref.slice(1)), dirName, `icon.svg reference ${ref} must name a local id`);
      }
    }
  }
}

/** Check English sentence case (first word and proper nouns only). */
function isSentenceCase(title) {
  const words = title.trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return false;
  for (let i = 1; i < words.length; i += 1) {
    const clean = words[i].replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9.+_-]+$/gu, '');
    if (!clean || PROPER_NOUNS.has(clean)) continue;
    if (/^[A-Z][a-z]/.test(clean)) return false;
  }
  return true;
}

/** Strip fenced and inline code before scanning Markdown prose. */
function stripMarkdownCode(md) {
  return md
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\n]*`/g, '');
}

const plugins = readdirSync(pluginsDir, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && existsSync(join(pluginsDir, entry.name, 'package.json')))
  .map(entry => entry.name)
  .sort();

if (plugins.length === 0) {
  console.error('check: plugins/ has no packages');
  process.exit(1);
}

for (const dirName of plugins) {
  const dir = join(pluginsDir, dirName);
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const name = typeof pkg.name === 'string' ? pkg.name : dirName;
  const expectedName = `${PACKAGE_SCOPE}/${PACKAGE_PREFIX}${dirName}`;
  check(name === expectedName, dirName, `package name must be ${expectedName}`);

  for (const file of ['package.json', 'cordis.patch.yml', 'locale/en.json', 'locale/zh.json', 'icon.svg', 'README.md', 'README.zh.md', 'LICENSE']) {
    check(existsSync(join(dir, file)), dirName, `missing ${file}`);
  }

  const hostEntry = ['src/index.js', 'src/index.ts'].find(file => existsSync(join(dir, file)));
  check(hostEntry !== undefined, dirName, 'missing src/index.js');

  const clientDeclared = Boolean(pkg.dsh && pkg.dsh.client);
  const clientEntry = ['src/client/index.js', 'src/client/index.ts'].find(file => existsSync(join(dir, file)));
  if (clientDeclared) {
    check(clientEntry !== undefined, dirName, 'dsh.client declared but src/client/index.js is missing');
    check(pkg.dsh.client.immediately !== true, dirName, 'feature plugins must not set dsh.client.immediately: true (reserved for stage-one providers)');
    check(pkg.exports && pkg.exports['./client'] === './lib/client.js', dirName, 'exports["./client"] must be ./lib/client.js');
    const bundlePath = join(dir, 'lib/client.js');
    check(existsSync(bundlePath), dirName, 'missing lib/client.js (run npm run build)');
    if (existsSync(bundlePath)) {
      const libFiles = readdirSync(join(dir, 'lib')).filter(file => /^client(?:\..+)?\.js$/.test(file));
      let hasStyleMeta = false;
      for (const file of libFiles) {
        const source = readFileSync(join(dir, 'lib', file), 'utf8');
        if (file === 'client.js') {
          check(source.includes(`id: ${JSON.stringify(name)}`), dirName, 'client bundle loader id does not match the package name');
        } else {
          check(CLIENT_CHUNK_FILE.test(file), dirName, `invalid client chunk filename: ${file}`);
          check(source.includes(`id: ${JSON.stringify(name)}`), dirName, `${file} loader id does not match the package name`);
          check(source.includes(`chunk: ${JSON.stringify(file)}`), dirName, `${file} must declare chunk: ${JSON.stringify(file)}`);
        }
        check(/factory\s*:/.test(source), dirName, `${file} has no factory`);
        check(!/\brequire\s*\(\s*['"]@deepseek-ai\/dsh-client[^'"]*['"]\s*\)/.test(source), dirName, `${file} has an unsupported internal Client runtime import`);
        if (/\bmeta\s*:/.test(source) && /\bstylesheets\s*:/.test(source)) hasStyleMeta = true;
      }

      const clientSrcFiles = listFilesRecursive(join(dir, 'src/client'));
      const hasCssSource = clientSrcFiles.some(file => file.endsWith('.css'));
      if (hasCssSource) {
        check(hasStyleMeta, dirName, 'client stylesheets must be emitted via meta().stylesheets for host DocumentStyles');
      }
      for (const file of clientSrcFiles.filter(f => /\.(?:js|ts)$/.test(f))) {
        const srcText = readFileSync(file, 'utf8');
        check(!/createElement\s*\(\s*['"]style['"]\s*\)/.test(srcText), dirName, `${file}: do not inject <style> manually; import CSS so build emits meta().stylesheets`);
      }
    }
  } else {
    check(clientEntry === undefined, dirName, 'src/client exists but dsh.client is not declared');
  }

  check(pkg.main === './lib/index.js', dirName, 'main must be ./lib/index.js');
  check(pkg.icon === './icon.svg', dirName, 'package.json top-level icon must be ./icon.svg');
  check(pkg.exports && pkg.exports['.'] === './lib/index.js', dirName, 'exports["."] must be ./lib/index.js');
  check(existsSync(join(dir, 'lib/index.js')), dirName, 'missing lib/index.js (run npm run build)');
  check(pkg.exports && pkg.exports['./locale/*.json'] === './locale/*.json', dirName, 'missing the ./locale/*.json export');
  check(pkg.exports && pkg.exports['./icon'] === './icon.svg', dirName, 'missing the ./icon export');
  check(pkg.exports?.['./cordis.patch.yml'] === './cordis.patch.yml', dirName, 'missing the ./cordis.patch.yml export');
  check(pkg.exports?.['./package.json'] === './package.json', dirName, 'missing the ./package.json export');
  check(pkg.dsh?.manifestVersion === 1, dirName, 'dsh.manifestVersion must be 1');
  check(pkg.dsh?.bundle?.patch === './cordis.patch.yml', dirName, 'dsh.bundle.patch must be ./cordis.patch.yml');

  if (existsSync(join(dir, 'lib/index.js'))) {
    try {
      const hostMod = await import(`${pathToFileURL(join(dir, 'lib/index.js')).href}?check=${Date.now()}`);
      const exportNames = Object.keys(hostMod);
      check(!exportNames.includes('default'), dirName, 'function plugin Host entry must not mix a default export with apply');
      check(typeof hostMod.name === 'string' && hostMod.name.trim() !== '', dirName, 'Host entry must export a non-empty plugin name');
      check(typeof hostMod.apply === 'function', dirName, 'Host entry must export apply(ctx, config)');
      for (const exportName of exportNames) {
        if (ALLOWED_HOST_EXPORTS.has(exportName)) continue;
        const val = hostMod[exportName];
        const isErrorCtor = typeof val === 'function' && val.prototype instanceof Error;
        check(isErrorCtor, dirName, `Host entry exports non-Loader value "${exportName}" (move helpers to internal modules)`);
      }
    } catch (error) {
      check(false, dirName, `cannot import built Host entry lib/index.js: ${error.message}`);
    }
  }

  for (const file of ['lib', 'cordis.patch.yml', 'locale', 'icon.svg', 'README.md', 'README.zh.md', 'LICENSE']) {
    check(Array.isArray(pkg.files) && pkg.files.includes(file), dirName, `files must include ${file}`);
  }
  const allowedFiles = new Set(['lib', 'cordis.patch.yml', 'locale', 'icon.svg', 'README.md', 'README.zh.md', 'LICENSE']);
  for (const file of pkg.files ?? []) check(allowedFiles.has(file), dirName, `unexpected publication path: ${file}`);

  if (existsSync(join(dir, 'cordis.patch.yml'))) {
    const patch = readFileSync(join(dir, 'cordis.patch.yml'), 'utf8');
    const document = parseDocument(patch);
    check(document.errors.length === 0, dirName, 'cordis.patch.yml is invalid YAML');
    const value = document.errors.length === 0 ? document.toJS() : undefined;
    const rows = Array.isArray(value) ? value.flatMap(block => Array.isArray(block?.insert) ? block.insert : []) : [];
    check(rows.length === 1 && rows[0]?.id === dirName, dirName, `insert id must be ${dirName} in a single bundle row`);
    check(rows[0]?.name === name, dirName, 'cordis.patch.yml does not name the package');
  }

  for (const lang of ['en', 'zh']) {
    const localePath = join(dir, `locale/${lang}.json`);
    if (!existsSync(localePath)) continue;
    const rawLocale = readFileSync(localePath, 'utf8');
    check(!/[\u200b\ufeff]/u.test(rawLocale) && !/\\u(?:200b|feff)/iu.test(rawLocale), dirName, `locale/${lang}.json contains invisible characters`);
    const meta = JSON.parse(rawLocale).meta;
    check(typeof meta?.title === 'string' && meta.title.trim() !== '', dirName, `locale/${lang}.json is missing meta.title`);
    check(typeof meta?.description === 'string' && meta.description.trim() !== '', dirName, `locale/${lang}.json is missing meta.description`);
    if (lang === 'en' && typeof meta?.title === 'string') {
      check(isSentenceCase(meta.title), dirName, `locale/en.json meta.title "${meta.title}" must use sentence case`);
    }
    if (lang === 'en' && typeof meta?.description === 'string') {
      check(/[.!?]$/u.test(meta.description.trim()), dirName, 'locale/en.json meta.description must end with sentence punctuation');
    }
    const detail = meta?.detail ?? 'README.md';
    const expectedDetail = lang === 'zh' ? 'README.zh.md' : 'README.md';
    check(detail === expectedDetail && pkg.files?.includes(detail) && existsSync(join(dir, detail)), dirName, `locale/${lang}.json meta.detail must resolve to packaged ${expectedDetail}`);
    if (existsSync(join(dir, expectedDetail))) {
      const readmeText = readFileSync(join(dir, expectedDetail), 'utf8');
      const headings = [...readmeText.matchAll(/^## (.+)$/gm)].map(match => match[1].trim());
      const expected = lang === 'zh'
        ? ['功能', '安装', '使用与配置', '环境要求与限制', '开发']
        : ['Features', 'Installation', 'Usage and configuration', 'Requirements and limitations', 'Development'];
      check(JSON.stringify(headings) === JSON.stringify(expected), dirName, `${expectedDetail} must use the five bilingual README sections`);
      const prose = stripMarkdownCode(readmeText);
      check(!/\]\((?!https?:\/\/|#)[^)\s]+\)/.test(prose), dirName, `${expectedDetail} must not contain relative Markdown links (Plugin Manager renders them as plain text)`);
      check(!/<(?:div|span|script|style|img|iframe|table|br|hr|a\s)[^>]*>/i.test(prose), dirName, `${expectedDetail} must not contain raw HTML`);
    }
  }

  const dictionaries = join(dir, 'src/client/i18n.js');
  if (clientDeclared && existsSync(dictionaries)) {
    try {
      const { DICTS } = await import(pathToFileURL(dictionaries).href);
      check(Boolean(DICTS?.en && DICTS?.zh) && JSON.stringify(Object.keys(DICTS.en).sort()) === JSON.stringify(Object.keys(DICTS.zh).sort()), dirName, 'client dictionary keys differ between en and zh');
    } catch (error) {
      check(false, dirName, `cannot read client dictionary: ${error.message}`);
    }
  }

  for (const [command, entry] of Object.entries(typeof pkg.bin === 'object' ? pkg.bin : {})) {
    check(typeof entry === 'string' && entry.startsWith('lib/') && existsSync(join(dir, entry)), dirName, `bin ${command} must point to a built lib/ entry`);
  }

  if (existsSync(join(dir, 'icon.svg'))) {
    check(statSync(join(dir, 'icon.svg')).size <= 256 * 1024, dirName, 'icon.svg exceeds 256 KiB');
    const svgText = readFileSync(join(dir, 'icon.svg'), 'utf8');
    check(svgText.trimStart().startsWith('<svg'), dirName, 'icon.svg is not an SVG document');
    validateSvgIcon(svgText, dirName);
  }

  check(typeof pkg.scripts?.build === 'string', dirName, 'missing scripts.build');
  check(typeof pkg.scripts?.test === 'string', dirName, 'missing scripts.test');
  check(typeof pkg.scripts?.prepack === 'string', dirName, 'missing scripts.prepack');
  check(typeof pkg.engines?.dsh === 'string' && /0\.3\.0/.test(pkg.engines.dsh), dirName, 'engines.dsh must declare 0.3.0 compatibility');
  check(pkg.engines?.node === '>=24', dirName, 'engines.node must be >=24');
  check(listTestFiles(dir).length > 0, dirName, 'test/ has no *.test.mjs');
}

// Local script imports must point at a shipped/source entry, not a removed tool.
function inspectRuntime(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (['test', 'node_modules'].includes(entry.name)) continue;
    const file = join(dir, entry.name);
    if (entry.isDirectory()) { inspectRuntime(file); continue; }
    if (!/\.(?:mjs|js)$/.test(entry.name)) continue;
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/(?:from\s*|import\s*(?:\(\s*)?)["'](\.{1,2}\/[^"']+)["']/g)) {
      check(existsSync(resolve(dirname(file), match[1])), file, `missing local import: ${match[1]}`);
    }
  }
}
inspectRuntime(join(root, 'scripts'));
inspectRuntime(join(root, 'src'));
for (const name of plugins) inspectRuntime(join(pluginsDir, name, 'src'));

if (failures.length > 0) {
  console.error(`plugin layout check failed (${failures.length}):`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(`plugin layout check passed (${plugins.length}): ${plugins.join(', ')}`);
