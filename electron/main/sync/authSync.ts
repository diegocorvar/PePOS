// =====================================================================
// Sesion de la terminal en Supabase (GoTrue): login con correo y contrasena (la contrasena NO se guarda),
// renovacion con el refresh_token antes de expirar o ante un 401, y la comprobacion de identidad:
// `app_metadata.terminal_id` del JWT debe ser el de terminal.json; si no coincide, jamas se sube nada.
// Los tokens se guardan cifrados (ver almacenSesion.ts), nunca en pos.db ni en sync.json.
// =====================================================================
import { exigirLlavePublica, type ConfigSync } from '../configSync';
import {
  mensajeDeError,
  pedir,
  tokensDeRespuesta,
  type FetchFn,
  type RespuestaHttp,
  type TokensAuth,
} from './clienteSupabase';

/** Cuanto antes de expirar se renueva el access_token (segundos) */
export const MARGEN_RENOVAR_SEG = 90;

/** Persistencia cifrada de los tokens (safeStorage/DPAPI en Windows). */
export interface AlmacenSesion {
  leer(): TokensAuth | null;
  guardar(tokens: TokensAuth): void;
  borrar(): void;
}

/** Error de sesion con un codigo estable para la UI y el motor. */
export class ErrorSesion extends Error {
  constructor(
    mensaje: string,
    readonly codigo: 'sin_sesion' | 'credenciales' | 'terminal_distinta' | 'sin_terminal' | 'rechazada' | 'configuracion',
  ) {
    super(mensaje);
    this.name = 'ErrorSesion';
  }
}

export interface DepsSesion {
  config: () => Pick<ConfigSync, 'url' | 'publishable_key'>;
  almacen: AlmacenSesion;
  /** terminal_id de esta PC (terminal.json); null si no hay identidad valida */
  terminalLocal: () => number | null;
  fetchFn?: FetchFn;
  ahoraMs?: () => number;
}

export class SesionSync {
  private tokens: TokensAuth | null;
  private renovando: Promise<TokensAuth> | null = null;
  /** Respuesta del ultimo contacto con el servidor, para medir el reloj */
  ultimaRespuesta: RespuestaHttp | null = null;

  constructor(private readonly deps: DepsSesion) {
    this.tokens = deps.almacen.leer();
  }

  private ahoraSeg(): number {
    return Math.floor((this.deps.ahoraMs ?? Date.now)() / 1000);
  }

  hayTokens(): boolean {
    return this.tokens !== null;
  }

  terminalDelToken(): number | null {
    return this.tokens?.terminal_id ?? null;
  }

  private url(ruta: string): string {
    const { url, publishable_key } = this.deps.config();
    if (!url || !publishable_key) throw new ErrorSesion('Falta la URL o la publishable key de Supabase', 'configuracion');
    exigirLlavePublica(publishable_key);
    return `${url}${ruta}`;
  }

  private encabezados(): Record<string, string> {
    return { apikey: this.deps.config().publishable_key };
  }

  /** La identidad del token debe ser la de esta PC. */
  private verificarTerminal(tokens: TokensAuth): void {
    const local = this.deps.terminalLocal();
    if (local === null) throw new ErrorSesion('Esta PC no tiene identidad de terminal valida (terminal.json)', 'sin_terminal');
    if (tokens.terminal_id === null) {
      throw new ErrorSesion('La cuenta de la nube no tiene terminal asignada (app_metadata.terminal_id). Pide al administrador que la configure.', 'sin_terminal');
    }
    if (tokens.terminal_id !== local) {
      throw new ErrorSesion(
        `La cuenta de la nube es de la terminal ${tokens.terminal_id}, pero esta PC es la terminal ${local}. No se sincroniza para no subir con la identidad equivocada.`,
        'terminal_distinta',
      );
    }
  }

  /** Inicia sesion con correo y contrasena. La contrasena solo vive durante esta llamada. */
  async iniciar(correo: string, password: string, senal?: AbortSignal): Promise<{ terminalId: number }> {
    const r = await pedir(this.url('/auth/v1/token?grant_type=password'), {
      encabezados: this.encabezados(),
      cuerpo: { email: correo, password },
      senal,
      fetchFn: this.deps.fetchFn,
      ahoraMs: this.deps.ahoraMs,
    });
    this.ultimaRespuesta = r;
    if (r.status === 400 || r.status === 401 || r.status === 422) throw new ErrorSesion('Correo o contraseña incorrectos', 'credenciales');
    if (r.status >= 400) throw new ErrorSesion(`No se pudo iniciar sesion: ${mensajeDeError(r)}`, 'rechazada');
    const tokens = tokensDeRespuesta(r.json, this.ahoraSeg());
    this.verificarTerminal(tokens); // si no coincide, ni siquiera se guarda
    this.tokens = tokens;
    this.deps.almacen.guardar(tokens);
    return { terminalId: tokens.terminal_id as number };
  }

  /** Renueva con el refresh_token (una sola renovacion a la vez). */
  renovar(senal?: AbortSignal): Promise<TokensAuth> {
    if (this.renovando) return this.renovando;
    const previo = this.tokens;
    if (!previo) return Promise.reject(new ErrorSesion('No hay sesion iniciada', 'sin_sesion'));
    this.renovando = (async () => {
      const r = await pedir(this.url('/auth/v1/token?grant_type=refresh_token'), {
        encabezados: this.encabezados(),
        cuerpo: { refresh_token: previo.refresh_token },
        senal,
        fetchFn: this.deps.fetchFn,
        ahoraMs: this.deps.ahoraMs,
      });
      this.ultimaRespuesta = r;
      if (r.status === 400 || r.status === 401 || r.status === 403) {
        // refresh_token vencido o revocado: hay que volver a iniciar sesion
        this.cerrar();
        throw new ErrorSesion('La sesion con la nube caduco. Vuelve a iniciar sesion en Configuración → Sincronización.', 'sin_sesion');
      }
      if (r.status >= 400) throw new ErrorSesion(`No se pudo renovar la sesion: ${mensajeDeError(r)}`, 'rechazada');
      const tokens = tokensDeRespuesta(r.json, this.ahoraSeg());
      this.verificarTerminal(tokens);
      this.tokens = tokens;
      this.deps.almacen.guardar(tokens);
      return tokens;
    })().finally(() => {
      this.renovando = null;
    });
    return this.renovando;
  }

  /** access_token vigente (renueva si esta por vencer). Verifica la identidad cada vez. */
  async tokenValido(senal?: AbortSignal): Promise<string> {
    if (!this.tokens) throw new ErrorSesion('No hay sesion iniciada', 'sin_sesion');
    this.verificarTerminal(this.tokens);
    if (this.tokens.expira_en - this.ahoraSeg() <= MARGEN_RENOVAR_SEG) await this.renovar(senal);
    return (this.tokens as TokensAuth).access_token;
  }

  /** Olvida la sesion (borra los tokens cifrados). */
  cerrar(): void {
    this.tokens = null;
    this.deps.almacen.borrar();
  }
}
