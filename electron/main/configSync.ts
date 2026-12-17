// =====================================================================
// Conexion a la nube: userData/sync.json, FUERA del repositorio y de pos.db (los respaldos no la llevan).
//   { "habilitado": true, "entorno": "produccion" | "staging",
//     "url": "https://xxxx.supabase.co", "publishable_key": "sb_publishable_... (o anon key)", "correo": "caja0@..." }
// Por omision NO hay nada configurado (url y publishable_key vacios, habilitado = false): ni URLs ni llaves
// viven en el codigo. La `service_role` / `sb_secret_...` jamas debe estar en una PC de caja: si aparece
// (como llave o con rol service_role dentro de un JWT) el archivo se rechaza.
// Los tokens de sesion NO van aqui: se guardan cifrados con safeStorage (ver main/sync/almacenSesion.ts).
// La contrasena de la cuenta de la terminal nunca se guarda.
// El `entorno` de sync.json manda; el de terminal.json es solo informativo.
// =====================================================================
import fs from 'node:fs';
import path from 'node:path';
import { ENTORNOS, type EntornoSync } from './terminal';

export interface ConfigSync {
  habilitado: boolean;
  entorno: EntornoSync;
  url: string;
  publishable_key: string;
  correo: string;
}

const ARCHIVO = 'sync.json';

export const CONFIG_SYNC_VACIA: ConfigSync = { habilitado: false, entorno: 'produccion', url: '', publishable_key: '', correo: '' };

/** Decodifica el cuerpo de un JWT sin verificar la firma (solo para leer `role`, `exp`, `app_metadata`). */
export function cuerpoJwt(token: string): Record<string, unknown> | null {
  const partes = token.split('.');
  if (partes.length !== 3) return null;
  try {
    const crudo = JSON.parse(Buffer.from(partes[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    return typeof crudo === 'object' && crudo !== null ? (crudo as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Lanza si la llave es de servicio/secreta. Una PC de caja solo usa la llave publica (publishable/anon). */
export function exigirLlavePublica(llave: string): void {
  if (/^sb_secret_/i.test(llave) || /service[_-]?role/i.test(llave)) {
    throw new Error('Esa es una llave de servicio (secret / service_role): nunca debe estar en una PC de caja. Usa la publishable (anon).');
  }
  const cuerpo = cuerpoJwt(llave);
  if (cuerpo && /service[_-]?role/i.test(String(cuerpo.role ?? ''))) {
    throw new Error('Esa llave tiene rol service_role: nunca debe estar en una PC de caja. Usa la publishable (anon).');
  }
}

/**
 * Valida la estructura y devuelve la configuracion normalizada; lanza Error con el motivo.
 * Una configuracion habilitada exige url https y llave publica; una deshabilitada puede estar a medias.
 */
export function validarConfigSync(crudo: unknown): ConfigSync {
  if (typeof crudo !== 'object' || crudo === null || Array.isArray(crudo)) throw new Error('el archivo debe ser un objeto JSON');
  const o = crudo as Record<string, unknown>;
  if (/service[_-]?role|sb_secret_/i.test(JSON.stringify(crudo))) {
    throw new Error('contiene una llave service_role / secret: nunca debe estar en una PC de caja');
  }
  const cadena = (campo: string): string => {
    const v = o[campo];
    if (v === undefined || v === null) return '';
    if (typeof v !== 'string') throw new Error(`${campo} debe ser texto`);
    return v.trim();
  };
  const entorno = o.entorno === undefined ? 'produccion' : o.entorno;
  if (!ENTORNOS.includes(entorno as EntornoSync)) throw new Error("entorno debe ser 'produccion' o 'staging'");
  if (o.habilitado !== undefined && typeof o.habilitado !== 'boolean') throw new Error('habilitado debe ser verdadero o falso');
  const config: ConfigSync = {
    habilitado: o.habilitado === true,
    entorno: entorno as EntornoSync,
    url: cadena('url').replace(/\/+$/, ''),
    publishable_key: cadena('publishable_key'),
    correo: cadena('correo'),
  };
  if (config.url && !/^https:\/\/[^\s/]+$/.test(config.url)) throw new Error('url debe empezar con https:// y no llevar ruta');
  if (config.publishable_key) exigirLlavePublica(config.publishable_key);
  if (config.habilitado) {
    if (!config.url) throw new Error('falta la url de Supabase');
    if (config.publishable_key.length < 20) throw new Error('falta la publishable key (anon)');
    if (!config.correo) throw new Error('falta el correo de la terminal');
  }
  return config;
}

export function rutaConfigSync(carpetaUsuario: string): string {
  return path.join(carpetaUsuario, ARCHIVO);
}

/**
 * Lee sync.json. Sin archivo (o con el formato anterior por entornos, que nunca llego a usarse) devuelve la
 * configuracion vacia: la caja sigue funcionando sin nube. Un archivo corrupto o con una llave de servicio lanza.
 */
export function leerConfigSync(carpetaUsuario: string): ConfigSync {
  const ruta = rutaConfigSync(carpetaUsuario);
  if (!fs.existsSync(ruta)) return { ...CONFIG_SYNC_VACIA };
  const crudo = JSON.parse(fs.readFileSync(ruta, 'utf8')) as Record<string, unknown>;
  if (typeof crudo.entornos === 'object' && crudo.entornos !== null && crudo.url === undefined) return { ...CONFIG_SYNC_VACIA };
  return validarConfigSync(crudo);
}

/** Escritura atomica (archivo temporal + rename). Valida antes de escribir. */
export function guardarConfigSync(carpetaUsuario: string, config: ConfigSync): ConfigSync {
  const valida = validarConfigSync(config);
  const ruta = rutaConfigSync(carpetaUsuario);
  fs.mkdirSync(path.dirname(ruta), { recursive: true });
  const temporal = `${ruta}.tmp`;
  fs.writeFileSync(temporal, JSON.stringify(valida, null, 2), 'utf8');
  fs.renameSync(temporal, ruta);
  return valida;
}
