#!/usr/bin/env node
/**
 * Build one plugin package: `src/` -> `lib/`.
 *
 * - Host: `src/index.{js,ts}` -> `lib/index.js` (ESM, Node 24, bundled).
 * - Client: `src/client/index.{js,ts}` -> `lib/client.js` (and optional lazy
 *   chunks `src/client/chunk.<name>.{js,ts}` -> `lib/client.<name>.js`),
 *   wrapped in the DSH `__ModuleLoader__.load({ id, [chunk], factory, [meta] })`
 *   shell. Imported CSS stylesheets are compiled and emitted through official
 *   `meta().stylesheets` so the host `DocumentStyles` service owns installation,
 *   HMR replacement, teardown, and `@scope` style isolation.
 *
 * Run from a plugin directory (`npm run build`) or pass the package directory.
 */
import { build, transform } from 'esbuild';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';

const args = process.argv.slice(2);
const rawDir = resolve(args[0] && !args[0].startsWith('--') ? args.shift() : process.cwd());
const dir = existsSync(rawDir) ? realpathSync(rawDir) : rawDir;
const pkgPath = join(dir, 'package.json');
const repoRoot = realpathSync(resolve(import.meta.dirname, '..'));
const sharedClientDir = join(repoRoot, 'src', 'client');
const sharedHostUiPrefix = join(sharedClientDir, 'host-');
const CHUNK_SOURCE_PATTERN = /^chunk\.([A-Za-z0-9][A-Za-z0-9._-]*)\.(?:js|ts)$/;

const ASSET_MIMES = {
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function fail(message) {
  console.error(`build ${dir}: ${message}`);
  process.exit(1);
}

if (!existsSync(pkgPath)) fail('missing package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
if (typeof pkg.name !== 'string' || pkg.name === '') fail('package.json has no name');

function firstExisting(paths) {
  return paths.find(path => existsSync(path));
}

const hostEntry = firstExisting([join(dir, 'src/index.ts'), join(dir, 'src/index.js')]);
const clientEntry = firstExisting([join(dir, 'src/client/index.ts'), join(dir, 'src/client/index.js')]);
const declaresClient = Boolean(pkg.dsh && pkg.dsh.client);

if (hostEntry === undefined) fail('missing src/index.js or src/index.ts');
if (clientEntry !== undefined && !declaresClient) fail('src/client exists but package.json has no dsh.client');
if (clientEntry === undefined && declaresClient) fail('dsh.client is declared but src/client/index.js is missing');

const libDir = join(dir, 'lib');
if (args.length) fail('unexpected build arguments');
rmSync(libDir, { recursive: true, force: true });
mkdirSync(libDir, { recursive: true });

const define = {
  __PLUGIN_VERSION__: JSON.stringify(typeof pkg.version === 'string' ? pkg.version : '0.0.0'),
};

// Bundled CommonJS dependencies call require() for Node builtins (for example
// yaml's `require('process')`). In an ES module esbuild's shim throws for those
// calls, so give the bundle a real createRequire-based require.
const hostRequireShim = [
  "import { createRequire as __dshCreateRequire } from 'node:module';",
  'const require = __dshCreateRequire(import.meta.url);',
].join('\n');

const hostBuild = await build({
  absWorkingDir: dir,
  metafile: true,
  entryPoints: { index: hostEntry },
  outdir: libDir,
  bundle: true,
  minify: true,
  legalComments: 'none',
  format: 'esm',
  platform: 'node',
  target: 'node24',
  define,
  banner: { js: hostRequireShim },
  logLevel: 'warning',
});

/** Strip legacy .woff/.ttf fallbacks from @font-face src rules when .woff2 is present. */
function stripLegacyFontFallbacks(css) {
  return css.replace(/@font-face\s*\{[^}]*\}/gi, block => {
    if (!/\.woff2(?:[?#)'"\s]|$)/i.test(block)) return block;
    return block.replace(/src\s*:([^;{}]+)/gi, (_match, value) => {
      const kept = value
        .split(',')
        .filter(part => !/\.(?:woff|ttf)(?:[?#)'"\s]|$)/i.test(part));
      return kept.length > 0 ? `src:${kept.join(',')}` : `src:${value}`;
    });
  });
}

function toPosix(filePath) {
  return filePath.replaceAll('\\', '/');
}

function stylesheetKey(resolvedPath) {
  const srcRoot = join(dir, 'src');
  const relToSrc = toPosix(relative(srcRoot, resolvedPath));
  if (!relToSrc.startsWith('..') && relToSrc !== '') return relToSrc;

  const relToShared = toPosix(relative(sharedClientDir, resolvedPath));
  if (!relToShared.startsWith('..') && relToShared !== '') return `shared/${relToShared}`;

  const normalized = toPosix(resolvedPath);
  const nmIndex = normalized.lastIndexOf('/node_modules/');
  if (nmIndex !== -1) return normalized.slice(nmIndex + 1);
  return basename(resolvedPath);
}

/** Order compiled stylesheets deterministically by source import order from `entryPoint`. */
function orderStylesheets(metafile, entryPoint, compiledStyles) {
  const ordered = [];
  const seenFiles = new Set();
  const seenKeys = new Set();
  const inputs = metafile?.inputs ?? {};
  const entryKey = toPosix(relative(dir, entryPoint));

  function visit(inputKey) {
    if (seenFiles.has(inputKey)) return;
    seenFiles.add(inputKey);
    const resolvedPath = resolve(dir, inputKey);
    const compiled = compiledStyles.get(resolvedPath);
    if (compiled) {
      if (!seenKeys.has(compiled.key)) {
        seenKeys.add(compiled.key);
        ordered.push(compiled);
      }
      return;
    }
    const record = inputs[inputKey];
    if (!record || !Array.isArray(record.imports)) return;
    for (const imp of record.imports) {
      if (imp && !imp.external && typeof imp.path === 'string') {
        visit(imp.path);
      }
    }
  }

  if (inputs[entryKey]) visit(entryKey);
  for (const [resolvedPath, compiled] of [...compiledStyles.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (!seenKeys.has(compiled.key)) {
      seenKeys.add(compiled.key);
      ordered.push(compiled);
    }
  }
  return ordered;
}

const clientBuilds = [];
if (clientEntry !== undefined) {
  const externals = [...new Set([
    'react',
    'react-dom',
    'react/jsx-runtime',
    ...(pkg.dsh.client.external ?? []),
    ...(pkg.dsh.client.inject ?? []),
  ])];

  async function buildClientBundle({ entryPoint, outfile, chunkName }) {
    const compiledStyles = new Map();
    const result = await build({
      absWorkingDir: dir,
      metafile: true,
      write: false,
      entryPoints: [entryPoint],
      outfile,
      bundle: true,
      minify: true,
      legalComments: 'none',
      format: 'cjs',
      platform: 'browser',
      target: 'es2022',
      define,
      external: externals,
      loader: { '.svg': 'dataurl' },
      plugins: [{
        name: 'dsh-client-stylesheets',
        setup(builder) {
          builder.onLoad({ filter: /\.css$/ }, async ({ path }) => {
            const inlined = stripLegacyFontFallbacks(readFileSync(path, 'utf8')).replace(/url\((['"]?)([^)'"\s]+)\1\)/g, (match, _quote, url) => {
              if (/^(?:data:|https?:|#)/i.test(url)) return match;
              const cleanUrl = url.split(/[?#]/, 1)[0];
              const asset = resolve(dirname(path), cleanUrl);
              const mime = ASSET_MIMES[extname(asset).toLowerCase()];
              if (!mime) throw new Error(`Unsupported local stylesheet asset: ${asset}`);
              return `url("data:${mime};base64,${readFileSync(asset).toString('base64')}")`;
            });
            const minified = await transform(inlined, { loader: 'css', minify: true });
            const resolvedPath = resolve(path);
            compiledStyles.set(resolvedPath, {
              key: stylesheetKey(resolvedPath),
              css: minified.code.trim(),
            });
            return { contents: 'export default "";', loader: 'js' };
          });
        },
      }],
      logLevel: 'warning',
    });

    const jsOutput = result.outputFiles.find(file => file.path.endsWith('.js')) ?? result.outputFiles[0];
    const code = jsOutput.text.trimEnd();
    const orderedStyles = orderStylesheets(result.metafile, entryPoint, compiledStyles);

    const fields = [
      `  id: ${JSON.stringify(pkg.name)},`,
      ...(chunkName ? [`  chunk: ${JSON.stringify(chunkName)},`] : []),
      [
        '  factory: (require) => {',
        '    var module = { exports: {} };',
        '    var exports = module.exports;',
        code,
        '    Object.defineProperty(module.exports, Symbol.toStringTag, { value: "Module" });',
        '    return module.exports;',
        '  },',
      ].join('\n'),
    ];
    if (orderedStyles.length > 0) {
      const sheetEntries = orderedStyles
        .map(({ key, css }) => `    ${JSON.stringify(key)}: { text: () => ${JSON.stringify(css)} },`)
        .join('\n');
      fields.push(`  meta: () => ({\n  stylesheets: {\n${sheetEntries}\n  },\n  }),`);
    }

    writeFileSync(outfile, `window.__ModuleLoader__.load({\n${fields.join('\n')}\n});\n`);
    return result;
  }

  // Build lazy client chunks first so the entry file (`lib/client.js`) always
  // receives the newest mtime/ctime revision for client-modules cache busting.
  const clientDir = join(dir, 'src', 'client');
  const chunkEntries = readdirSync(clientDir)
    .map(fileName => {
      const match = CHUNK_SOURCE_PATTERN.exec(fileName);
      return match ? { fileName, chunkFile: `client.${match[1]}.js` } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.chunkFile.localeCompare(b.chunkFile));

  const seenChunkNames = new Set();
  for (const chunk of chunkEntries) {
    if (seenChunkNames.has(chunk.chunkFile)) fail(`duplicate client chunk name: ${chunk.chunkFile}`);
    seenChunkNames.add(chunk.chunkFile);
    clientBuilds.push(await buildClientBundle({
      entryPoint: join(clientDir, chunk.fileName),
      outfile: join(libDir, chunk.chunkFile),
      chunkName: chunk.chunkFile,
    }));
  }

  clientBuilds.push(await buildClientBundle({
    entryPoint: clientEntry,
    outfile: join(libDir, 'client.js'),
  }));
}

// Bundling copies dependency code: retain the license files for actual inputs,
// including transitive dependencies, alongside only the applicable repo notices.
const dependencies = new Map();
let usesHostUi = false;
for (const result of [hostBuild, ...clientBuilds]) {
  for (const input of Object.keys(result?.metafile.inputs ?? {})) {
    const resolvedInput = resolve(dir, input);
    if (resolvedInput.startsWith(sharedHostUiPrefix)) usesHostUi = true;
    if (!input.includes('node_modules/')) continue;
    let cursor = dirname(resolvedInput);
    while (cursor !== dirname(cursor)) {
      const manifest = join(cursor, 'package.json');
      if (existsSync(manifest)) {
        const dependency = JSON.parse(readFileSync(manifest, 'utf8'));
        if (dependency.name && dependency.version) {
          dependencies.set(`${dependency.name}@${dependency.version}`, { dir: cursor, ...dependency });
          break;
        }
      }
      cursor = dirname(cursor);
    }
  }
}

const usesKatexMath = [...dependencies.values()].some(
  dependency => dependency.name === 'rehype-katex' || dependency.name === 'remark-math',
);

const noticeSections = [];
const thirdPartyNotice = join(repoRoot, 'THIRD_PARTY_NOTICES.md');
if (existsSync(thirdPartyNotice)) {
  const rawNotice = readFileSync(thirdPartyNotice, 'utf8').trim();
  const [intro, ...rest] = rawNotice.split(/\n(?=## )/);
  const uiNotice = intro.replace(/^#\s+[^\n]+\n*/, '').trim();
  if (usesHostUi && uiNotice !== '') noticeSections.push(uiNotice);
  for (const section of rest) {
    const heading = section.split('\n', 1)[0];
    if (/rehype-katex|remark-math/i.test(heading)) {
      if (usesKatexMath) noticeSections.push(section.trim());
    } else if (usesHostUi) {
      noticeSections.push(section.trim());
    }
  }
}

for (const [name, dependency] of [...dependencies].sort(([a], [b]) => a.localeCompare(b))) {
  const files = readdirSync(dependency.dir).filter(file => /^(?:licen[sc]e|copying|notice)(?:\.|$)/i.test(file));
  if (!files.length && !['rehype-katex', 'remark-math'].includes(dependency.name)) fail(`bundled dependency ${name} has no license file`);
  let block = `## ${name} (${dependency.license ?? 'see license'})\n`;
  for (const file of files) block += `\n${readFileSync(join(dependency.dir, file), 'utf8').trim()}\n`;
  noticeSections.push(block.trim());
}

if (noticeSections.length > 0) {
  writeFileSync(join(libDir, 'THIRD_PARTY_NOTICES.md'), `# Third-party notices\n\n${noticeSections.join('\n\n')}\n`);
}
console.log(`built ${pkg.name}`);
