// =====================================================================
// Destino HTTP del seed: PostgREST de Supabase con la `service_role` (SOLO en la PC del administrador, leida
// de .env.staging.local / .env.prod.local; jamas en una caja ni en el repo). Upsert por lotes con
// `Prefer: resolution=merge-duplicates` (idempotente) y reintentos ante fallas transitorias.
// =====================================================================
import type { Destino, SumasResumen, UsoEspacio } from './seedSupabase';

type Fila = Record<string, unknown>;

export interface CredencialesDestino {
  url: string;
  serviceRoleKey: string;
  anonKey?: string;
  /** Cuenta de una terminal (app_metadata.terminal_id): solo para medir `sync_uso_espacio` */
  terminalCorreo?: string;
  terminalPassword?: string;
}

const MAX_BYTES_PETICION = 1_500_000;

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class DestinoHttp implements Destino {
  etiqueta: string;
  private readonly url: string;

  constructor(private readonly cred: CredencialesDestino) {
    this.url = cred.url.replace(/\/+$/, '');
    this.etiqueta = new URL(this.url).host;
  }

  private encabezados(extra: Record<string, string> = {}): Record<string, string> {
    return {
      apikey: this.cred.serviceRoleKey,
      Authorization: `Bearer ${this.cred.serviceRoleKey}`,
      'Content-Type': 'application/json',
      ...extra,
    };
  }

  private async pedir(ruta: string, init: RequestInit & { reintentos?: number } = {}): Promise<Response> {
    const { reintentos = 4, ...resto } = init;
    let ultimo: unknown;
    for (let intento = 0; intento <= reintentos; intento++) {
      try {
        const r = await fetch(`${this.url}${ruta}`, { ...resto, signal: AbortSignal.timeout(120_000) });
        if (r.status < 500 && r.status !== 429) return r;
        ultimo = new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
      } catch (e) {
        ultimo = e;
      }
      await dormir(1500 * 2 ** intento);
    }
    throw new Error(`Fallo de red o del servidor tras varios intentos: ${ultimo instanceof Error ? ultimo.message : String(ultimo)}`);
  }

  async upsert(tabla: string, filas: Fila[], conflicto: string[]): Promise<void> {
    if (filas.length === 0) return;
    // Un lote se parte por tamano para no exceder el limite de la peticion
    const trozos: Fila[][] = [];
    let actual: Fila[] = [];
    let bytes = 0;
    for (const f of filas) {
      const n = JSON.stringify(f).length;
      if (actual.length > 0 && bytes + n > MAX_BYTES_PETICION) {
        trozos.push(actual);
        actual = [];
        bytes = 0;
      }
      actual.push(f);
      bytes += n;
    }
    if (actual.length) trozos.push(actual);
    for (const trozo of trozos) {
      const r = await this.pedir(`/rest/v1/${tabla}?on_conflict=${conflicto.join(',')}`, {
        method: 'POST',
        headers: this.encabezados({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
        body: JSON.stringify(trozo),
      });
      if (r.status >= 400) {
        const cuerpo = await r.text();
        throw new Error(`${tabla}: la nube rechazo el lote (HTTP ${r.status}): ${cuerpo.slice(0, 400)}`);
      }
    }
  }

  private async conteo(ruta: string): Promise<number> {
    const r = await this.pedir(`/rest/v1/${ruta}${ruta.includes('?') ? '&' : '?'}select=*&limit=1`, {
      method: 'GET',
      headers: this.encabezados({ Prefer: 'count=exact' }),
    });
    if (r.status >= 400) throw new Error(`conteo ${ruta}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
    await r.text();
    const rango = r.headers.get('content-range') ?? '';
    const total = Number(rango.split('/')[1]);
    if (!Number.isFinite(total)) throw new Error(`conteo ${ruta}: respuesta sin Content-Range`);
    return total;
  }

  contar(tabla: string): Promise<number> {
    return this.conteo(tabla);
  }

  contarTicketsDesde(corte: string): Promise<number> {
    const c = corte.replace(' ', 'T');
    return this.conteo(`tickets?or=(cerrado_en.gte.${c},cancelado_en.gte.${c})`);
  }

  async sumasResumen(): Promise<SumasResumen> {
    const s: SumasResumen = { filas: 0, numTickets: 0, numCancelados: 0, totalCentavos: 0, devolucionesCentavos: 0 };
    const pagina = 1000;
    for (let desde = 0; ; desde += pagina) {
      const r = await this.pedir(`/rest/v1/resumen_ventas_dia?select=fecha,caja_id,serie,num_tickets,num_cancelados,total_centavos,devoluciones_centavos&order=fecha,caja_id,serie&limit=${pagina}&offset=${desde}`, {
        method: 'GET',
        headers: this.encabezados(),
      });
      if (r.status >= 400) throw new Error(`resumen_ventas_dia: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
      const filas = (await r.json()) as Fila[];
      for (const f of filas) {
        s.filas++;
        s.numTickets += Number(f.num_tickets);
        s.numCancelados += Number(f.num_cancelados);
        s.totalCentavos += Number(f.total_centavos);
        s.devolucionesCentavos += Number(f.devoluciones_centavos);
      }
      if (filas.length < pagina) break;
    }
    return s;
  }

  async hayActividad(): Promise<boolean> {
    return (await this.conteo('sync_log')) > 0;
  }

  /** `sync_uso_espacio` exige el JWT de una terminal (la service_role no tiene terminal_id). */
  async usoEspacio(): Promise<UsoEspacio | null> {
    const { anonKey, terminalCorreo, terminalPassword } = this.cred;
    if (!anonKey || !terminalCorreo || !terminalPassword) return null;
    const login = await this.pedir('/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: { apikey: anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: terminalCorreo, password: terminalPassword }),
    });
    const sesion = (await login.json()) as { access_token?: string };
    if (!login.ok || !sesion.access_token) return null;
    const r = await this.pedir('/rest/v1/rpc/sync_uso_espacio', {
      method: 'POST',
      headers: { apikey: anonKey, Authorization: `Bearer ${sesion.access_token}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { db_bytes: number; limite_bytes: number; porcentaje_usado: number };
    return { dbBytes: Number(j.db_bytes), limiteBytes: Number(j.limite_bytes), porcentaje: Number(j.porcentaje_usado) };
  }

  /**
   * SOLO staging: borra todo lo que hay en la nube de prueba (los datos sembrados no llevan el marcador de
   * `pruebas_limpiar()`). El orden respeta las FK; los agregados caen en cascada.
   */
  async limpiarTodo(log: (m: string) => void): Promise<void> {
    const tablas: [string, string][] = [
      ['tickets', 'id'], ['devoluciones', 'id'], ['historial_inventario', 'id'], ['movimientos_caja', 'id'], ['abonos_clientes', 'id'],
      ['turnos_caja', 'id'], ['productos', 'id'], ['productos_familia', 'id'], ['marcas', 'id'], ['departamentos', 'id'],
      ['proveedores', 'id'], ['clientes', 'id'], ['usuarios', 'id'], ['existencias', 'producto_id'],
      ['resumen_ventas_dia', 'fecha'], ['resumen_producto_dia', 'fecha'], ['ajustes', 'clave'],
      ['sync_log', 'servidor_seq'], ['sync_conflictos', 'id'], ['sync_alias', 'id'], ['sync_terminales', 'terminal_id'], ['sync_maximos', 'terminal_id'],
      ['rol_permisos', 'rol_id'], ['permisos', 'id'], ['roles', 'id'], ['impuestos', 'id'], ['unidades_medida', 'id'], ['cajas', 'id'],
    ];
    for (const [tabla, col] of tablas) {
      const r = await this.pedir(`/rest/v1/${tabla}?${col}=not.is.null`, { method: 'DELETE', headers: this.encabezados({ Prefer: 'return=minimal' }) });
      if (r.status >= 400) throw new Error(`No se pudo vaciar ${tabla}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
      await r.text();
      log(`  vaciada ${tabla}`);
    }
    const r = await this.pedir('/rest/v1/sync_mantenimiento?id=eq.1', {
      method: 'PATCH',
      headers: this.encabezados({ Prefer: 'return=minimal' }),
      body: JSON.stringify({ horizonte_purga: null, seq_purgado_hasta: 0, ultima_purga: null, ultimo_resultado: null }),
    });
    await r.text();
  }
}
