// Lanzador de la carga inicial B-12m (Fase 3). Empaqueta scripts/lib/seedCli.ts con esbuild y lo ejecuta en el
// Node embebido de Electron (ELECTRON_RUN_AS_NODE): better-sqlite3 esta compilado para su ABI, no para el Node
// del sistema. La logica vive en scripts/lib/*.ts (la prueban tests/seed.test.ts).
//
//   npm run sync:seed -- --entorno staging --db <copia_v5.db> --dry-run
//   npm run sync:seed -- --entorno staging --db <copia_v5.db>
//   npm run sync:seed -- --entorno prod --db <copia_v5.db> --confirmar-prod
//   npm run sync:seed -- --marcar-baseline <manifiesto.json> --db <pos.db> --confirmar
//   npm run sync:seed -- --limpiar-staging --entorno staging
//   npm run sync:preparar-copia -- --origen <pos.db> --destino <copia.db>
import { build } from 'esbuild';
import electron from 'electron';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const salida = path.join(raiz, 'dist-test', 'seed', 'seedCli.cjs');
fs.mkdirSync(path.dirname(salida), { recursive: true });
await build({
  entryPoints: [path.join(raiz, 'scripts', 'lib', 'seedCli.ts')],
  outfile: salida,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['electron', 'better-sqlite3'],
  logLevel: 'warning',
});

const r = spawnSync(electron, [salida, ...process.argv.slice(2)], {
  stdio: 'inherit',
  cwd: raiz,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PEPOS_RAIZ: raiz },
});
process.exit(r.status ?? 1);
