import * as esbuild from 'esbuild';
import { mkdirSync, copyFileSync, rmSync } from 'node:fs';

const watch = process.argv.includes('--watch');
const test = process.argv.includes('--test');

if (test) {
  rmSync('dist-test', { recursive: true, force: true });
  await esbuild.build({
    entryPoints: ['test/*.test.ts'],
    outdir: 'dist-test',
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    outExtension: { '.js': '.mjs' },
    external: ['node:*'],
    logLevel: 'info',
  });
  process.exit(0);
}

mkdirSync('dist', { recursive: true });
copyFileSync('src/ui.html', 'dist/ui.html');

const options = {
  entryPoints: ['src/code.ts'],
  outfile: 'dist/code.js',
  bundle: true,
  // Figma's plugin sandbox is a plain JS VM: no Node, no DOM, ES2020 is safe.
  target: 'es2020',
  format: 'iife',
  logLevel: 'info',
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  console.log('watching… (re-copy src/ui.html manually after UI edits, or rerun the build)');
} else {
  await esbuild.build(options);
}
