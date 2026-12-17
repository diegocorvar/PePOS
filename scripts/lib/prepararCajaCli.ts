// CLI de `npm run sync:preparar-caja` (lo lanza scripts/preparar-caja.mjs dentro del Node de Electron).
//   npm run sync:preparar-caja -- --origen <pos_v5.db> --destino-dir <carpeta> --terminal <1|2|...> --serie <B|C|...> [--caja-id <id>] [--entorno staging|produccion]
import { prepararCaja } from './prepararCaja';

function leerArgs(argv: string[]): Record<string, string> {
  const a: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) throw new Error(`Argumento inesperado: ${t}`);
    const sig = argv[i + 1];
    if (sig === undefined || sig.startsWith('--')) throw new Error(`Falta el valor de ${t}`);
    a[t.slice(2)] = sig;
    i++;
  }
  return a;
}

function main(): void {
  const a = leerArgs(process.argv.slice(2));
  for (const k of ['origen', 'destino-dir', 'terminal', 'serie']) {
    if (!a[k]) throw new Error(`Falta --${k}. Uso: npm run sync:preparar-caja -- --origen <pos_v5.db> --destino-dir <carpeta> --terminal <1|2|...> --serie <B|C|...> [--caja-id <id>] [--entorno staging|produccion]`);
  }
  const entorno = a.entorno ?? 'produccion';
  if (entorno !== 'produccion' && entorno !== 'staging') throw new Error("--entorno debe ser 'produccion' o 'staging'");
  const r = prepararCaja({
    origen: a.origen,
    destinoDir: a['destino-dir'],
    terminalId: Number(a.terminal),
    serie: a.serie,
    cajaId: a['caja-id'] === undefined ? undefined : Number(a['caja-id']),
    entorno,
  });
  const correo = `caja${r.terminalId}@pepos.local`;
  console.log(`\nCarpeta lista: ${r.rutaBd.replace(/pos\.db$/, '')}`);
  console.log(`  pos.db        copia v${r.version} de la caja principal (cola vacía, cursor 0, época nueva)`);
  console.log(`  terminal.json terminal ${r.terminalId} · caja ${r.cajaId} · serie ${r.serie} · entorno ${r.entorno}`);
  if (r.pendientesDescartados || r.conflictosDescartados || r.borradoresDescartados) {
    console.log(`  Descartado en la copia: ${r.pendientesDescartados} cambio(s) sin subir · ${r.conflictosDescartados} conflicto(s) · ${r.borradoresDescartados} ticket(s) abierto(s)`);
  }
  for (const w of r.advertencias) console.log(`\n⚠ ${w}`);
  console.log(`\nSiguientes pasos en la PC de esta caja (con PePOS CERRADO):`);
  console.log(`  1. Copia pos.db y terminal.json a  %APPDATA%\\PePOS\\   (si ya hay un pos.db, guárdalo aparte antes).`);
  console.log(`  2. NO copies sync.json, sync-sesion.bin ni respaldos de la caja principal.`);
  console.log(`  3. Abre PePOS → Configuración → Sincronización: URL y llave publicable de la nube, correo ${correo}, y pulsa Conectar.`);
  console.log(`  4. Abre turno: esta PC vende en la serie ${r.serie} (folios ${r.serie}-1, ${r.serie}-2…) y en su propia caja ${r.cajaId}.`);
}

try {
  main();
} catch (e) {
  console.error(`\nError: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}
