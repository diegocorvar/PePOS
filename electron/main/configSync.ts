// =====================================================================
// Conexion a la nube (fase 2+): userData/sync.json, FUERA del repositorio y de pos.db (los respaldos no la llevan).
//   { "entornos": { "produccion": { "url": "https://xxxx.supabase.co", "anonKey": "..." },
//                   "staging":    { "url": "...", "anonKey": "..." } } }
// El entorno activo lo elige terminal.json (`entorno`). Aqui NUNCA hay URLs ni llaves escritas en el codigo, y la
// `service_role` jamas debe estar en una PC: si aparece, el archivo se rechaza. Todavia no hay ninguna conexion.
// =====================================================================
import fs from 'node:fs';
import path from 'node:path';
import { ENTORNOS, type EntornoSync } from './terminal';

export interface ConexionSync {
  url: string;
  anonKey: string;
}

export type ConfigSync = Partial<Record<EntornoSync, ConexionSync>>;

const ARCHIVO = 'sync.json';

/** Valida la estructura; lanza Error con el motivo. Rechaza cualquier llave que parezca de servicio. */
export function validarConfigSync(crudo: unknown): ConfigSync {
  if (typeof crudo !== 'object' || crudo === null) throw new Error('el archivo debe ser un objeto JSON');
  if (/service[_-]?role/i.test(JSON.stringify(crudo))) {
    throw new Error('contiene una llave service_role: nunca debe estar en una PC de caja');
  }
  const entornos = (crudo as { entornos?: unknown }).entornos;
  if (typeof entornos !== 'object' || entornos === null) throw new Error("falta el objeto 'entornos'");
  const resultado: ConfigSync = {};
  for (const [nombre, valor] of Object.entries(entornos)) {
    if (!ENTORNOS.includes(nombre as EntornoSync)) throw new Error(`entorno desconocido: ${nombre}`);
    const c = valor as Partial<ConexionSync> | null;
    if (typeof c?.url !== 'string' || !/^https:\/\/[^\s/]+/.test(c.url)) throw new Error(`${nombre}: url debe empezar con https://`);
    if (typeof c.anonKey !== 'string' || c.anonKey.length < 20) throw new Error(`${nombre}: falta anonKey`);
    resultado[nombre as EntornoSync] = { url: c.url.replace(/\/+$/, ''), anonKey: c.anonKey };
  }
  return resultado;
}

/** Conexion del entorno indicado, o null si no hay sync.json o no define ese entorno (la caja sigue funcionando sin nube). */
export function conexionDeEntorno(carpetaUsuario: string, entorno: EntornoSync): ConexionSync | null {
  const ruta = path.join(carpetaUsuario, ARCHIVO);
  if (!fs.existsSync(ruta)) return null;
  return validarConfigSync(JSON.parse(fs.readFileSync(ruta, 'utf8')))[entorno] ?? null;
}
