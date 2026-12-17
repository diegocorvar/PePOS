// Dos formas de hablar con el backend de sincronizacion, con la misma interfaz:
//   local   -> PGlite (Postgres real en WASM) con las migraciones de supabase/. Simula el JWT de PostgREST
//              (set local role + request.jwt.claims). No necesita red ni credenciales.
//   staging -> Supabase de verdad por REST (GoTrue + PostgREST) con JWTs reales de cada terminal.
//
// Sujetos: 'anon' | 't0' | 't1' | 'sinTerminal' | 'dueno' | 'servicio'
//   dueno = usuario de la app web (app_metadata.rol_web = 'dueno'), sin terminal_id
//   sinTerminal = usuario autenticado SIN app_metadata.terminal_id (con user_metadata.terminal_id = 0 a proposito:
//   user_metadata lo edita el propio usuario y jamas debe contar).
import fs from 'node:fs';
import path from 'node:path';

export const SUJETOS = ['anon', 't0', 't1', 'sinTerminal', 'dueno', 'servicio'];

function normalizar(v) {
  return JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? Number(x) : x)));
}

function clausulas(filtros, inicio = 1) {
  const ops = { eq: '=', gte: '>=', lte: '<=', gt: '>', lt: '<' };
  const partes = [];
  const params = [];
  for (const [col, cond] of Object.entries(filtros ?? {})) {
    const c = typeof cond === 'object' && cond !== null ? cond : { eq: cond };
    for (const [op, val] of Object.entries(c)) {
      params.push(val);
      partes.push(`"${col}" ${ops[op]} $${inicio + params.length - 1}`);
    }
  }
  return { where: partes.length ? ' where ' + partes.join(' and ') : '', params };
}

// ---------------------------------------------------------------------
export async function crearBackendLocal({ raiz }) {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  const dirMig = path.join(raiz, 'supabase', 'migrations');
  for (const f of fs.readdirSync(dirMig).filter((x) => x.endsWith('.sql')).sort()) {
    await db.exec(fs.readFileSync(path.join(dirMig, f), 'utf8'));
  }
  await db.exec(fs.readFileSync(path.join(raiz, 'supabase', 'tests', 'pruebas_utilidades.sql'), 'utf8'));

  const claims = {
    anon: { role: 'anon' },
    t0: { role: 'authenticated', app_metadata: { terminal_id: 0 } },
    t1: { role: 'authenticated', app_metadata: { terminal_id: 1 } },
    sinTerminal: { role: 'authenticated', app_metadata: {}, user_metadata: { terminal_id: 0 } },
    dueno: { role: 'authenticated', app_metadata: { rol_web: 'dueno' } },
    servicio: { role: 'service_role' },
  };
  const rolPg = { anon: 'anon', t0: 'authenticated', t1: 'authenticated', sinTerminal: 'authenticated', dueno: 'authenticated', servicio: null };

  async function enSesion(sujeto, fn) {
    await db.exec('begin');
    try {
      await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims[sujeto])]);
      if (rolPg[sujeto]) await db.exec(`set local role ${rolPg[sujeto]}`);
      const r = await fn();
      await db.exec('commit');
      return r;
    } catch (e) {
      await db.exec('rollback');
      throw e;
    }
  }

  return {
    modo: 'local',
    tieneSujeto: () => true,
    async rpc(sujeto, fn, args = {}) {
      const nombres = Object.keys(args);
      const params = nombres.map((k) => (typeof args[k] === 'object' && args[k] !== null ? JSON.stringify(args[k]) : args[k]));
      const llamada = `${fn}(${nombres.map((k, i) => `${k} => $${i + 1}`).join(', ')})`;
      try {
        const r = await enSesion(sujeto, () => db.query(`select ${llamada} as r`, params));
        return { datos: normalizar(r.rows[0].r), error: null };
      } catch (e) {
        return { datos: null, error: { code: e.code ?? '?', message: e.message } };
      }
    },
    // Lectura directa de una tabla como ese sujeto (debe fallar o venir vacia salvo servicio)
    async leerComo(sujeto, tabla, limite = 5) {
      try {
        const r = await enSesion(sujeto, () => db.query(`select to_jsonb(t) as r from public.${tabla} t limit ${limite}`));
        return { filas: normalizar(r.rows.map((x) => x.r)), error: null };
      } catch (e) {
        return { filas: [], error: { code: e.code ?? '?', message: e.message } };
      }
    },
    async escribirComo(sujeto, tabla, fila) {
      const cols = Object.keys(fila);
      try {
        await enSesion(sujeto, () => db.query(
          `insert into public.${tabla} (${cols.join(',')}) values (${cols.map((_c, i) => `$${i + 1}`).join(',')})`, cols.map((c) => fila[c])));
        return { error: null };
      } catch (e) {
        return { error: { code: e.code ?? '?', message: e.message } };
      }
    },
    async leer(tabla, filtros = {}, { orden = '', limite = 1000 } = {}) {
      const { where, params } = clausulas(filtros);
      const r = await db.query(`select to_jsonb(t) as r from public.${tabla} t${where.replace(/"(\w+)"/g, 't."$1"')}${orden ? ' order by ' + orden : ''} limit ${limite}`, params);
      return normalizar(r.rows.map((x) => x.r));
    },
    async columnasVistas() {
      const r = await db.query(`select c.relname as vista, a.attname as columna from pg_class c join pg_namespace n on n.oid = c.relnamespace
        join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
        where n.nspname = 'public' and c.relkind = 'v' and c.relname like 'v\\_web\\_%'`);
      return r.rows;
    },
    async cerrar() { await db.close(); },
  };
}

// ---------------------------------------------------------------------
export async function crearBackendStaging(env) {
  const url = (env.SUPABASE_URL ?? '').replace(/\/+$/, '');
  const anon = env.SUPABASE_ANON_KEY;
  const servicioKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anon) throw new Error('Faltan SUPABASE_URL y SUPABASE_ANON_KEY en .env.staging.local');
  if (!servicioKey) throw new Error('Falta SUPABASE_SERVICE_ROLE_KEY (solo para pruebas desde tu PC: lectura de verificacion y purga)');

  const cuentas = {
    t0: [env.PEPOS_T0_EMAIL, env.PEPOS_T0_PASSWORD],
    t1: [env.PEPOS_T1_EMAIL, env.PEPOS_T1_PASSWORD],
    sinTerminal: [env.PEPOS_SIN_TERMINAL_EMAIL, env.PEPOS_SIN_TERMINAL_PASSWORD],
    dueno: [env.PEPOS_WEB_EMAIL, env.PEPOS_WEB_PASSWORD],
  };
  const tokens = {};
  async function token(sujeto) {
    if (sujeto === 'anon') return anon;
    if (sujeto === 'servicio') return servicioKey;
    if (tokens[sujeto]) return tokens[sujeto];
    const [email, password] = cuentas[sujeto];
    if (!email || !password) throw new Error(`Faltan las credenciales de ${sujeto} en .env.staging.local`);
    const r = await fetch(`${url}/auth/v1/token?grant_type=password`, {
      method: 'POST', headers: { apikey: anon, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(`No se pudo iniciar sesion como ${sujeto}: ${j.error_description ?? j.msg ?? r.status}`);
    tokens[sujeto] = j.access_token;
    return j.access_token;
  }
  async function http(sujeto, metodo, ruta, cuerpo, extra = {}) {
    const apikey = sujeto === 'servicio' ? servicioKey : anon;
    const r = await fetch(`${url}${ruta}`, {
      method: metodo,
      headers: { apikey, Authorization: `Bearer ${await token(sujeto)}`, 'Content-Type': 'application/json', ...extra },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    const texto = await r.text();
    let datos = null;
    try { datos = texto ? JSON.parse(texto) : null; } catch { datos = texto; }
    return { status: r.status, datos };
  }
  function filtroRest(filtros) {
    const partes = [];
    for (const [col, cond] of Object.entries(filtros ?? {})) {
      const c = typeof cond === 'object' && cond !== null ? cond : { eq: cond };
      for (const [op, val] of Object.entries(c)) partes.push(`${col}=${op}.${val}`);
    }
    return partes.join('&');
  }
  const errDe = (r) => (r.status >= 400 ? { code: r.datos?.code ?? String(r.status), message: r.datos?.message ?? JSON.stringify(r.datos) } : null);

  return {
    modo: 'staging',
    tieneSujeto: (s) => s !== 'dueno' || Boolean(cuentas.dueno[0] && cuentas.dueno[1]),
    async rpc(sujeto, fn, args = {}) {
      const r = await http(sujeto, 'POST', `/rest/v1/rpc/${fn}`, args);
      const error = errDe(r);
      return { datos: error ? null : r.datos, error };
    },
    async leerComo(sujeto, tabla, limite = 5) {
      const r = await http(sujeto, 'GET', `/rest/v1/${tabla}?select=*&limit=${limite}`);
      const error = errDe(r);
      return { filas: error || !Array.isArray(r.datos) ? [] : r.datos, error };
    },
    async escribirComo(sujeto, tabla, fila) {
      const r = await http(sujeto, 'POST', `/rest/v1/${tabla}`, fila, { Prefer: 'return=minimal' });
      return { error: errDe(r) };
    },
    async leer(tabla, filtros = {}, { orden = '', limite = 1000 } = {}) {
      const q = [filtroRest(filtros), orden ? `order=${orden.replace(/ desc/i, '.desc').replace(/ asc/i, '.asc')}` : '', `limit=${limite}`].filter(Boolean).join('&');
      const r = await http('servicio', 'GET', `/rest/v1/${tabla}?select=*&${q}`);
      if (r.status >= 400) throw new Error(`leer ${tabla}: ${JSON.stringify(r.datos)}`);
      return r.datos;
    },
    async columnasVistas() {
      const r = await fetch(`${url}/rest/v1/`, { headers: { apikey: servicioKey, Authorization: `Bearer ${servicioKey}`, Accept: 'application/openapi+json' } });
      const j = await r.json();
      const out = [];
      for (const [vista, def] of Object.entries(j.definitions ?? j.components?.schemas ?? {})) {
        if (!vista.startsWith('v_web_')) continue;
        for (const columna of Object.keys(def.properties ?? {})) out.push({ vista, columna });
      }
      return out;
    },
    async cerrar() {},
  };
}
