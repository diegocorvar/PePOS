// =====================================================================
// Motor de SOLO SUBIDA (Fase 3): empuja la cola local `sync_pendiente` a Supabase con `sync_push`.
// Nunca baja ni aplica cambios de la nube sobre pos.db (eso es la Fase 4).
//
//  * Un ciclo vacia la cola en lotes de <= 50 eventos, cediendo el event loop (setImmediate) entre lotes.
//  * Disparadores: 3-5 s despues de un cambio (rafagas agrupadas), cada 30 s con actividad o 120 s en reposo,
//    y al volver la red. No corre mientras hay un cobro abierto.
//  * Red caida / 429 / 5xx / tiempo agotado: backoff exponencial con jitter (5 s -> 5 min). Lo pendiente no se pierde.
//  * Error de un registro: se queda en la cola, se avisa y se pausa 10 min. `id_duplicado_hash_distinto` bloquea
//    toda la sincronizacion hasta que el administrador la reintente.
//  * Cerrar PePOS cancela cualquier peticion en vuelo al instante (`detener()`); nunca se espera a la red.
//  * El desfase del reloj se mide con el encabezado `Date` de cada respuesta (ver reloj.ts) y viaja en el lote.
//  * La existencia en la nube (`sync_uso_espacio`) se consulta al conectar, al abrir Ajustes y a lo mas 1 vez al dia.
// =====================================================================
import type Database from 'better-sqlite3';
import type { ConfigSync } from '../configSync';
import type { IdentidadTerminal } from '../../db/identidad';
import { ErrorSesion, type SesionSync } from './authSync';
import { ErrorRed, mensajeDeError, pedir, type FetchFn, type RespuestaHttp } from './clienteSupabase';
import { armarLote, claveItem, aplicarResultados, contarPendientes, type ResultadoEvento } from './armarLote';
import { medirDesfaseSeg, paredLocal, relojDesfasado } from './reloj';

type DB = Database.Database;

export type FaseSync = 'desactivado' | 'sin_sesion' | 'al_dia' | 'sincronizando' | 'sin_red' | 'error' | 'bloqueado';

export interface UsoNube {
  dbBytes: number;
  limiteBytes: number;
  porcentaje: number;
  alerta70: boolean;
  consultadoEn: number;
}

export interface ConflictoLocal {
  id: number;
  tabla: string;
  filaId: number | null;
  tipo: string;
  detalle: string | null;
  creadoEn: string;
  esError: boolean;
}

/** Lo que ve la interfaz (el indicador de la barra y Configuración → Sincronización). */
export interface EstadoSync {
  habilitado: boolean;
  configurado: boolean;
  tieneSesion: boolean;
  entorno: string;
  url: string;
  correo: string;
  terminal: { terminalId: number; cajaId: number; serie: string } | null;
  fase: FaseSync;
  /** Mensaje legible del ultimo problema (null si todo va bien) */
  mensaje: string | null;
  pendientes: number;
  conflictos: ConflictoLocal[];
  errores: number;
  ultimoOk: string | null;
  desfaseSeg: number | null;
  relojDesfasado: boolean;
  proximoIntentoEnSeg: number | null;
  uso: UsoNube | null;
}

export interface DepsMotor {
  db: () => DB;
  config: () => ConfigSync;
  sesion: () => SesionSync | null;
  identidad: () => IdentidadTerminal | null;
  /** false = sin red conocida (Electron `net.isOnline()`); evita esperar un timeout */
  enLinea?: () => boolean;
  fetchFn?: FetchFn;
  ahoraMs?: () => number;
  aleatorio?: () => number;
  /** Se llama cuando cambia algo visible (la UI se refresca) */
  alCambiar?: () => void;
}

const ESPERA_CAMBIO_MS = 4000;
const REVISION_ACTIVA_MS = 30_000;
const REVISION_REPOSO_MS = 120_000;
const ACTIVIDAD_RECIENTE_MS = 5 * 60_000;
const PAUSA_ERROR_MS = 10 * 60_000;
const USO_CADA_MS = 24 * 3600_000;
export const BACKOFF_MIN_MS = 5000;
export const BACKOFF_MAX_MS = 5 * 60_000;

/** Espera antes del intento n (1, 2, 3...): 5 s, 10 s, 20 s... hasta 5 min, con jitter de ±25 %. */
export function esperaBackoffMs(intento: number, aleatorio: () => number = Math.random): number {
  const base = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** Math.max(0, intento - 1));
  const jitter = 0.75 + aleatorio() * 0.5;
  return Math.min(BACKOFF_MAX_MS, Math.max(BACKOFF_MIN_MS, Math.round(base * jitter)));
}

export class MotorSync {
  private fase: FaseSync = 'desactivado';
  private mensaje: string | null = null;
  private corriendo = false;
  private bloqueo: string | null = null;
  private intentosFallidos = 0;
  private proximoIntentoMs: number | null = null;
  private desfaseSeg: number | null = null;
  private uso: UsoNube | null = null;
  private pausadas = new Map<string, number>();
  private cobroAbierto = false;
  private ultimaActividadMs = 0;
  private abortador = new AbortController();
  private timerCiclo: ReturnType<typeof setTimeout> | null = null;
  private timerCambio: ReturnType<typeof setTimeout> | null = null;
  private activo = false;
  /** Para pruebas: ciclos completados */
  ciclos = 0;

  constructor(private readonly deps: DepsMotor) {}

  private ahora(): number {
    return (this.deps.ahoraMs ?? Date.now)();
  }

  // ---------------------------------------------------------------------
  // Ciclo de vida
  // ---------------------------------------------------------------------
  iniciar(): void {
    if (this.activo) return;
    this.activo = true;
    this.programar(REVISION_ACTIVA_MS / 6); // primera revision pronto, ya con la UI cargada
  }

  /** Cierre de PePOS: cancela lo que este en vuelo y deja de programar. No espera a nadie. */
  detener(): void {
    this.activo = false;
    if (this.timerCiclo) clearTimeout(this.timerCiclo);
    if (this.timerCambio) clearTimeout(this.timerCambio);
    this.timerCiclo = this.timerCambio = null;
    this.abortador.abort();
  }

  /** Algo cambio en la base: empuja en unos segundos (las rafagas se agrupan en un solo envio). */
  notificarCambio(): void {
    if (!this.activo || this.timerCambio || !this.deps.config().habilitado) return;
    this.ultimaActividadMs = this.ahora();
    this.timerCambio = setTimeout(() => {
      this.timerCambio = null;
      void this.ciclo();
    }, ESPERA_CAMBIO_MS);
  }

  /** El modal de cobro abierto pausa el motor; al cerrarlo se reanuda con una pequena espera. */
  pausarPorCobro(abierto: boolean): void {
    this.cobroAbierto = abierto;
    if (!abierto) this.notificarCambio();
  }

  private programar(ms: number): void {
    if (!this.activo) return;
    if (this.timerCiclo) clearTimeout(this.timerCiclo);
    this.timerCiclo = setTimeout(() => {
      this.timerCiclo = null;
      void this.ciclo();
    }, ms);
  }

  private programarSiguiente(): void {
    if (!this.activo) return;
    if (this.proximoIntentoMs !== null) {
      this.programar(Math.max(1000, this.proximoIntentoMs - this.ahora()));
      return;
    }
    const activo = this.ahora() - this.ultimaActividadMs < ACTIVIDAD_RECIENTE_MS;
    this.programar(activo ? REVISION_ACTIVA_MS : REVISION_REPOSO_MS);
  }

  private cambiar(fase: FaseSync, mensaje: string | null = null): void {
    this.fase = fase;
    this.mensaje = mensaje;
    this.deps.alCambiar?.();
  }

  /** «Cerrar sesion» / cambio de cuenta: cancela lo que viaja y olvida lo medido de la sesion anterior. */
  reiniciarSesion(): void {
    this.abortador.abort();
    this.abortador = new AbortController();
    this.bloqueo = null;
    this.intentosFallidos = 0;
    this.proximoIntentoMs = null;
    this.desfaseSeg = null;
    this.uso = null;
    this.pausadas.clear();
    this.deps.alCambiar?.();
  }

  /** Reintento manual («Sincronizar ahora» / «Reintentar»): levanta bloqueos, pausas y esperas. */
  async sincronizarAhora(): Promise<void> {
    this.bloqueo = null;
    this.pausadas.clear();
    this.intentosFallidos = 0;
    this.proximoIntentoMs = null;
    await this.ciclo(true);
  }

  // ---------------------------------------------------------------------
  // Ciclo
  // ---------------------------------------------------------------------
  /** Un ciclo completo: vacia la cola. Nunca lanza; deja el resultado en el estado. */
  async ciclo(manual = false): Promise<void> {
    if (this.corriendo) return;
    this.corriendo = true;
    try {
      await this.cicloInterno(manual);
    } catch (error) {
      this.clasificarFalla(error);
    } finally {
      this.corriendo = false;
      this.ciclos++;
      this.deps.alCambiar?.();
      this.programarSiguiente();
    }
  }

  private async cicloInterno(manual: boolean): Promise<void> {
    const cfg = this.deps.config();
    if (!cfg.habilitado) return this.cambiar('desactivado');
    if (this.bloqueo) return this.cambiar('bloqueado', this.bloqueo);
    if (this.cobroAbierto && !manual) return; // no compite con un cobro: se reintenta al cerrarlo
    const identidad = this.deps.identidad();
    if (!identidad) return this.cambiar('bloqueado', 'Esta PC no tiene identidad de terminal valida (terminal.json)');
    const sesion = this.deps.sesion();
    if (!sesion?.hayTokens()) return this.cambiar('sin_sesion', 'Inicia sesion con la cuenta de esta terminal para sincronizar');

    if (this.proximoIntentoMs !== null && this.ahora() < this.proximoIntentoMs && !manual) return;
    if (this.deps.enLinea && !this.deps.enLinea()) {
      this.fallaRecuperable('Sin conexion a internet');
      return;
    }

    const db = this.deps.db();
    const usoVencido = this.uso === null || this.ahora() - this.uso.consultadoEn > USO_CADA_MS;
    const hayPendientes = contarPendientes(db) > 0;
    if (!hayPendientes && !usoVencido && this.desfaseSeg !== null) {
      if (this.fase !== 'al_dia' || this.mensaje) this.cambiar('al_dia');
      return;
    }

    // Reloj y espacio se miden antes del primer envio (asi el lote ya lleva el desfase)
    if (this.desfaseSeg === null || usoVencido) await this.consultarUso();

    this.cambiar('sincronizando');
    let sinProgreso = 0;
    for (;;) {
      if (!this.activo && this.abortador.signal.aborted) return;
      const lote = armarLote(db, { pausadas: this.pausadasVigentes() });
      if (lote.items.length === 0) break;

      const r = await this.llamarRpc('sync_push', {
        p_lote: {
          epoca: db.prepare('SELECT epoca FROM sync_estado WHERE id = 1').pluck().get(),
          desfase_reloj_seg: this.desfaseSeg ?? 0,
          caja_id: identidad.cajaId,
          serie: identidad.serie,
          eventos: lote.eventos,
        },
      });
      if (r.status === 401 || r.status === 403) {
        this.bloqueo = 'La nube rechazo la sesion de esta terminal. Revisa la cuenta en Configuración → Sincronización.';
        return this.cambiar('bloqueado', this.bloqueo);
      }
      if (r.status === 429 || r.status >= 500) throw new ErrorRed(`El servidor respondio ${r.status}`, 'red');
      if (r.status >= 400) {
        this.fallaRecuperable(`La nube rechazo el envio: ${mensajeDeError(r)}`);
        return;
      }
      const cuerpo = (r.json ?? {}) as { resultados?: ResultadoEvento[] };
      const balance = aplicarResultados(db, lote, cuerpo.resultados ?? []);
      this.intentosFallidos = 0;
      this.proximoIntentoMs = null;
      if (balance.confirmados > 0 || balance.conflictos > 0) {
        db.prepare('UPDATE sync_estado SET ultimo_ok = ? WHERE id = 1').run(paredLocal(this.ahora()));
      }
      const critico = balance.errores.find((e) => e.critico);
      if (critico) {
        this.bloqueo = `Sincronizacion detenida: ${critico.detalle} (${critico.tabla} ${critico.filaId}). Avisa al administrador; no se pierde ninguna venta.`;
        return this.cambiar('bloqueado', this.bloqueo);
      }
      for (const e of balance.errores) this.pausadas.set(claveItem(e.tabla, e.filaId), this.ahora() + PAUSA_ERROR_MS);
      sinProgreso = balance.confirmados + balance.conflictos + balance.cambiadasEnVuelo === 0 ? sinProgreso + 1 : 0;
      this.deps.alCambiar?.();
      if (sinProgreso >= 3) break;
      await new Promise<void>((r2) => setImmediate(r2)); // cede el event loop: la UI no se congela
    }

    const errores = this.contarErrores(db);
    if (errores > 0) this.cambiar('error', `${errores} registro(s) con error de sincronizacion: revisa Configuración → Sincronización`);
    else this.cambiar('al_dia');
  }

  private pausadasVigentes(): Set<string> {
    const ahora = this.ahora();
    const s = new Set<string>();
    for (const [k, hasta] of this.pausadas) {
      if (hasta > ahora) s.add(k);
      else this.pausadas.delete(k);
    }
    return s;
  }

  private contarErrores(db: DB): number {
    return db.prepare("SELECT COUNT(*) FROM sync_conflictos WHERE resuelto = 0 AND tipo LIKE 'error:%'").pluck().get() as number;
  }

  // ---------------------------------------------------------------------
  // Red
  // ---------------------------------------------------------------------
  /** RPC con el JWT de la terminal. Ante un 401 renueva el token y reintenta UNA vez. */
  private async llamarRpc(nombre: string, args: unknown): Promise<RespuestaHttp> {
    const sesion = this.deps.sesion() as SesionSync;
    const cfg = this.deps.config();
    const llamar = async (): Promise<RespuestaHttp> => {
      const token = await sesion.tokenValido(this.abortador.signal);
      const r = await pedir(`${cfg.url}/rest/v1/rpc/${nombre}`, {
        encabezados: { apikey: cfg.publishable_key, Authorization: `Bearer ${token}` },
        cuerpo: args,
        senal: this.abortador.signal,
        fetchFn: this.deps.fetchFn,
        ahoraMs: this.deps.ahoraMs,
      });
      const desfase = medirDesfaseSeg(r.inicioMs, r.finMs, r.fechaServidor);
      if (desfase !== null) this.desfaseSeg = desfase;
      return r;
    };
    let r = await llamar();
    if (r.status === 401) {
      await sesion.renovar(this.abortador.signal);
      r = await llamar();
    }
    return r;
  }

  /** `sync_uso_espacio`: tamano real de la base en la nube. Tambien mide el reloj. Un fallo aqui no frena la subida. */
  async consultarUso(): Promise<UsoNube | null> {
    try {
      if (!this.deps.config().habilitado || !this.deps.sesion()?.hayTokens()) return this.uso;
      const r = await this.llamarRpc('sync_uso_espacio', {});
      if (r.status >= 400) return this.uso;
      const j = r.json as { db_bytes: number; limite_bytes: number; porcentaje_usado: number; alerta_70: boolean };
      this.uso = { dbBytes: Number(j.db_bytes), limiteBytes: Number(j.limite_bytes), porcentaje: Number(j.porcentaje_usado), alerta70: Boolean(j.alerta_70), consultadoEn: this.ahora() };
      this.deps.alCambiar?.();
    } catch {
      // sin red: se vuelve a intentar en el siguiente ciclo
    }
    return this.uso;
  }

  private fallaRecuperable(mensaje: string): void {
    this.intentosFallidos++;
    this.proximoIntentoMs = this.ahora() + esperaBackoffMs(this.intentosFallidos, this.deps.aleatorio);
    this.cambiar('sin_red', mensaje);
  }

  private clasificarFalla(error: unknown): void {
    if (error instanceof ErrorRed) {
      if (error.motivo === 'cancelado') return; // cierre de la app o «cerrar sesion»
      this.fallaRecuperable(error.message);
      return;
    }
    if (error instanceof ErrorSesion) {
      if (error.codigo === 'sin_sesion') return this.cambiar('sin_sesion', error.message);
      if (error.codigo === 'terminal_distinta' || error.codigo === 'sin_terminal' || error.codigo === 'configuracion') {
        this.bloqueo = error.message;
        return this.cambiar('bloqueado', error.message);
      }
      return this.fallaRecuperable(error.message);
    }
    this.fallaRecuperable(error instanceof Error ? error.message : String(error));
  }

  // ---------------------------------------------------------------------
  // Estado para la interfaz
  // ---------------------------------------------------------------------
  conflictosLocales(limite = 50): ConflictoLocal[] {
    const filas = this.deps
      .db()
      .prepare('SELECT id, tabla, fila_id, tipo, detalle, creado_en FROM sync_conflictos WHERE resuelto = 0 ORDER BY id DESC LIMIT ?')
      .all(limite) as { id: number; tabla: string; fila_id: number | null; tipo: string; detalle: string | null; creado_en: string }[];
    return filas.map((f) => ({ id: f.id, tabla: f.tabla, filaId: f.fila_id, tipo: f.tipo, detalle: f.detalle, creadoEn: f.creado_en, esError: f.tipo.startsWith('error:') }));
  }

  marcarConflictoRevisado(id: number): void {
    this.deps.db().prepare('UPDATE sync_conflictos SET resuelto = 1 WHERE id = ?').run(id);
    this.deps.alCambiar?.();
  }

  estado(): EstadoSync {
    const cfg = this.deps.config();
    const db = this.deps.db();
    const identidad = this.deps.identidad();
    const conflictos = this.conflictosLocales();
    const configurado = Boolean(cfg.url && cfg.publishable_key && cfg.correo);
    const ultimoOk = db.prepare('SELECT ultimo_ok FROM sync_estado WHERE id = 1').pluck().get() as string | null;
    return {
      habilitado: cfg.habilitado,
      configurado,
      tieneSesion: this.deps.sesion()?.hayTokens() ?? false,
      entorno: cfg.entorno,
      url: cfg.url,
      correo: cfg.correo,
      terminal: identidad ? { terminalId: identidad.terminalId, cajaId: identidad.cajaId, serie: identidad.serie } : null,
      fase: cfg.habilitado ? this.fase : 'desactivado',
      mensaje: this.mensaje,
      pendientes: contarPendientes(db),
      conflictos,
      errores: conflictos.filter((c) => c.esError).length,
      ultimoOk,
      desfaseSeg: this.desfaseSeg,
      relojDesfasado: relojDesfasado(this.desfaseSeg),
      proximoIntentoEnSeg: this.proximoIntentoMs === null ? null : Math.max(0, Math.round((this.proximoIntentoMs - this.ahora()) / 1000)),
      uso: this.uso,
    };
  }

  /** Para pruebas */
  get faseActual(): FaseSync {
    return this.fase;
  }
}
