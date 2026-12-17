// Prueba REAL multi-caja contra pepos-staging (Fase 4). Empaqueta scripts/lib/stagingMulticaja.ts y lo corre en el Node
// embebido de Electron. Requiere .env.staging.local (PEPOS_ENTORNO_PRUEBAS=staging) y una COPIA sembrada v5+:
//   npm run sync:preparar-copia -- --origen data/pos_eleventa.db --destino <copia.db>
//   npm run sync:seed -- --entorno staging --db <copia.db>
//   npm run test:staging:multicaja -- --base <copia.db>
import { build } from 'esbuild';
import electron from 'electron';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const salida = path.join(raiz, 'dist-test', 'staging-mc', 'stagingMulticaja.cjs');
fs.mkdirSync(path.dirname(salida), { recursive: true });
await build({
  entryPoints: [path.join(raiz, 'scripts', 'lib', 'stagingMulticaja.ts')],
  outfile: salida,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['electron', 'better-sqlite3'],
  sourcemap: 'inline',
  logLevel: 'warning',
});
const r = spawnSync(electron, [salida, ...process.argv.slice(2)], {
  stdio: 'inherit',
  cwd: raiz,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PEPOS_RAIZ: raiz },
});
process.exit(r.status ?? 1);
