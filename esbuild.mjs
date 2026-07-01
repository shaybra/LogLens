import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const watch = process.argv.includes('--watch');
const smoke = process.argv.includes('--smoke');

/** Both tree-sitter WASM blobs must sit next to the bundle at runtime. */
function copyWasm(outdir) {
  fs.mkdirSync(outdir, { recursive: true });
  for (const file of [
    'web-tree-sitter/web-tree-sitter.wasm',
    'tree-sitter-cpp/tree-sitter-cpp.wasm',
  ]) {
    fs.copyFileSync(path.join('node_modules', file), path.join(outdir, path.basename(file)));
  }
}

const common = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: true,
  logLevel: 'info',
  // web-tree-sitter's emscripten glue reads import.meta.url, which is
  // undefined once bundled to CJS; reconstruct it from __filename.
  banner: {
    js: "const __importMetaUrl = require('node:url').pathToFileURL(__filename).href;",
  },
  define: { 'import.meta.url': '__importMetaUrl' },
};

if (smoke) {
  copyWasm('dist-test');
  await esbuild.build({
    ...common,
    entryPoints: ['src/test/smoke.ts'],
    outfile: 'dist-test/smoke.js',
  });
} else {
  copyWasm('dist');
  const options = {
    ...common,
    entryPoints: ['src/extension.ts'],
    outfile: 'dist/extension.js',
    external: ['vscode'],
    minify: !watch,
  };
  if (watch) {
    const ctx = await esbuild.context(options);
    await ctx.watch();
  } else {
    await esbuild.build(options);
  }
}
