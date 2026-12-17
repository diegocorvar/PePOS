// Textos y tonos del indicador de sincronizacion (barra superior) y de Configuración → Sincronización.
import type { ResumenSync } from '../types/pos';
import { fechaDesdeSqlite, formatoCantidad } from './format';

/** «hace 3 min», «hace 2 h», «hace 4 d»; null si no hay fecha */
export function haceTexto(fechaSqlite: string | null, ahora: Date = new Date()): string | null {
  if (!fechaSqlite) return null;
  const f = fechaDesdeSqlite(fechaSqlite);
  if (Number.isNaN(f.getTime())) return null;
  const min = Math.max(0, Math.floor((ahora.getTime() - f.getTime()) / 60_000));
  if (min < 1) return 'hace unos segundos';
  if (min < 60) return `hace ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `hace ${h} h`;
  return `hace ${Math.floor(h / 24)} d`;
}

export type TonoSync = 'neutro' | 'ok' | 'aviso' | 'error';

export interface PresentacionSync {
  tono: TonoSync;
  /** Texto del cursor (title) y de lectores de pantalla */
  texto: string;
  /** Cantidad corta junto al icono (pendientes o conflictos); null si no hay */
  insignia: string | null;
  icono: 'nube' | 'nube-ok' | 'nube-subiendo' | 'nube-apagada' | 'nube-alerta';
}

const plural = (n: number, uno: string, varios: string) => `${formatoCantidad(n)} ${n === 1 ? uno : varios}`;

/** Que muestra el indicador segun el estado; el orden de las ramas es la prioridad de los avisos. */
export function presentarSync(r: ResumenSync, ahora: Date = new Date()): PresentacionSync {
  if (!r.habilitado) return { tono: 'neutro', texto: 'Sincronización desactivada', insignia: null, icono: 'nube-apagada' };
  const pend = r.pendientes > 0 ? plural(r.pendientes, 'pendiente', 'pendientes') : null;
  const reloj = r.relojDesfasado ? ' · Reloj desfasado: revisa la hora de esta PC' : '';
  if (r.fase === 'bloqueado') {
    return { tono: 'error', texto: `Error de sync: ${r.mensaje ?? 'sincronización detenida'}${pend ? ` · ${pend}` : ''}${reloj}`, insignia: r.pendientes > 0 ? String(r.pendientes) : null, icono: 'nube-alerta' };
  }
  if (r.errores > 0 || r.fase === 'error') {
    return { tono: 'error', texto: `Error de sync: ${plural(r.errores, 'registro rechazado', 'registros rechazados')}${reloj}`, insignia: r.errores > 0 ? String(r.errores) : null, icono: 'nube-alerta' };
  }
  if (r.fase === 'sin_sesion') {
    return { tono: 'aviso', texto: `Sin sesión en la nube${pend ? ` · ${pend}` : ''}${reloj}`, insignia: r.pendientes > 0 ? String(r.pendientes) : null, icono: 'nube-alerta' };
  }
  if (r.fase === 'sin_red') {
    return { tono: 'aviso', texto: `Sin internet${pend ? ` · ${pend}` : ''}${reloj}`, insignia: r.pendientes > 0 ? String(r.pendientes) : null, icono: 'nube-apagada' };
  }
  if (r.conflictos > 0) {
    return { tono: 'aviso', texto: `${plural(r.conflictos, 'conflicto', 'conflictos')} por revisar${reloj}`, insignia: String(r.conflictos), icono: 'nube-alerta' };
  }
  if (r.relojDesfasado) return { tono: 'aviso', texto: 'Reloj desfasado: revisa la hora de esta PC', insignia: null, icono: 'nube-alerta' };
  if (r.fase === 'sincronizando') return { tono: 'ok', texto: `Sincronizando${pend ? ` · ${pend}` : ''}`, insignia: null, icono: 'nube-subiendo' };
  const hace = haceTexto(r.ultimoOk, ahora);
  if (pend) return { tono: 'ok', texto: `${pend} por subir`, insignia: String(r.pendientes), icono: 'nube' };
  return { tono: 'ok', texto: hace ? `Sincronizado ${hace}` : 'Sincronizado', insignia: null, icono: 'nube-ok' };
}

/**
 * Texto completo del cursor del indicador: ultimo envio, ultima bajada, pendientes, conflictos y reloj.
 * Una linea por dato (el `title` de un boton admite saltos de linea).
 */
export function detalleSync(r: ResumenSync, ahora: Date = new Date()): string {
  const p = presentarSync(r, ahora);
  if (!r.habilitado) return p.texto;
  const lineas = [p.texto];
  lineas.push(`Último envío: ${haceTexto(r.ultimoOk, ahora) ?? 'nunca'}`);
  lineas.push(`Última bajada: ${haceTexto(r.ultimoPull, ahora) ?? 'nunca'}`);
  lineas.push(`Pendientes por subir: ${formatoCantidad(r.pendientes)}`);
  lineas.push(`Conflictos sin revisar: ${formatoCantidad(r.conflictos + r.errores)}`);
  if (r.desfaseSeg !== null) lineas.push(`Reloj frente al servidor: ${r.desfaseSeg >= 0 ? '+' : '−'}${formatoCantidad(Math.abs(r.desfaseSeg))} s${r.relojDesfasado ? ' (desfasado)' : ''}`);
  if (r.aviso) lineas.push('Aviso: contadores o folios adelantados (ver Configuración → Sincronización)');
  return lineas.join('\n');
}
