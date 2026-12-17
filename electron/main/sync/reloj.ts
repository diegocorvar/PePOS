// =====================================================================
// Desfase del reloj de la caja frente al servidor.
//
// Las fechas de negocio en Postgres son `timestamp` SIN zona: hora de pared de la tienda (America/Mexico_City).
// El encabezado HTTP `Date` viene en UTC. Para no confundir las 6 horas CST/UTC con un reloj mal puesto, el
// instante del servidor se convierte primero a la hora de pared de la tienda y solo entonces se compara con la
// hora de pared de la PC (lo que guardan `creado_en` & co. en SQLite).
//   desfase = pared(servidor, zona tienda) - pared(PC)   -> segundos que hay que SUMAR al reloj de la caja
// Eso es exactamente lo que espera `desfase_reloj_seg` de sync_push. Nunca bloquea ventas.
// =====================================================================
import { paredEnZona } from '../../../src/utils/format';

export const ZONA_TIENDA = 'America/Mexico_City';
/** Por encima de este desfase (en segundos) la UI avisa «Reloj desfasado». */
export const UMBRAL_DESFASE_SEG = 5 * 60;

const pad = (n: number) => String(n).padStart(2, '0');

/** Hora de pared de la PC ('YYYY-MM-DD HH:MM:SS', zona horaria del sistema), igual que `datetime('now','localtime')`. */
export function paredLocal(instanteMs: number): string {
  const d = new Date(instanteMs);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** Segundos de una hora de pared, tratada como si fuera UTC (solo sirve para restar dos paredes). */
export function segundosDePared(pared: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(pared);
  if (!m) throw new Error(`Hora de pared invalida: ${pared}`);
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) / 1000;
}

/**
 * Desfase en segundos entre la hora de pared de la PC y la del servidor (encabezado `Date`, UTC).
 * Devuelve null si el encabezado no se puede interpretar.
 */
export function desfaseRelojSeg(paredCaja: string, fechaHttp: string, zona: string = ZONA_TIENDA): number | null {
  const instante = Date.parse(fechaHttp);
  if (!Number.isFinite(instante)) return null;
  return segundosDePared(paredEnZona(instante, zona)) - segundosDePared(paredCaja);
}

/**
 * Mide el desfase de una peticion: se compara con la hora local a mitad del viaje (compensa la latencia).
 * `Date` tiene resolucion de segundos: un error de ±1 s es normal y no importa frente a un umbral de 5 min.
 */
export function medirDesfaseSeg(inicioMs: number, finMs: number, fechaHttp: string | null, zona: string = ZONA_TIENDA): number | null {
  if (!fechaHttp) return null;
  return desfaseRelojSeg(paredLocal(Math.round((inicioMs + finMs) / 2)), fechaHttp, zona);
}

export function relojDesfasado(desfaseSeg: number | null): boolean {
  return desfaseSeg !== null && Math.abs(desfaseSeg) > UMBRAL_DESFASE_SEG;
}
