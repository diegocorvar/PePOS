// Pruebas automaticas (node:test). Se empaquetan con esbuild y corren en el Node embebido de Electron
// (ELECTRON_RUN_AS_NODE): better-sqlite3 esta compilado para el ABI de Electron y no carga en el Node del sistema.
// Uso: npm test            (todas)        npm test -- ids       (solo los archivos tests/*ids*.test.ts)
import { build } from 'esbuild';
import electron from 'electron';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const filtro = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const entradas = fs
  .readdirSync('tests')
  .filter((f) => f.endsWith('.test.ts') && (filtro.length === 0 || filtro.some((x) => f.includes(x))))
  .map((f) => path.join('tests', f));
if (entradas.length === 0) {
  console.error('No hay pruebas que coincidan');
  process.exit(1);
}

fs.rmSync('dist-test', { recursive: true, force: true });
await build({
  entryPoints: entradas,
  outdir: 'dist-test',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['electron', 'better-sqlite3', '@electric-sql/pglite'],
  sourcemap: 'inline',
  logLevel: 'warning',
});

const archivos = entradas.map((e) => path.join('dist-test', path.basename(e).replace(/\.ts$/, '.js')));
const r = spawnSync(electron, ['--test', ...archivos], {
  stdio: 'inherit',
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
});
process.exit(r.status ?? 1);
