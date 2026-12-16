// Falla el empaquetado si falta la base migrada que se incluye como semilla.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ruta = path.join(raiz, 'data', 'pos_eleventa.db');

if (!fs.existsSync(ruta)) {
  console.error(`\nFalta la base semilla: ${ruta}\nGenerala con el ETL (etl/, ver README) antes de ejecutar build:win.\n`);
  process.exit(1);
}
for (const sufijo of ['-wal', '-shm']) {
  if (fs.existsSync(ruta + sufijo)) {
    console.error(`\nLa base semilla tiene un archivo ${sufijo} pendiente: cierra el proceso que la usa y vuelve a intentar.\n`);
    process.exit(1);
  }
}
const mb = (fs.statSync(ruta).size / 1024 / 1024).toFixed(1);
console.log(`Semilla verificada: data/pos_eleventa.db (${mb} MB)`);
