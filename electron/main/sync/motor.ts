// =====================================================================
// Motor de sincronizacion (Fase 3 subida + Fase 4 bajada): un ciclo es `push -> pull`, siempre uno solo a la vez.
//
//  * Un ciclo: (1) comprueba el estado de la terminal en la nube (contadores y epoca) al conectar, (2) si se restauro
//    un respaldo, baja primero lo propio y lo ajeno que falta, (3) vacia la cola en lotes de <= 50 eventos,
//    (4) baja los cambios de las demas cajas en paginas de <= 200 y los aplica en una transaccion por pagina.
//    Se cede el event loop (setImmediate) entre lotes y paginas: ni el escaneo ni el cobro se traban.
//  * Single-flight: `ciclo()` nunca corre dos veces a la vez (ni con «Sincronizar ahora»: espera al que va).
//  * Disparadores: 3-5 s despues de un cambio local (rafagas agrupadas), sondeo cada 30-45 s con actividad o 120 s en
//    reposo, y al volver la red. No corre mientras hay un cobro abierto.
//  * Solo se baja DESPUES de vaciar la cola: la existencia local = existencia de la nube + lo propio sin subir, y asi
//    nunca se cuenta dos veces un movimiento cuyo envio quedo a medias.
//  * Red caida / 429 / 5xx / tiempo agotado: backoff exponencial con jitter (5 s -> 5 min). Lo pendiente no se pierde.
//  * Error de un registro al subir: se queda en la cola, se avisa y se pausa 10 min. `id_duplicado_hash_distinto` bloquea
//    toda la sincronizacion hasta que el administrador la reintente. Si una pagina bajada no se puede aplicar, se revierte
//    completa (el cursor no avanza), se avisa y se reintenta con espera.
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
import { aplicarPagina, cursorLocal, type CategoriaDatos, type PaginaPull } from './aplicarPull';
import {
  adelantarContadores,
  epocaLocal,
  folioMaximo,
  guardarAviso,
  textoAvisoRecuperacion,
  type Adelanto,
  type EstadoTerminalNube,
} from './recuperacion';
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
  /** Fase 4: lo ultimo que bajo `sync_pull` */
  ultimoPull: string | null;
  cursorServidor: number;
  ultimoPullCambios: number;
  bajadosTotal: number;
  /** Aviso informativo (p. ej. contadores adelantados tras restaurar un respaldo) hasta que se descarte */
  aviso: string | null;
  /** Resumen del ultimo ciclo completo (Subidos · Recibidos · Conflictos) */
  resumen: ResumenCiclo | null;
  /** true mientras se reconcilia un respaldo restaurado */
  recuperando: boolean;
}

export interface ResumenCiclo {
  subidos: number;
  recibidos: number;
  conflictos: number;
  texto: string;
}

/** Lo que reciben las pantallas cuando `sync_pull` cambio algo en la base local. */
export interface DatosActualizados {
  categorias: CategoriaDatos[];
  /** Productos cuyo precio de venta cambio (la caja avisa si estan en el carrito) */
  productosConPrecioNuevo: number[];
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
  /** Se llama cuando `sync_pull` modifico datos de la base (las pantallas recargan en segundo plano) */
  alActualizarDatos?: (info: DatosActualizados) => void;
}

const ESPERA_CAMBIO_MS = 4000;
const REVISION_ACTIVA_MS = 30_000;
const REVISION_ACTIVA_JITTER_MS = 15_000;
const REVISION_REPOSO_MS = 120_000;
const ACTIVIDAD_RECIENTE_MS = 5 * 60_000;
const PAUSA_ERROR_MS = 10 * 60_000;
const USO_CADA_MS = 24 * 3600_000;
export const BACKOFF_MIN_MS = 5000;
export const BACKOFF_MAX_MS = 5 * 60_000;
/** Cambios por peticion de `sync_pull` (el servidor admite 500; asi una pagina cabe en una peticion corta por Wi-Fi lento) */
export const PAGINA_PULL = 200;

/** Espera antes del intento n (1, 2, 3...): 5 s, 10 s, 20 s... hasta 5 min, con jitter de ±25 %. */
export function esperaBackoffMs(intento: number, aleatorio: () => number = Math.random): number {
  const base = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** Math.max(0, intento - 1));
  const jitter = 0.75 + aleatorio() * 0.5;
  return Math.min(BACKOFF_MAX_MS, Math.max(BACKOFF_MIN_MS, Math.round(base * jitter)));
}

export class MotorSync {
  private fase: FaseSync = 'desactivado';
  private mensaje: string | null = null;
  private enCurso: Promise<void> | null = null;
  private estadoNubeVerificado = false;
  private recuperando = false;
  private epocaPorRegistrar = false;
  private recuperacionAdelantos: Adelanto[] = [];
  private folioAntesRecuperacion = 0;
  private resumenActual = { subidos: 0, recibidos: 0, conflictos: 0 };
  private resumenUltimo: ResumenCiclo | null = null;
  private categoriasPendientes = new Set<CategoriaDatos>();
  private preciosPendientes = new Set<number>();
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
    const aleatorio = (this.deps.aleatorio ?? Math.random)();
    this.programar(activo ? REVISION_ACTIVA_MS + Math.round(aleatorio * REVISION_ACTIVA_JITTER_MS) : REVISION_REPOSO_MS);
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
    this.estadoNubeVerificado = false;
    this.recuperando = false;
    this.deps.alCambiar?.();
  }

  /** Reintento manual («Sincronizar ahora» / «Reintentar»): levanta bloqueos, pausas y esperas. */
  async sincronizarAhora(): Promise<void> {
    this.bloqueo = null;
    this.pausadas.clear();
    this.intentosFallidos = 0;
    this.proximoIntentoMs = null;
    this.estadoNubeVerificado = false;
    await this.ciclo(true);
  }

  // ---------------------------------------------------------------------
  // Ciclo
  // ---------------------------------------------------------------------
  /**
   * Un ciclo completo (`push -> pull`). Nunca lanza; deja el resultado en el estado. Single-flight: si ya hay uno en curso,
   * un disparo automatico se descarta y uno manual espera a que termine y corre el suyo.
   */
  async ciclo(manual = false): Promise<void> {
    if (this.enCurso) {
      if (!manual) return;
      await this.enCurso;
      if ((this.enCurso as Promise<void> | null) !== null) return; // otro manual se adelanto: ese ya cubre este disparo
    }
    const p = this.cicloSeguro(manual);
    this.enCurso = p;
    try {
      await p;
    } finally {
      this.enCurso = null;
    }
  }

  private async cicloSeguro(manual: boolean): Promise<void> {
    this.resumenActual = { subidos: 0, recibidos: 0, conflictos: 0 };
    try {
      await this.cicloInterno(manual);
    } catch (error) {
      this.clasificarFalla(error);
    } finally {
      this.ciclos++;
      const r = this.resumenActual;
      this.resumenUltimo = { ...r, texto: `Subidos: ${r.subidos} · Recibidos: ${r.recibidos} · Conflictos: ${r.conflictos}` };
      this.emitirDatosActualizados();
      this.deps.alCambiar?.();
      this.programarSiguiente();
    }
  }

  private emitirDatosActualizados(): void {
    if (this.categoriasPendientes.size === 0) return;
    const info: DatosActualizados = { categorias: [...this.categoriasPendientes], productosConPrecioNuevo: [...this.preciosPendientes] };
    this.categoriasPendientes.clear();
    this.preciosPendientes.clear();
    try {
      this.deps.alActualizarDatos?.(info);
    } catch {
      // la interfaz es opcional: un fallo al avisarle no detiene la sincronizacion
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
      this.estadoNubeVerificado = false; // al volver la red se vuelve a comprobar el estado de la terminal
      this.fallaRecuperable('Sin conexion a internet');
      return;
    }

    const db = this.deps.db();
    const usoVencido = this.uso === null || this.ahora() - this.uso.consultadoEn > USO_CADA_MS;

    // Reloj y espacio se miden antes del primer envio (asi el lote ya lleva el desfase)
    if (this.desfaseSeg === null || usoVencido) await this.consultarUso();

    if (this.abortador.signal.aborted) return; // cierre de PePOS durante la consulta de uso: no se sigue
    if (this.fase !== 'sincronizando') this.cambiar('sincronizando');

    // 1) ¿Esta PC es la terminal que dice ser? ¿Se restauro un respaldo? (una vez por sesion y tras cada reconexion)
    if (!this.estadoNubeVerificado && !(await this.verificarEstadoNube(db, identidad))) return;
    // 2) Respaldo restaurado: antes de subir nada se recupera lo que la nube ya tenia (incluido lo propio)
    if (this.recuperando) {
      if (!(await this.bajar(db, identidad, true))) return;
      this.cerrarRecuperacion(db, identidad.serie);
    }
    // 3) Subida (vacia la cola) y 4) bajada
    if (!(await this.subir(db, identidad))) return;
    if (!(await this.bajar(db, identidad, false))) return;

    const errores = this.contarErrores(db);
    if (errores > 0) this.cambiar('error', `${errores} registro(s) con error de sincronizacion: revisa Configuración → Sincronización`);
    else this.cambiar('al_dia');
  }

  /**
   * `sync_estado_terminal`: confirma que la cuenta es de ESTA terminal, adelanta los contadores de ids al ultimo que la
   * nube vio de esta PC y detecta un respaldo restaurado (la epoca de la nube no es la de la base local).
   * Devuelve false si el ciclo debe terminar (bloqueo o falla ya anotados).
   */
  private async verificarEstadoNube(db: DB, identidad: IdentidadTerminal): Promise<boolean> {
    const r = await this.llamarRpc('sync_estado_terminal', {});
    if (!this.respuestaUsable(r, 'la consulta del estado de la terminal')) return false;
    const j = (r.json ?? {}) as Partial<EstadoTerminalNube>;
    if (j.terminal_id !== identidad.terminalId) {
      this.bloqueo = `La nube respondio como terminal ${String(j.terminal_id)} pero esta PC es la terminal ${identidad.terminalId}. No se sincroniza para no mezclar identidades.`;
      this.cambiar('bloqueado', this.bloqueo);
      return false;
    }
    this.folioAntesRecuperacion = folioMaximo(db, identidad.serie);
    this.recuperacionAdelantos = adelantarContadores(db, identidad.terminalId, j.maximos ?? {});
    this.recuperando = (j.epoca ?? null) !== epocaLocal(db);
    this.estadoNubeVerificado = true;
    if (this.recuperando) this.epocaPorRegistrar = true;
    if (!this.recuperando && this.recuperacionAdelantos.length > 0) {
      // Contadores atrasados sin cambio de epoca (p. ej. se copio una base vieja): se avisa igual
      guardarAviso(db, textoAvisoRecuperacion(identidad.serie, this.recuperacionAdelantos, this.folioAntesRecuperacion, folioMaximo(db, identidad.serie)));
    }
    return true;
  }

  /** Termina la recuperacion: anota que folios y contadores se adelantaron y deja el aviso visible. */
  private cerrarRecuperacion(db: DB, serie: string): void {
    this.recuperando = false;
    const aviso = textoAvisoRecuperacion(serie, this.recuperacionAdelantos, this.folioAntesRecuperacion, folioMaximo(db, serie));
    if (aviso) guardarAviso(db, aviso);
    this.recuperacionAdelantos = [];
  }

  /** Sube la cola. Devuelve false si el ciclo debe terminar (error, bloqueo o falla de red ya anotados). */
  private async subir(db: DB, identidad: IdentidadTerminal): Promise<boolean> {
    let sinProgreso = 0;
    for (;;) {
      if (this.abortador.signal.aborted) return false;
      const lote = armarLote(db, { pausadas: this.pausadasVigentes() });
      // Sin nada que subir, pero tras restaurar un respaldo la nube debe conocer la epoca nueva: un lote vacio la registra
      if (lote.items.length === 0 && !this.epocaPorRegistrar) break;

      const r = await this.llamarRpc('sync_push', {
        p_lote: {
          epoca: epocaLocal(db),
          desfase_reloj_seg: this.desfaseSeg ?? 0,
          caja_id: identidad.cajaId,
          serie: identidad.serie,
          eventos: lote.eventos,
        },
      });
      if (!this.respuestaUsable(r, 'el envio')) return false;
      this.epocaPorRegistrar = false;
      if (lote.items.length === 0) break;
      const cuerpo = (r.json ?? {}) as { resultados?: ResultadoEvento[] };
      const balance = aplicarResultados(db, lote, cuerpo.resultados ?? []);
      this.intentosFallidos = 0;
      this.proximoIntentoMs = null;
      this.resumenActual.subidos += balance.confirmados;
      this.resumenActual.conflictos += balance.conflictos;
      if (balance.confirmados > 0 || balance.conflictos > 0) {
        db.prepare('UPDATE sync_estado SET ultimo_ok = ? WHERE id = 1').run(paredLocal(this.ahora()));
      }
      const critico = balance.errores.find((e) => e.critico);
      if (critico) {
        this.bloqueo = `Sincronizacion detenida: ${critico.detalle} (${critico.tabla} ${critico.filaId}). Avisa al administrador; no se pierde ninguna venta.`;
        this.cambiar('bloqueado', this.bloqueo);
        return false;
      }
      for (const e of balance.errores) this.pausadas.set(claveItem(e.tabla, e.filaId), this.ahora() + PAUSA_ERROR_MS);
      sinProgreso = balance.confirmados + balance.conflictos + balance.cambiadasEnVuelo === 0 ? sinProgreso + 1 : 0;
      this.deps.alCambiar?.();
      if (sinProgreso >= 3) break;
      await new Promise<void>((r2) => setImmediate(r2)); // cede el event loop: la UI no se congela
    }
    return true;
  }

  /**
   * Baja los cambios de las demas cajas desde el cursor local, pagina por pagina. Cada pagina se aplica en UNA transaccion
   * junto con el avance del cursor. Devuelve false si el ciclo debe terminar.
   */
  private async bajar(db: DB, identidad: IdentidadTerminal, recuperacion: boolean): Promise<boolean> {
    for (let paginas = 0; ; paginas++) {
      if (this.abortador.signal.aborted) return false;
      const cursor = cursorLocal(db);
      const r = await this.llamarRpc('sync_pull', { p_desde_seq: cursor, p_limite: PAGINA_PULL, p_incluir_propios: recuperacion });
      if (!this.respuestaUsable(r, 'la bajada de cambios')) return false;
      const pagina = (r.json ?? {}) as PaginaPull;
      if (pagina.requiere_resincronizacion_catalogo) {
        this.bloqueo =
          'La nube ya purgo historial anterior al ultimo cambio que esta PC recibio. Restaura una copia reciente de la caja principal (docs/despliegue-multicaja.md) para ponerla al dia.';
        this.cambiar('bloqueado', this.bloqueo);
        return false;
      }
      if (typeof pagina.ultimo_seq !== 'number') {
        this.fallaRecuperable('La nube devolvio una pagina de cambios ilegible');
        return false;
      }
      try {
        const resumen = aplicarPagina(db, pagina, { terminalId: identidad.terminalId, recuperacion });
        this.resumenActual.recibidos += resumen.aplicados;
        this.resumenActual.conflictos += resumen.conflictos + resumen.protegidos;
        for (const c of resumen.categorias) this.categoriasPendientes.add(c);
        for (const id of resumen.preciosCambiados) this.preciosPendientes.add(id);
        // Una pagina que si se aplico cierra los avisos de error de paginas anteriores
        db.prepare("UPDATE sync_conflictos SET resuelto = 1 WHERE tabla = 'sync_pull' AND tipo = 'error:pull_pagina' AND resuelto = 0").run();
        this.intentosFallidos = 0;
        this.proximoIntentoMs = null;
      } catch (error) {
        this.fallaAplicando(db, cursor, error);
        return false;
      }
      this.deps.alCambiar?.();
      if (!pagina.hay_mas || pagina.ultimo_seq <= cursor || paginas >= 5000) break;
      await new Promise<void>((r2) => setImmediate(r2));
    }
    return true;
  }

  /** La pagina bajada no se pudo aplicar: ya se revirtio completa; se avisa de forma visible y se reintenta con espera. */
  private fallaAplicando(db: DB, cursor: number, error: unknown): void {
    const detalle = error instanceof Error ? error.message : String(error);
    const texto = `No se pudo aplicar lo que bajo de la nube (se revirtio la pagina completa y el cursor se quedo en ${cursor}): ${detalle}`;
    const ya = db.prepare("SELECT 1 FROM sync_conflictos WHERE tabla = 'sync_pull' AND tipo = 'error:pull_pagina' AND detalle = ? AND resuelto = 0").pluck().get(texto);
    if (!ya) db.prepare("INSERT INTO sync_conflictos (tabla, fila_id, tipo, detalle) VALUES ('sync_pull', ?, 'error:pull_pagina', ?)").run(cursor, texto);
    this.intentosFallidos++;
    this.proximoIntentoMs = this.ahora() + esperaBackoffMs(this.intentosFallidos, this.deps.aleatorio);
    this.cambiar('error', texto);
  }

  /** true = la respuesta sirve. false = ya se anoto el bloqueo o la falla y el ciclo debe terminar. 429/5xx lanzan ErrorRed. */
  private respuestaUsable(r: RespuestaHttp, que: string): boolean {
    if (r.status === 401 || r.status === 403) {
      this.bloqueo = 'La nube rechazo la sesion de esta terminal. Revisa la cuenta en Configuración → Sincronización.';
      this.cambiar('bloqueado', this.bloqueo);
      return false;
    }
    if (r.status === 429 || r.status >= 500) throw new ErrorRed(`El servidor respondio ${r.status}`, 'red');
    if (r.status >= 400) {
      this.fallaRecuperable(`La nube rechazo ${que}: ${mensajeDeError(r)}`);
      return false;
    }
    return true;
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
    this.estadoNubeVerificado = false; // tras una falla de red, al volver se comprueba otra vez el estado de la terminal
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
    const e = db.prepare('SELECT ultimo_ok, ultimo_pull, ultimo_seq, ultimo_pull_cambios, bajados_total, aviso FROM sync_estado WHERE id = 1').get() as {
      ultimo_ok: string | null;
      ultimo_pull: string | null;
      ultimo_seq: number;
      ultimo_pull_cambios: number;
      bajados_total: number;
      aviso: string | null;
    };
    const ultimoOk = e.ultimo_ok;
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
      ultimoPull: e.ultimo_pull,
      cursorServidor: e.ultimo_seq,
      ultimoPullCambios: e.ultimo_pull_cambios,
      bajadosTotal: e.bajados_total,
      aviso: e.aviso,
      resumen: this.resumenUltimo,
      recuperando: this.recuperando,
    };
  }

  /** «Entendido» del aviso de contadores adelantados. */
  descartarAviso(): void {
    guardarAviso(this.deps.db(), null);
    this.deps.alCambiar?.();
  }

  /** Para pruebas */
  get faseActual(): FaseSync {
    return this.fase;
  }
}
