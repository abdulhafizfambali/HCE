import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

async function buildServerBundle() {
  const entryPoint = path.join(rootDir, 'server.ts');
  const outfile = path.join(rootDir, 'dist-server', 'server.mjs');

  await build({
    entryPoints: [entryPoint],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    packages: 'external',
    sourcemap: false,
    minify: false,
    logLevel: 'info',
  });

  console.log(`[HCE] Backend bundle generated at ${path.relative(rootDir, outfile)}`);
}

buildServerBundle().catch((err) => {
  console.error('[HCE] Failed to bundle backend server:', err);
  process.exit(1);
});
