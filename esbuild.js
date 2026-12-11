const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

const distDir = path.join(__dirname, 'dist');
const wasmOutDir = path.join(distDir, 'wasm');

function copyWasmFiles() {
  fs.mkdirSync(wasmOutDir, { recursive: true });

  const wasmSources = [
    {
      from: path.join(__dirname, 'node_modules', 'web-tree-sitter', 'tree-sitter.wasm'),
      to: path.join(wasmOutDir, 'tree-sitter.wasm'),
    },
    {
      from: path.join(__dirname, 'node_modules', 'tree-sitter-wasms', 'out', 'tree-sitter-python.wasm'),
      to: path.join(wasmOutDir, 'tree-sitter-python.wasm'),
    },
    {
      from: path.join(__dirname, 'node_modules', 'tree-sitter-wasms', 'out', 'tree-sitter-typescript.wasm'),
      to: path.join(wasmOutDir, 'tree-sitter-typescript.wasm'),
    },
    {
      from: path.join(__dirname, 'node_modules', 'tree-sitter-wasms', 'out', 'tree-sitter-tsx.wasm'),
      to: path.join(wasmOutDir, 'tree-sitter-tsx.wasm'),
    },
    {
      from: path.join(__dirname, 'node_modules', 'tree-sitter-wasms', 'out', 'tree-sitter-javascript.wasm'),
      to: path.join(wasmOutDir, 'tree-sitter-javascript.wasm'),
    },
    {
      from: path.join(__dirname, 'node_modules', 'tree-sitter-wasms', 'out', 'tree-sitter-kotlin.wasm'),
      to: path.join(wasmOutDir, 'tree-sitter-kotlin.wasm'),
    },
  ];

  for (const { from, to } of wasmSources) {
    if (!fs.existsSync(from)) {
      throw new Error(`Missing WASM file: ${from}`);
    }
    fs.copyFileSync(from, to);
  }
  console.log(`[esbuild] Copied ${wasmSources.length} WASM grammars to dist/wasm/`);
}

function buildTailwindCss() {
  const inputCss = path.join(__dirname, 'src', 'webview', 'styles.css');
  const outputCss = path.join(distDir, 'tailwind.css');
  const tailwindCli = path.join(__dirname, 'node_modules', '@tailwindcss', 'cli', 'dist', 'index.mjs');

  if (!fs.existsSync(inputCss)) {
    return;
  }

  const args = [tailwindCli, '-i', inputCss, '-o', outputCss];
  if (production) {
    args.push('--minify');
  }
  execFileSync(process.execPath, args, { stdio: 'inherit' });
  console.log('[esbuild] Built dist/tailwind.css');
}

async function main() {
  copyWasmFiles();

  const extensionCtx = await esbuild.context({
    entryPoints: [path.join(__dirname, 'src', 'extension', 'extension.ts')],
    bundle: true,
    format: 'cjs',
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: 'node',
    target: 'node18',
    outfile: path.join(distDir, 'extension.js'),
    external: ['vscode'],
    logLevel: 'info',
  });

  const webviewCtx = await esbuild.context({
    entryPoints: [path.join(__dirname, 'src', 'webview', 'index.tsx')],
    bundle: true,
    format: 'iife',
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: 'browser',
    target: ['chrome120', 'es2022'],
    outfile: path.join(distDir, 'webview.js'),
    loader: {
      '.css': 'css',
    },
    define: {
      'process.env.NODE_ENV': production ? '"production"' : '"development"',
    },
    logLevel: 'info',
  });

  if (watch) {
    buildTailwindCss();
    await Promise.all([extensionCtx.watch(), webviewCtx.watch()]);
    console.log('[esbuild] Watching extension + webview...');
  } else {
    await Promise.all([extensionCtx.rebuild(), webviewCtx.rebuild()]);
    buildTailwindCss();
    await Promise.all([extensionCtx.dispose(), webviewCtx.dispose()]);
    console.log('[esbuild] Dual-target build complete.');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
