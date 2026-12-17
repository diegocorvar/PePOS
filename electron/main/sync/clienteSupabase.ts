// =====================================================================
// Cliente HTTP minimo para Supabase con `fetch` nativo (sin supabase-js: 0 dependencias nuevas).
// Auth (GoTrue) y RPC (PostgREST). Cada peticion lleva tiempo limite y se cancela con la senal global del
// motor: cerrar PePOS nunca espera a la red.
// =====================================================================
import { cuerpoJwt } from '../configSync';

/** Tiempo limite por peticion: pensado para un adaptador Wi-Fi lento (RTL8188EU) */
export const TIMEOUT_MS = 15_000;

export type FetchFn = typeof fetch;

export interface RespuestaHttp {
  status: number;
  json: unknown;
  /** Encabezado HTTP `Date` (UTC), para medir el desfase del reloj */
  fechaServidor: string | null;
  /** Instantes locales (ms) de salida y llegada, para compensar la latencia */
  inicioMs: number;
  finMs: number;
}

/** Falla de transporte (sin red, DNS, tiempo agotado, cancelada): no hubo respuesta HTTP. */
export class ErrorRed extends Error {
  constructor(
    mensaje: string,
    readonly motivo: 'red' | 'timeout' | 'cancelado',
  ) {
    super(mensaje);
    this.name = 'ErrorRed';
  }
}

export interface OpcionesPeticion {
  metodo?: 'GET' | 'POST';
  encabezados?: Record<string, string>;
  cuerpo?: unknown;
  timeoutMs?: number;
  /** Cancelacion externa (cierre de la app, «cerrar sesion») */
  senal?: AbortSignal;
  fetchFn?: FetchFn;
  ahoraMs?: () => number;
}

export async function pedir(url: string, o: OpcionesPeticion = {}): Promise<RespuestaHttp> {
  const ahora = o.ahoraMs ?? Date.now;
  const limite = AbortSignal.timeout(o.timeoutMs ?? TIMEOUT_MS);
  const senal = o.senal ? AbortSignal.any([limite, o.senal]) : limite;
  const inicioMs = ahora();
  try {
    const r = await (o.fetchFn ?? fetch)(url, {
      method: o.metodo ?? 'POST',
      headers: { 'Content-Type': 'application/json', ...o.encabezados },
      body: o.cuerpo === undefined ? undefined : JSON.stringify(o.cuerpo),
      signal: senal,
    });
    const texto = await r.text();
    let json: unknown = null;
    try {
      json = texto ? JSON.parse(texto) : null;
    } catch {
      json = texto;
    }
    return { status: r.status, json, fechaServidor: r.headers.get('date'), inicioMs, finMs: ahora() };
  } catch (error) {
    if (o.senal?.aborted) throw new ErrorRed('Operacion cancelada', 'cancelado');
    if (limite.aborted) throw new ErrorRed('El servidor no respondio a tiempo', 'timeout');
    throw new ErrorRed(error instanceof Error ? `Sin conexion (${error.message})` : 'Sin conexion', 'red');
  }
}

/** Mensaje legible de una respuesta de error de GoTrue / PostgREST */
export function mensajeDeError(r: RespuestaHttp): string {
  const j = r.json as Record<string, unknown> | string | null;
  if (typeof j === 'string' && j) return j.slice(0, 200);
  if (j && typeof j === 'object') {
    const m = j.error_description ?? j.msg ?? j.message ?? j.error ?? j.hint;
    if (typeof m === 'string' && m) return m.slice(0, 200);
  }
  return `HTTP ${r.status}`;
}

export interface TokensAuth {
  access_token: string;
  refresh_token: string;
  /** Epoch en segundos */
  expira_en: number;
  /** `app_metadata.terminal_id` del JWT, o null si no lo trae */
  terminal_id: number | null;
}

/** Lee del JWT lo que importa (`exp`, `app_metadata.terminal_id`). No verifica la firma: lo hace el servidor. */
export function datosDeAccessToken(token: string): { exp: number; terminalId: number | null } {
  const c = cuerpoJwt(token);
  if (!c) throw new Error('El servidor devolvio un token ilegible');
  const meta = (c.app_metadata ?? {}) as Record<string, unknown>;
  const t = meta.terminal_id;
  const terminalId = typeof t === 'number' && Number.isInteger(t) ? t : typeof t === 'string' && /^\d{1,4}$/.test(t) ? Number(t) : null;
  return { exp: typeof c.exp === 'number' ? c.exp : 0, terminalId };
}

export function tokensDeRespuesta(json: unknown, ahoraSeg: number): TokensAuth {
  const j = (json ?? {}) as Record<string, unknown>;
  const access = j.access_token;
  const refresh = j.refresh_token;
  if (typeof access !== 'string' || typeof refresh !== 'string') throw new Error('Respuesta de autenticacion incompleta');
  const { exp, terminalId } = datosDeAccessToken(access);
  const expiraIn = typeof j.expires_in === 'number' ? ahoraSeg + j.expires_in : 0;
  return { access_token: access, refresh_token: refresh, expira_en: exp || expiraIn, terminal_id: terminalId };
}
