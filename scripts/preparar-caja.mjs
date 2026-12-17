// Lanzador de `npm run sync:preparar-caja` (Fase 4): empaqueta scripts/lib/prepararCajaCli.ts y lo ejecuta en el Node
// embebido de Electron (better-sqlite3 esta compilado para su ABI). La logica vive en scripts/lib/prepararCaja.ts.
//   npm run sync:preparar-caja -- --origen <pos_v5.db> --destino-dir <carpeta> --terminal <1|2|...> --serie <B|C|...> [--caja-id <id>]
import { build } from 'esbuild';
import electron from 'electron';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const salida = path.join(raiz, 'dist-test', 'preparar-caja', 'prepararCajaCli.cjs');
fs.mkdirSync(path.dirname(salida), { recursive: true });
await build({
  entryPoints: [path.join(raiz, 'scripts', 'lib', 'prepararCajaCli.ts')],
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
