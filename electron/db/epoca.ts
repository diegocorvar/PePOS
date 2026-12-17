// Epoca de sincronizacion de una base: cambia cada vez que se restaura un respaldo. El servidor la usa para
// saber que los contadores de ids y el cursor de esta caja pudieron retroceder (ver sync_estado).
import Database from 'better-sqlite3';

/**
 * Rota `sync_estado.epoca` de un archivo .db que NO esta abierto por la aplicacion (el candidato de una
 * restauracion). Tambien deja `aplicando = 0` por si el respaldo se hizo en medio de una aplicacion de cambios.
 * Un respaldo anterior a v5 no tiene sync_estado: la migracion le creara una epoca nueva al abrirlo.
 * Devuelve la epoca nueva, o null si la base aun no la tiene.
 */
export function rotarEpocaEnArchivo(ruta: string): string | null {
  const db = new Database(ruta, { fileMustExist: true });
  try {
    const hay = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sync_estado'").pluck().get();
    if (!hay) return null;
    db.prepare("UPDATE sync_estado SET epoca = lower(hex(randomblob(8))), aplicando = 0 WHERE id = 1").run();
    return db.prepare('SELECT epoca FROM sync_estado WHERE id = 1').pluck().get() as string;
  } finally {
    db.close();
  }
}
