// =====================================================================
// Identidad de ESTA PC: userData/terminal.json = { terminal_id, caja_id, serie, entorno }.
//
// Vive FUERA de pos.db a proposito: restaurar un respaldo (aunque sea de otra caja) o copiar la base nunca puede
// cambiar quien es esta PC. Sin rol: lo que cada usuario puede hacer lo deciden SOLO sus permisos de cuenta.
//   terminal_id  0..8191; con el se numeran los ids (terminal_id * 2^40 + n). La primera PC es la 0.
//   caja_id      caja (tabla cajas) de esta PC: su turno, su cajon, su corte.
//   serie        serie de folios ('A', 'B', ...): el folio es consecutivo por serie ('A-94207').
//   entorno      'produccion' | 'staging': que proyecto de la nube usara la sincronizacion (ver configSync.ts).
// =====================================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sql } from '../db/connection';
import { fijarIdentidad, type IdentidadTerminal } from '../db/identidad';
import { esSerieValida, esTerminalValida } from '../../src/utils/idsGlobales';

export type EntornoSync = 'produccion' | 'staging';
export const ENTORNOS: readonly EntornoSync[] = ['produccion', 'staging'];

export interface DatosTerminal {
  terminal_id: number;
  caja_id: number;
  serie: string;
  entorno: EntornoSync;
}

export interface EstadoTerminal {
  identidad: IdentidadTerminal | null;
  entorno: EntornoSync;
  /** Por que no hay identidad (mensaje para el cajero); null si todo esta bien */
  error: string | null;
  ruta: string;
}

const NOMBRE_ARCHIVO = 'terminal.json';

let estado: EstadoTerminal = { identidad: null, entorno: 'produccion', error: 'Identidad de terminal sin cargar', ruta: '' };

export function rutaTerminal(carpetaUsuario: string): string {
  return path.join(carpetaUsuario, NOMBRE_ARCHIVO);
}

export function estadoTerminal(): EstadoTerminal {
  return estado;
}

/** Valida el contenido de terminal.json. Lanza Error con un mensaje claro si algo no cuadra. */
export function validarDatosTerminal(crudo: unknown): DatosTerminal {
  if (typeof crudo !== 'object' || crudo === null || Array.isArray(crudo)) throw new Error('el archivo debe ser un objeto JSON');
  const o = crudo as Record<string, unknown>;
  if (!esTerminalValida(o.terminal_id)) throw new Error('terminal_id debe ser un entero de 0 a 8191');
  if (typeof o.caja_id !== 'number' || !Number.isSafeInteger(o.caja_id) || o.caja_id < 1) throw new Error('caja_id debe ser un entero positivo');
  if (!esSerieValida(o.serie)) throw new Error('serie debe ser de 1 a 3 caracteres (letras mayusculas o digitos), empezando por letra');
  const entorno = o.entorno === undefined ? 'produccion' : o.entorno;
  if (!ENTORNOS.includes(entorno as EntornoSync)) throw new Error("entorno debe ser 'produccion' o 'staging'");
  return { terminal_id: o.terminal_id, caja_id: o.caja_id, serie: o.serie, entorno: entorno as EntornoSync };
}

function escribirAtomico(ruta: string, datos: DatosTerminal): void {
  fs.mkdirSync(path.dirname(ruta), { recursive: true });
  const temporal = `${ruta}.tmp`;
  fs.writeFileSync(temporal, JSON.stringify(datos, null, 2), 'utf8');
  fs.renameSync(temporal, ruta);
}

/**
 * Primera PC de una instalacion existente (sin terminal.json): se inicializa como terminal 0 / serie 'A' con la
 * unica caja activa (o la que coincide con el nombre de la PC). Con varias cajas y sin coincidencia no se adivina.
 */
function inicializarPrimeraPc(ruta: string): DatosTerminal {
  const activas = sql('SELECT id, nombre_pc FROM cajas WHERE activo = 1 ORDER BY id').all() as { id: number; nombre_pc: string | null }[];
  const caja = activas.length === 1 ? activas[0] : activas.find((c) => c.nombre_pc === os.hostname());
  if (!caja) throw new Error('hay varias cajas activas y ninguna corresponde a esta PC');
  const datos: DatosTerminal = { terminal_id: 0, caja_id: caja.id, serie: 'A', entorno: 'produccion' };
  escribirAtomico(ruta, datos);
  return datos;
}

/**
 * Lee (o inicializa) la identidad, comprueba que la caja exista y la fija para la capa de datos. Nunca lanza: si
 * algo falla, `error` dice que hacer y la sesion no se podra iniciar (no hay respaldo silencioso a "la primera caja").
 * La base debe estar abierta.
 */
export function cargarIdentidadTerminal(carpetaUsuario: string): EstadoTerminal {
  const ruta = rutaTerminal(carpetaUsuario);
  const falla = (detalle: string): EstadoTerminal => {
    fijarIdentidad(null);
    estado = {
      identidad: null,
      entorno: 'produccion',
      error: `Esta PC no tiene una identidad de terminal valida (${detalle}). Revisa el archivo «${ruta}».`,
      ruta,
    };
    return estado;
  };

  let datos: DatosTerminal;
  try {
    if (!fs.existsSync(ruta)) datos = inicializarPrimeraPc(ruta);
    else datos = validarDatosTerminal(JSON.parse(fs.readFileSync(ruta, 'utf8')));
  } catch (error) {
    return falla(error instanceof Error ? error.message : String(error));
  }

  const caja = sql('SELECT id FROM cajas WHERE id = ? AND activo = 1').get(datos.caja_id);
  if (!caja) return falla(`la caja ${datos.caja_id} no existe o esta inactiva`);

  const identidad: IdentidadTerminal = { terminalId: datos.terminal_id, cajaId: datos.caja_id, serie: datos.serie };
  fijarIdentidad(identidad);
  estado = { identidad, entorno: datos.entorno, error: null, ruta };
  return estado;
}
