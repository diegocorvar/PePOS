// =====================================================================
// payload_hash: huella de un evento, IDENTICA a la que calcula el servidor (supabase/migrations/0003, `_hash`):
//   sha256( _canon(jsonb)::text )  con
//     * llaves de objeto ordenadas como jsonb (primero por longitud en bytes, luego byte a byte),
//     * arreglos ordenados por el texto de cada elemento (`order by c::text`), y
//     * el formato de texto de jsonb: separadores ", " y ": ", sin espacios sobrantes.
// Lo comparten el script de carga inicial (scripts/seed-supabase.mjs) y el worker de subida, para que reenviar
// lo que ya existe en la nube sea un `duplicado_ok` y nunca un falso `id_duplicado_hash_distinto`.
// Solo usa node:crypto: sirve en main, en las pruebas y en los scripts.
// =====================================================================
import { createHash } from 'node:crypto';

export type Json = null | boolean | number | string | Json[] | { [clave: string]: Json };

/** Numero como lo imprime jsonb (numeric): sin notacion cientifica. */
function numeroComoJsonb(n: number): string {
  if (!Number.isFinite(n)) throw new Error('payload_hash: un numero no finito no es JSON');
  const texto = String(n);
  if (!/e/i.test(texto)) return texto;
  const [mantisa, exp] = texto.toLowerCase().split('e');
  const negativo = mantisa.startsWith('-');
  const [entera, decimal = ''] = mantisa.replace('-', '').split('.');
  const digitos = entera + decimal;
  const punto = entera.length + Number(exp);
  let r: string;
  if (punto <= 0) r = `0.${'0'.repeat(-punto)}${digitos}`;
  else if (punto >= digitos.length) r = digitos + '0'.repeat(punto - digitos.length);
  else r = `${digitos.slice(0, punto)}.${digitos.slice(punto)}`;
  return (negativo ? '-' : '') + r;
}

function compararLlaves(a: string, b: string): number {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length - bb.length || Buffer.compare(ba, bb);
}

/** Compara como `text` con collation "C" (byte a byte en UTF-8). */
function compararTextoC(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/** Equivalente a `_canon(p)::text`: el texto canonico de un valor JSON. */
export function textoCanonico(valor: unknown): string {
  if (valor === null || valor === undefined) return 'null';
  switch (typeof valor) {
    case 'boolean':
      return valor ? 'true' : 'false';
    case 'number':
      return numeroComoJsonb(valor);
    case 'bigint':
      return valor.toString();
    case 'string':
      return JSON.stringify(valor);
    case 'object': {
      if (Array.isArray(valor)) {
        const partes = valor.map(textoCanonico).sort(compararTextoC);
        return `[${partes.join(', ')}]`;
      }
      const objeto = valor as Record<string, unknown>;
      // jsonb descarta las llaves con valor `undefined` igual que JSON.stringify
      const llaves = Object.keys(objeto).filter((k) => objeto[k] !== undefined).sort(compararLlaves);
      return `{${llaves.map((k) => `${JSON.stringify(k)}: ${textoCanonico(objeto[k])}`).join(', ')}}`;
    }
    default:
      throw new Error(`payload_hash: tipo no serializable (${typeof valor})`);
  }
}

/** sha256 hexadecimal del texto canonico: lo mismo que `_hash(p_jsonb)` en Postgres. */
export function hashPayload(valor: unknown): string {
  return createHash('sha256').update(textoCanonico(valor), 'utf8').digest('hex');
}

/**
 * Huella interna del worker (no viaja al servidor): sirve para saber si una fila cambio mientras su lote
 * estaba en vuelo. Es el mismo calculo, aplicado al evento completo que se mando.
 */
export function huellaEvento(evento: unknown): string {
  return hashPayload(evento);
}
