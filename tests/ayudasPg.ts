// Servidor simulado para las pruebas de sincronizacion: Postgres real en WASM (PGlite) con las migraciones de
// supabase/, detras de un `fetch` falso que habla como Supabase (GoTrue + PostgREST RPC). Asi el worker y el
// seed se prueban contra la logica SQL verdadera, sin red ni credenciales.
import fs from 'node:fs';
import path from 'node:path';
import type { Destino, SumasResumen, UsoEspacio } from '../scripts/lib/seedSupabase';
import { RAIZ } from './ayudas';

type Fila = Record<string, unknown>;

export type Sujeto = 't0' | 't1' | 't2' | 'sinTerminal' | 'servicio';

const CLAIMS: Record<Sujeto, object> = {
  t0: { role: 'authenticated', app_metadata: { terminal_id: 0 } },
  t1: { role: 'authenticated', app_metadata: { terminal_id: 1 } },
  t2: { role: 'authenticated', app_metadata: { terminal_id: 2 } },
  sinTerminal: { role: 'authenticated', app_metadata: {}, user_metadata: { terminal_id: 0 } },
  servicio: { role: 'service_role' },
};

interface PgLite {
  exec(sql: string): Promise<unknown>;
  query<T = Fila>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  close(): Promise<void>;
}

function normalizar<T>(v: T): T {
  return JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? Number(x) : x)));
}

export class Pg {
  private constructor(readonly db: PgLite) {}

  static async crear(): Promise<Pg> {
    const { PGlite } = await import('@electric-sql/pglite');
    const db = new PGlite() as unknown as PgLite;
    const dir = path.join(RAIZ, 'supabase', 'migrations');
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) await db.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
    return new Pg(db);
  }

  async cerrar(): Promise<void> {
    await this.db.close();
  }

  async rpc(sujeto: Sujeto, fn: string, args: Record<string, unknown> = {}): Promise<{ datos: unknown; error: { code: string; message: string } | null }> {
    const nombres = Object.keys(args);
    const params = nombres.map((k) => (typeof args[k] === 'object' && args[k] !== null ? JSON.stringify(args[k]) : args[k]));
    await this.db.exec('begin');
    try {
      await this.db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(CLAIMS[sujeto])]);
      if (sujeto !== 'servicio') await this.db.exec('set local role authenticated');
      const r = await this.db.query<{ r: unknown }>(`select ${fn}(${nombres.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`, params);
      await this.db.exec('commit');
      return { datos: normalizar(r.rows[0].r), error: null };
    } catch (e) {
      await this.db.exec('rollback');
      const err = e as { code?: string; message: string };
      return { datos: null, error: { code: err.code ?? '?', message: err.message } };
    }
  }

  async filas<T = Fila>(sql: string, params: unknown[] = []): Promise<T[]> {
    return normalizar((await this.db.query<T>(sql, params)).rows);
  }

  async uno<T = unknown>(sql: string, params: unknown[] = []): Promise<T> {
    const r = await this.db.query<Record<string, T>>(sql, params);
    return normalizar(Object.values(r.rows[0])[0]);
  }
}

// ---------------------------------------------------------------------
// JWT falso (el servidor simulado no verifica firmas; el cliente tampoco: solo lee el cuerpo)
// ---------------------------------------------------------------------
export function jwtDe(terminalId: number | null, expiraEnSeg: number): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ role: 'authenticated', exp: expiraEnSeg, app_metadata: terminalId === null ? {} : { terminal_id: terminalId } })}.firma`;
}

export interface FallaSimulada {
  /** 'red' lanza una excepcion de fetch; un numero responde ese HTTP */
  tipo: 'red' | number;
  /** Cuantas peticiones fallan (por omision todas hasta quitarla) */
  veces?: number;
}

/** `fetch` falso con una cuenta por correo -> terminal. Registra las llamadas y permite inyectar fallas. */
export class ServidorSimulado {
  llamadas: { ruta: string; cuerpo: unknown }[] = [];
  falla: FallaSimulada | null = null;
  /** Instante del servidor (ms UTC) para el encabezado Date */
  ahoraServidorMs = () => Date.now();
  ahoraMs = () => Date.now();
  loginsOk = 0;
  renovaciones = 0;
  /** Si es true, el siguiente RPC responde 401 una vez (token vencido) */
  caducarToken = false;

  constructor(
    private readonly pg: Pg,
    readonly cuentas: Record<string, { password: string; terminalId: number | null }>,
    readonly url = 'https://simulado.supabase.test',
  ) {}

  private respuesta(status: number, cuerpo: unknown): Response {
    const fecha = new Date(this.ahoraServidorMs()).toUTCString();
    return new Response(JSON.stringify(cuerpo), { status, headers: { 'content-type': 'application/json', date: fecha } });
  }

  private tokens(terminalId: number | null) {
    const exp = Math.floor(this.ahoraMs() / 1000) + 3600;
    return { access_token: jwtDe(terminalId, exp), refresh_token: `refresh-${terminalId}-${Math.random().toString(36).slice(2)}`, expires_in: 3600, token_type: 'bearer' };
  }

  fetch = async (entrada: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(entrada);
    const ruta = url.replace(this.url, '');
    const cuerpo = init?.body ? JSON.parse(String(init.body)) : null;
    if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    this.llamadas.push({ ruta, cuerpo });

    if (this.falla) {
      const f = this.falla;
      if (f.veces !== undefined && --f.veces <= 0) this.falla = null;
      if (f.tipo === 'red') throw new TypeError('fetch failed');
      return this.respuesta(f.tipo, { message: 'falla simulada' });
    }

    if (ruta.startsWith('/auth/v1/token?grant_type=password')) {
      const cuenta = this.cuentas[cuerpo.email];
      if (!cuenta || cuenta.password !== cuerpo.password) return this.respuesta(400, { error: 'invalid_grant', error_description: 'Invalid login credentials' });
      this.loginsOk++;
      return this.respuesta(200, this.tokens(cuenta.terminalId));
    }
    if (ruta.startsWith('/auth/v1/token?grant_type=refresh_token')) {
      const m = /^refresh-(\d+|null)-/.exec(String(cuerpo.refresh_token));
      if (!m) return this.respuesta(400, { error: 'invalid_grant' });
      this.renovaciones++;
      return this.respuesta(200, this.tokens(m[1] === 'null' ? null : Number(m[1])));
    }
    const rpc = /^\/rest\/v1\/rpc\/(\w+)$/.exec(ruta);
    if (rpc) {
      if (this.caducarToken) {
        this.caducarToken = false;
        return this.respuesta(401, { message: 'JWT expired' });
      }
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      const cuerpoJwt = JSON.parse(Buffer.from(auth.replace('Bearer ', '').split('.')[1], 'base64url').toString('utf8')) as { app_metadata?: { terminal_id?: number } };
      const terminal = cuerpoJwt.app_metadata?.terminal_id;
      const sujeto: Sujeto = terminal === 0 ? 't0' : terminal === 1 ? 't1' : terminal === 2 ? 't2' : 'sinTerminal';
      const r = await this.pg.rpc(sujeto, rpc[1], cuerpo ?? {});
      if (r.error) return this.respuesta(r.error.code === '42501' ? 403 : 400, { code: r.error.code, message: r.error.message });
      return this.respuesta(200, r.datos);
    }
    return this.respuesta(404, { message: `ruta no simulada: ${ruta}` });
  };
}

// ---------------------------------------------------------------------
// Destino del seed sobre PGlite (como service_role: sin RLS)
// ---------------------------------------------------------------------
export class DestinoPglite implements Destino {
  etiqueta = 'pglite';
  upserts: Record<string, number> = {};

  constructor(private readonly pg: Pg) {}

  async upsert(tabla: string, filas: Fila[], conflicto: string[]): Promise<void> {
    if (filas.length === 0) return;
    const cols = Object.keys(filas[0]);
    const lista = cols.map((c) => `"${c}"`).join(', ');
    const set = cols.filter((c) => !conflicto.includes(c)).map((c) => `"${c}" = excluded."${c}"`).join(', ');
    await this.pg.db.query(
      `insert into public.${tabla} (${lista}) select ${lista} from jsonb_populate_recordset(null::public.${tabla}, $1::jsonb)
       on conflict (${conflicto.map((c) => `"${c}"`).join(', ')}) ${set ? `do update set ${set}` : 'do nothing'}`,
      [JSON.stringify(filas)],
    );
    this.upserts[tabla] = (this.upserts[tabla] ?? 0) + filas.length;
  }

  contar(tabla: string): Promise<number> {
    return this.pg.uno<number>(`select count(*)::int from public.${tabla}`);
  }

  contarTicketsDesde(corte: string): Promise<number> {
    return this.pg.uno<number>('select count(*)::int from tickets where coalesce(cerrado_en, cancelado_en) >= $1::timestamp', [corte]);
  }

  async sumasResumen(): Promise<SumasResumen> {
    const f = await this.pg.filas<Record<string, number>>(
      `select count(*)::int filas, coalesce(sum(num_tickets),0)::bigint t, coalesce(sum(num_cancelados),0)::bigint c,
              coalesce(sum(total_centavos),0)::bigint v, coalesce(sum(devoluciones_centavos),0)::bigint d from resumen_ventas_dia`,
    );
    return { filas: Number(f[0].filas), numTickets: Number(f[0].t), numCancelados: Number(f[0].c), totalCentavos: Number(f[0].v), devolucionesCentavos: Number(f[0].d) };
  }

  async hayActividad(): Promise<boolean> {
    return (await this.contar('sync_log')) > 0;
  }

  async usoEspacio(): Promise<UsoEspacio | null> {
    const r = await this.pg.rpc('t0', 'sync_uso_espacio');
    const j = r.datos as { db_bytes: number; limite_bytes: number; porcentaje_usado: number } | null;
    return j ? { dbBytes: j.db_bytes, limiteBytes: j.limite_bytes, porcentaje: j.porcentaje_usado } : null;
  }
}
