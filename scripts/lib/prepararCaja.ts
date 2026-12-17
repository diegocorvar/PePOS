// =====================================================================
// Prepara la carpeta de una caja SECUNDARIA (caja1, caja2…) a partir de una copia v5+ de la caja principal.
//
//   - pos.db  : copia consistente (`VACUUM INTO`, nunca `-wal`/`-shm`) del origen, que se abre SOLO LECTURA.
//   - En la copia: cola de subida vacia (`sync_pendiente`), sin conflictos ajenos, contadores de ids de la caja
//     principal fuera, epoca nueva, borradores de ticket de la otra PC fuera, y la fila de `cajas` de esta terminal.
//   - El cursor `ultimo_seq` se pone en 0 a proposito (ver abajo): es idempotente y no depende de que el origen
//     estuviera al dia con la nube.
//   - terminal.json con { terminal_id, caja_id, serie, entorno }. NO se crea sync.json ni sesion cifrada: la cuenta de
//     la nube se configura en esa PC (Configuracion > Sincronizacion).
//
// Por que cursor 0: la carga inicial (fase 3) no entra en sync_log, asi que desde 0 solo se bajan los eventos que las
// cajas han subido desde entonces. Todo lo que ya viene dentro de la copia se aplica como «ya existe» (los eventos
// inmutables se ignoran, el catalogo se vuelve a escribir igual) y la existencia converge sola al snapshot de la nube.
// Conservar el cursor del origen dejaria a la nueva caja sin lo que el origen aun no habia bajado.
// =====================================================================
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { esSerieValida, esTerminalValida } from '../../src/utils/idsGlobales';

export interface OpcionesPrepararCaja {
  origen: string;
  destinoDir: string;
  terminalId: number;
  serie: string;
  cajaId?: number;
  entorno?: 'produccion' | 'staging';
}

export interface ResultadoPrepararCaja {
  rutaBd: string;
  rutaTerminal: string;
  terminalId: number;
  cajaId: number;
  serie: string;
  entorno: string;
  /** Entradas que tenia la cola del ORIGEN (se descartaron en la copia: esa PC las sigue subiendo ella) */
  pendientesDescartados: number;
  conflictosDescartados: number;
  borradoresDescartados: number;
  version: number;
  advertencias: string[];
}

export function prepararCaja(o: OpcionesPrepararCaja): ResultadoPrepararCaja {
  if (!esTerminalValida(o.terminalId)) throw new Error('--terminal debe ser un entero de 0 a 8191');
  if (o.terminalId === 0) throw new Error('La terminal 0 es la caja principal (la que ya tiene la base): una caja secundaria usa --terminal 1, 2…');
  if (!esSerieValida(o.serie)) throw new Error('--serie debe ser de 1 a 3 caracteres (letras mayusculas o digitos), empezando por letra: B, C…');
  const cajaId = o.cajaId ?? o.terminalId + 1;
  if (!Number.isSafeInteger(cajaId) || cajaId < 1) throw new Error('--caja-id debe ser un entero positivo');
  const entorno = o.entorno ?? 'produccion';

  const origen = path.resolve(o.origen);
  const carpeta = path.resolve(o.destinoDir);
  if (!fs.existsSync(origen)) throw new Error(`No existe la base de origen: ${origen}`);
  const rutaBd = path.join(carpeta, 'pos.db');
  const rutaTerminal = path.join(carpeta, 'terminal.json');
  if (path.resolve(rutaBd) === origen) throw new Error('El destino no puede ser el origen');
  if (fs.existsSync(rutaBd) || fs.existsSync(rutaTerminal)) throw new Error(`Ya existe pos.db o terminal.json en ${carpeta}: no se sobrescribe`);
  fs.mkdirSync(carpeta, { recursive: true });

  const advertencias: string[] = [];
  // 1) Copia consistente. El origen se abre solo lectura: `VACUUM INTO` no escribe en el.
  const src = new Database(origen, { readonly: true, fileMustExist: true });
  let pendientes = 0;
  try {
    const v = src.pragma('user_version', { simple: true }) as number;
    if (v < 5) throw new Error(`La base de origen es del esquema v${v}; se necesita v5 o posterior. Migra primero una copia con: npm run sync:preparar-copia -- --origen <pos.db> --destino <copia.db>`);
    pendientes = src.prepare('SELECT COUNT(*) FROM sync_pendiente').pluck().get() as number;
    src.prepare('VACUUM INTO ?').run(rutaBd);
  } finally {
    src.close();
  }
  if (pendientes > 0) {
    advertencias.push(
      `El origen tenia ${pendientes} cambio(s) sin subir a la nube. En la copia se descartaron (esa PC los seguira subiendo); para una copia limpia, sincroniza la caja principal (cola en 0) y vuelve a generar la carpeta.`,
    );
  }

  // 2) Ajustes de la copia (sin `-wal`/`-shm` del origen: VACUUM INTO deja un archivo unico)
  const db = new Database(rutaBd, { fileMustExist: true });
  let conflictos = 0;
  let borradores = 0;
  let version = 0;
  try {
    db.pragma('foreign_keys = ON');
    version = db.pragma('user_version', { simple: true }) as number;
    db.transaction(() => {
      db.prepare('DELETE FROM sync_pendiente').run();
      conflictos = (db.prepare('SELECT COUNT(*) FROM sync_conflictos').pluck().get() as number) ?? 0;
      db.prepare('DELETE FROM sync_conflictos').run();
      db.prepare('DELETE FROM sync_contadores').run(); // eran de la terminal 0: esta caja numera dentro de su propio rango
      // Borradores y tickets en espera de la otra PC: no son de esta caja
      borradores = (db.prepare("SELECT COUNT(*) FROM tickets WHERE estado = 'abierto'").pluck().get() as number) ?? 0;
      db.prepare("DELETE FROM tickets WHERE estado = 'abierto'").run();
      const columnas = (db.pragma('table_info(sync_estado)') as { name: string }[]).map((c) => c.name);
      const extra = ['ultimo_pull = NULL', 'ultimo_pull_cambios = 0', 'bajados_total = 0', 'aviso = NULL'].filter((x) => columnas.includes(x.split(' ')[0]));
      db.prepare(
        `UPDATE sync_estado SET ultimo_seq = 0, aplicando = 0, epoca = lower(hex(randomblob(8))), ultimo_ok = NULL${extra.length ? ', ' + extra.join(', ') : ''} WHERE id = 1`,
      ).run();
      // La caja de esta terminal (cada PC tiene su propia fila: su turno, su cajon, su corte)
      const caja = db.prepare('SELECT id FROM cajas WHERE id = ?').get(cajaId);
      if (!caja) {
        let nombre = `Caja ${cajaId}`;
        if (db.prepare('SELECT 1 FROM cajas WHERE nombre = ?').get(nombre)) nombre = `Caja ${cajaId} (serie ${o.serie})`;
        db.prepare('INSERT INTO cajas (id, nombre, nombre_pc, activo) VALUES (?, ?, NULL, 1)').run(cajaId, nombre);
      } else {
        db.prepare('UPDATE cajas SET activo = 1, nombre_pc = NULL WHERE id = ?').run(cajaId);
      }
      // Solo se limpia el nombre de la PC de ESTA caja; el de las demas cajas queda como lo tenia el origen
    })();
    const fallas = db.pragma('foreign_key_check') as unknown[];
    if (fallas.length > 0) throw new Error(`La copia quedo con ${fallas.length} referencia(s) rotas; no se usa`);
    const ok = db.pragma('integrity_check', { simple: true });
    if (ok !== 'ok') throw new Error(`La copia no pasa integrity_check: ${String(ok)}`);
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.pragma('journal_mode = DELETE'); // un solo archivo: nada de -wal/-shm que copiar por error
  } catch (error) {
    db.close();
    fs.rmSync(rutaBd, { force: true });
    throw error;
  }
  db.close();
  for (const sufijo of ['-wal', '-shm']) fs.rmSync(rutaBd + sufijo, { force: true });

  // 3) Identidad de esta PC
  const terminal = { terminal_id: o.terminalId, caja_id: cajaId, serie: o.serie, entorno };
  fs.writeFileSync(rutaTerminal, JSON.stringify(terminal, null, 2), 'utf8');

  return {
    rutaBd,
    rutaTerminal,
    terminalId: o.terminalId,
    cajaId,
    serie: o.serie,
    entorno,
    pendientesDescartados: pendientes,
    conflictosDescartados: conflictos,
    borradoresDescartados: borradores,
    version,
    advertencias,
  };
}
