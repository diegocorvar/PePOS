// Prueba REAL de corte compartido y promociones contra pepos-staging. Empaqueta scripts/lib/stagingCorte.ts y lo corre en el Node
// embebido de Electron. Requiere .env.staging.local (PEPOS_ENTORNO_PRUEBAS=staging) y la nube de staging VACIA: siembra una
// base demo nueva, prueba y la vuelve a vaciar. Uso: npm run test:staging:corte
import { build } from 'esbuild';
import electron from 'electron';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const salida = path.join(raiz, 'dist-test', 'staging-corte', 'stagingCorte.cjs');
fs.mkdirSync(path.dirname(salida), { recursive: true });
await build({
  entryPoints: [path.join(raiz, 'scripts', 'lib', 'stagingCorte.ts')],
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
