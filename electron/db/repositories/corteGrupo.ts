// =====================================================================
// Corte compartido entre cajas: lectura de la configuracion (ajustes `negocio_corte_terminal_<T>`), resumen del
// periodo del grupo, historial, validacion del efectivo disponible y rotacion de turnos. La logica de periodos
// (sin base de datos) vive en src/utils/corteGrupo.ts.
//
// Sin vinculos ni seguidores todo cae al calculo de siempre (v_turno_resumen del turno): `contexto()` devuelve null.
// Rendimiento: se cargan los turnos una vez por consulta; los tickets, abonos, movimientos y devoluciones se leen por
// turno (idx_tickets_turno, idx_abonos_turno, idx_movs_turno, idx_devoluciones_turno) y se filtran por hora en memoria.
// =====================================================================
import { sql, transaccion } from '../connection';
import { identidadActual, nuevoId, requiereIdentidad } from '../identidad';
import { ErrorNegocio } from './comun';
import { movimientosTurno, resumenTurno } from './turnosBase';
import {
  CLAVE_ETIQUETAS_CAJA,
  CalculoGrupos,
  claveCorteDe,
  compararFrontera,
  dentroDe,
  escribirConfigCorte,
  etiquetaCaja,
  leerConfigCorte,
  leerEtiquetas,
  liderActual,
  motivoNoPuedeSeguir,
  PREFIJO_CLAVE_CORTE,
  seguidoresDe,
  terminalDeClaveCorte,
  vinculoVigente,
  type ConfigCorteTerminal,
  type Frontera,
  type Segmento,
  type TurnoCorte,
} from '../../../src/utils/corteGrupo';
import { terminalDeId } from '../../../src/utils/idsGlobales';
import type { EstadoCorteGrupo, InfoGrupoCorte, MetodoPago, MovimientoCaja, ResumenTurno } from '../../../src/types/pos';

// ---------------------------------------------------------------------
// Configuracion
// ---------------------------------------------------------------------
export function leerMapaCorte(): Map<number, ConfigCorteTerminal> {
  const filas = sql("SELECT clave, valor FROM ajustes WHERE clave LIKE 'negocio\\_corte\\_terminal\\_%' ESCAPE '\\'").all() as {
    clave: string;
    valor: string;
  }[];
  const mapa = new Map<number, ConfigCorteTerminal>();
  for (const f of filas) {
    const t = terminalDeClaveCorte(f.clave);
    if (t !== null) mapa.set(t, leerConfigCorte(f.valor));
  }
  return mapa;
}

export function leerMapaEtiquetas(): Record<string, string> {
  return leerEtiquetas(sql('SELECT valor FROM ajustes WHERE clave = ?').pluck().get(CLAVE_ETIQUETAS_CAJA) as string | undefined);
}

function escribirAjuste(clave: string, valor: string): void {
  sql('INSERT INTO ajustes (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor').run(clave, valor);
}

function cargarTurnos(): TurnoCorte[] {
  const filas = sql(
    'SELECT id, abierto_en, cerrado_en, efectivo_contado_centavos, fondo_inicial_centavos FROM turnos_caja',
  ).all() as { id: number; abierto_en: string; cerrado_en: string | null; efectivo_contado_centavos: number | null; fondo_inicial_centavos: number }[];
  return filas.map((f) => ({
    id: f.id,
    terminal: terminalDeId(f.id),
    abiertoEn: f.abierto_en,
    cerradoEn: f.cerrado_en,
    contadoCentavos: f.efectivo_contado_centavos,
    fondoCentavos: f.fondo_inicial_centavos,
  }));
}

export interface ContextoCorte {
  calc: CalculoGrupos;
  etiquetas: Record<string, string>;
  etiqueta(terminal: number): string;
  eventos(turnoId: number): EventosTurno;
}

/** Contexto del calculo; null si ninguna caja sigue ni siguio a otra (todo funciona por turno, como siempre). */
export function contexto(): ContextoCorte | null {
  const mapa = leerMapaCorte();
  let hay = false;
  for (const c of mapa.values()) if (c.lider !== null || c.historial.length > 0) hay = true;
  if (!hay) return null;
  const etiquetas = leerMapaEtiquetas();
  const cache = new Map<number, EventosTurno>();
  return {
    calc: new CalculoGrupos(mapa, cargarTurnos()),
    etiquetas,
    etiqueta: (t) => etiquetaCaja(t, etiquetas),
    eventos(turnoId) {
      let e = cache.get(turnoId);
      if (!e) cache.set(turnoId, (e = leerEventos(turnoId)));
      return e;
    },
  };
}

// ---------------------------------------------------------------------
// Eventos de efectivo de un turno (con su hora)
// ---------------------------------------------------------------------
interface EventosTurno {
  pagos: { t: string; ticketId: number; metodo: MetodoPago | 'vales'; monto: number }[];
  abonos: { t: string; monto: number }[];
  movimientos: (MovimientoCaja & { turnoId: number })[];
  devoluciones: { t: string; monto: number }[];
}

function leerEventos(turnoId: number): EventosTurno {
  const pagos = sql(
    `SELECT k.id AS ticket_id, k.cerrado_en, p.metodo, p.monto_centavos
     FROM tickets k JOIN ticket_pagos p ON p.ticket_id = k.id
     WHERE k.turno_id = ? AND k.estado = 'cerrado'`,
  ).all(turnoId) as { ticket_id: number; cerrado_en: string; metodo: MetodoPago | 'vales'; monto_centavos: number }[];
  const abonos = sql(
    "SELECT creado_en, monto_centavos FROM abonos_clientes WHERE turno_id = ? AND metodo_pago = 'efectivo'",
  ).all(turnoId) as { creado_en: string; monto_centavos: number }[];
  const devoluciones = sql(
    `SELECT dv.creado_en, COALESCE(SUM(dd.monto_reembolso_centavos), 0) AS monto
     FROM devoluciones dv JOIN devolucion_detalles dd ON dd.devolucion_id = dv.id
     WHERE dv.turno_id = ? AND dv.metodo_reembolso = 'efectivo' GROUP BY dv.id`,
  ).all(turnoId) as { creado_en: string; monto: number }[];
  return {
    pagos: pagos.map((p) => ({ t: p.cerrado_en, ticketId: p.ticket_id, metodo: p.metodo, monto: p.monto_centavos })),
    abonos: abonos.map((a) => ({ t: a.creado_en, monto: a.monto_centavos })),
    movimientos: movimientosTurno(turnoId).map((m) => ({ ...m, turnoId })),
    devoluciones: devoluciones.map((d) => ({ t: d.creado_en, monto: d.monto })),
  };
}

// ---------------------------------------------------------------------
// Resumen de un periodo del grupo
// ---------------------------------------------------------------------
interface TotalesPeriodo {
  fondo: number;
  ventas: Record<'efectivo' | 'tarjeta' | 'transferencia' | 'vales' | 'credito', number>;
  abonos: number;
  entradas: number;
  salidas: number;
  devoluciones: number;
  tickets: number;
  movimientos: MovimientoCaja[];
  porCaja: InfoGrupoCorte['porCaja'];
  fondoPor: InfoGrupoCorte['fondoPor'];
  fondosDuplicados: InfoGrupoCorte['fondosDuplicados'];
}

function sumarPeriodo(ctx: ContextoCorte, segmentos: Segmento[]): TotalesPeriodo {
  const r: TotalesPeriodo = {
    fondo: 0,
    ventas: { efectivo: 0, tarjeta: 0, transferencia: 0, vales: 0, credito: 0 },
    abonos: 0,
    entradas: 0,
    salidas: 0,
    devoluciones: 0,
    tickets: 0,
    movimientos: [],
    porCaja: [],
    fondoPor: null,
    fondosDuplicados: [],
  };
  const inicioGrupo = segmentos[0]?.desde ?? null;
  const { contados, duplicados } = ctx.calc.fondos(segmentos, inicioGrupo);
  const porTerminal = new Map<number, { efectivo: number; ventas: number; tickets: Set<number> }>();
  const caja = (t: number) => {
    let c = porTerminal.get(t);
    if (!c) porTerminal.set(t, (c = { efectivo: 0, ventas: 0, tickets: new Set() }));
    return c;
  };
  for (const f of contados) {
    r.fondo += f.fondoCentavos;
    caja(f.terminal).efectivo += f.fondoCentavos;
  }
  const primero = [...contados].sort((a, b) => compararFrontera({ t: a.abiertoEn, id: a.id }, { t: b.abiertoEn, id: b.id }))[0];
  if (primero) r.fondoPor = { caja: ctx.etiqueta(primero.terminal), abiertoEn: primero.abiertoEn, montoCentavos: primero.fondoCentavos };
  r.fondosDuplicados = duplicados.map((d) => ({ caja: ctx.etiqueta(d.terminal), abiertoEn: d.abiertoEn, montoCentavos: d.fondoCentavos }));

  const tickets = new Set<number>();
  for (const s of segmentos) {
    const c = caja(s.terminal);
    const etiqueta = ctx.etiqueta(s.terminal);
    for (const turno of ctx.calc.turnosDelSegmento(s)) {
      const e = ctx.eventos(turno.id);
      for (const p of e.pagos) {
        if (!dentroDe(s, p.t)) continue;
        r.ventas[p.metodo] += p.monto;
        c.ventas += p.monto;
        if (p.metodo === 'efectivo') c.efectivo += p.monto;
        tickets.add(p.ticketId);
        c.tickets.add(p.ticketId);
      }
      for (const a of e.abonos) {
        if (!dentroDe(s, a.t)) continue;
        r.abonos += a.monto;
        c.efectivo += a.monto;
      }
      for (const d of e.devoluciones) {
        if (!dentroDe(s, d.t)) continue;
        r.devoluciones += d.monto;
        c.efectivo -= d.monto;
      }
      for (const m of e.movimientos) {
        if (!dentroDe(s, m.creadoEn)) continue;
        if (m.tipo === 'entrada') {
          r.entradas += m.montoCentavos;
          c.efectivo += m.montoCentavos;
        } else {
          r.salidas += m.montoCentavos;
          c.efectivo -= m.montoCentavos;
        }
        const { turnoId: _turno, ...mov } = m;
        r.movimientos.push({ ...mov, caja: etiqueta });
      }
    }
  }
  r.tickets = tickets.size;
  r.movimientos.sort((a, b) => (a.creadoEn < b.creadoEn ? -1 : a.creadoEn > b.creadoEn ? 1 : a.id - b.id));
  r.porCaja = [...porTerminal.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, v]) => ({ caja: ctx.etiqueta(t), efectivoCentavos: v.efectivo, ventasCentavos: v.ventas, tickets: v.tickets.size }));
  return r;
}

interface FilaTurnoGrupo {
  id: number;
  estado: 'abierto' | 'cerrado';
  abierto_en: string;
  cerrado_en: string | null;
  efectivo_contado_centavos: number | null;
}

function filaTurno(turnoId: number): FilaTurnoGrupo {
  const f = sql('SELECT id, estado, abierto_en, cerrado_en, efectivo_contado_centavos FROM turnos_caja WHERE id = ?').get(turnoId) as
    | FilaTurnoGrupo
    | undefined;
  if (!f) throw new ErrorNegocio('Turno no encontrado');
  return f;
}

function ticketsEnEspera(turnoId: number): number {
  return sql(
    `SELECT COUNT(*) FROM tickets t WHERE t.turno_id = ? AND t.estado = 'abierto'
       AND EXISTS (SELECT 1 FROM ticket_detalles d WHERE d.ticket_id = t.id)`,
  )
    .pluck()
    .get(turnoId) as number;
}

function armarResumen(ctx: ContextoCorte, turno: FilaTurnoGrupo, lider: number, segmentos: Segmento[], fin: Frontera | null): ResumenTurno {
  const s = sumarPeriodo(ctx, segmentos);
  const esperado = s.fondo + s.ventas.efectivo + s.abonos + s.entradas - s.salidas - s.devoluciones;
  const contado = fin ? turno.efectivo_contado_centavos : null;
  const inicio = segmentos[0]?.desde ?? null;
  // Quien hizo el corte anterior del grupo (para "desde el corte de B a las 14:05")
  const previo = inicio ? ctx.calc.cortes.find((c) => c.cerradoEn === inicio && ctx.calc.liderEn(c.terminal, c.cerradoEn) === lider) : undefined;
  const cajas = [...new Set(segmentos.map((x) => x.terminal))].sort((a, b) => a - b);
  return {
    turnoId: turno.id,
    estado: turno.estado,
    abiertoEn: inicio ?? turno.abierto_en,
    cerradoEn: turno.cerrado_en,
    fondoInicialCentavos: s.fondo,
    ventasEfectivoCentavos: s.ventas.efectivo,
    ventasTarjetaCentavos: s.ventas.tarjeta,
    ventasTransferenciaCentavos: s.ventas.transferencia,
    ventasValesCentavos: s.ventas.vales,
    ventasCreditoCentavos: s.ventas.credito,
    abonosEfectivoCentavos: s.abonos,
    entradasCentavos: s.entradas,
    salidasCentavos: s.salidas,
    devolucionesEfectivoCentavos: s.devoluciones,
    efectivoEsperadoCentavos: esperado,
    efectivoContadoCentavos: contado,
    diferenciaCentavos: contado === null ? null : contado - esperado,
    numeroTickets: s.tickets,
    totalVentasCentavos: s.ventas.efectivo + s.ventas.tarjeta + s.ventas.transferencia + s.ventas.vales + s.ventas.credito,
    ticketsEnEspera: turno.estado === 'abierto' ? ticketsEnEspera(turno.id) : 0,
    grupo: {
      lider: ctx.etiqueta(lider),
      cajas: cajas.map((t) => ctx.etiqueta(t)),
      desde: inicio,
      ultimoCortePor: previo ? ctx.etiqueta(previo.terminal) : null,
      porCaja: s.porCaja,
      fondoPor: s.fondoPor,
      fondosDuplicados: s.fondosDuplicados,
      movimientos: s.movimientos,
    },
  };
}

/** Periodo (o null si es el calculo de siempre) del turno ABIERTO de una terminal. */
function periodoAbierto(ctx: ContextoCorte, turno: FilaTurnoGrupo): { lider: number; segmentos: Segmento[] } | null {
  const terminal = terminalDeId(turno.id);
  const lider = ctx.calc.liderEn(terminal, null);
  const segmentos = ctx.calc.periodo(lider, null);
  if (ctx.calc.esTrivial(segmentos, terminal, turno.abierto_en)) return null;
  return { lider, segmentos };
}

/** Periodo de un corte CERRADO (null si se calcula por turno, como siempre). */
function periodoCorte(ctx: ContextoCorte, turno: FilaTurnoGrupo): { lider: number; segmentos: Segmento[]; fin: Frontera } | null {
  if (turno.estado !== 'cerrado' || turno.cerrado_en === null || turno.efectivo_contado_centavos === null) return null;
  const terminal = terminalDeId(turno.id);
  const fin: Frontera = { t: turno.cerrado_en, id: turno.id };
  const lider = ctx.calc.liderEn(terminal, turno.cerrado_en);
  const segmentos = ctx.calc.periodo(lider, fin);
  if (ctx.calc.esTrivial(segmentos, terminal, turno.abierto_en)) return null;
  return { lider, segmentos, fin };
}

/** Resumen del turno abierto: el del periodo del grupo si la caja comparte corte; si no, el de siempre. */
export function resumenActual(turnoId: number, ctx: ContextoCorte | null = contexto()): ResumenTurno {
  if (!ctx) return resumenTurno(turnoId);
  const turno = filaTurno(turnoId);
  const p: { lider: number; segmentos: Segmento[]; fin?: Frontera } | null =
    turno.estado === 'abierto' ? periodoAbierto(ctx, turno) : periodoCorte(ctx, turno);
  if (!p) return resumenTurno(turnoId);
  return armarResumen(ctx, turno, p.lider, p.segmentos, p.fin ?? null);
}

/** Resumen de un corte (o turno) cerrado. */
export function resumenCorte(turnoId: number, ctx: ContextoCorte | null = contexto()): ResumenTurno {
  return resumenActual(turnoId, ctx);
}

/** Movimientos de efectivo que se ven en "Turno actual": los del periodo del grupo (con su caja) o los del turno. */
export function movimientosActuales(turnoId: number): MovimientoCaja[] {
  const ctx = contexto();
  if (!ctx) return movimientosTurno(turnoId);
  const r = resumenActual(turnoId, ctx);
  return r.grupo?.movimientos ?? movimientosTurno(turnoId);
}

/** Efectivo esperado contra el que se validan salidas, pagos a proveedor y reembolsos. */
export function efectivoDisponible(turnoId: number): number {
  return resumenActual(turnoId).efectivoEsperadoCentavos;
}

// ---------------------------------------------------------------------
// Historial y ultimo corte
// ---------------------------------------------------------------------
/**
 * ¿El corte `c` es de la caja `terminal`? Los propios siempre; los de otra caja solo si en ese momento las dos estaban
 * en el mismo grupo (mismo lider). Asi una caja que se une no hereda los cortes viejos del lider y una que se sale
 * conserva los de cuando era miembro, pero no los posteriores.
 */
function esCorteDe(ctx: ContextoCorte, terminal: number, c: { terminal: number; cerradoEn: string | null }): boolean {
  if (c.terminal === terminal) return true;
  return ctx.calc.liderEn(c.terminal, c.cerradoEn) === ctx.calc.liderEn(terminal, c.cerradoEn);
}

/** Turnos cerrados que forman el historial de la caja de `terminal` (ids). null = historial de siempre (por caja). */
export function cortesDelHistorial(ctx: ContextoCorte, terminal: number): Set<number> | null {
  if (!ctx.calc.participa(terminal)) return null;
  const ids = new Set<number>();
  for (const c of ctx.calc.cortes) if (esCorteDe(ctx, terminal, c)) ids.add(c.id);
  // Cierres propios sin conteo de antes de participar en un grupo (turnos historicos); las rotaciones no se listan
  const inicio = ctx.calc.inicioParticipacion(terminal);
  for (const t of ctx.calc.turnosDe(terminal)) {
    if (t.cerradoEn !== null && t.contadoCentavos === null && inicio !== null && t.cerradoEn <= inicio) ids.add(t.id);
  }
  return ids;
}

/** Ultimo corte con conteo del grupo de la terminal (para sugerir el fondo). null = el calculo de siempre. */
export function ultimoCorteGrupo(ctx: ContextoCorte, terminal: number): number | null {
  if (!ctx.calc.participa(terminal)) return null;
  for (let i = ctx.calc.cortes.length - 1; i >= 0; i--) {
    const c = ctx.calc.cortes[i];
    if (esCorteDe(ctx, terminal, c)) return c.id;
  }
  return null;
}

/** ¿La terminal puede ver el corte `turnoId`? (el de su caja o uno de su grupo) */
export function corteVisible(ctx: ContextoCorte | null, terminal: number, turnoId: number): boolean {
  if (!ctx) return false;
  return cortesDelHistorial(ctx, terminal)?.has(turnoId) ?? false;
}

export function etiquetaDeTurno(ctx: ContextoCorte | null, turnoId: number): string | null {
  return ctx ? ctx.etiqueta(terminalDeId(turnoId)) : null;
}

// ---------------------------------------------------------------------
// Fondo unico del periodo
// ---------------------------------------------------------------------
/** Si otra caja del grupo ya registro el fondo de este periodo, quien y cuando (al abrir turno se deja en 0). */
export function fondoYaRegistrado(terminal: number): { caja: string; abiertoEn: string; montoCentavos: number } | null {
  const ctx = contexto();
  if (!ctx) return null;
  const lider = ctx.calc.liderEn(terminal, null);
  const segmentos = ctx.calc.periodo(lider, null);
  if (segmentos.length === 1 && segmentos[0].terminal === terminal) return null;
  const { contados } = ctx.calc.fondos(segmentos, segmentos[0]?.desde ?? null);
  const ajeno = contados
    .filter((t) => t.terminal !== terminal)
    .sort((a, b) => compararFrontera({ t: a.abiertoEn, id: a.id }, { t: b.abiertoEn, id: b.id }))[0];
  return ajeno ? { caja: ctx.etiqueta(ajeno.terminal), abiertoEn: ajeno.abiertoEn, montoCentavos: ajeno.fondoCentavos } : null;
}

// ---------------------------------------------------------------------
// Rotacion automatica del turno propio
// ---------------------------------------------------------------------
/**
 * ¿Hay que cerrar el turno abierto de esta caja y abrir otro? Si otra caja del grupo hizo un corte despues de que se
 * abrio, o si esta caja dejo de seguir un corte despues de abrirlo (lo de antes es del grupo, lo de despues es propio).
 */
export function motivoRotacion(turnoId: number): string | null {
  const ctx = contexto();
  if (!ctx) return null;
  const turno = filaTurno(turnoId);
  if (turno.estado !== 'abierto') return null;
  const terminal = terminalDeId(turno.id);
  const ajenos = ctx.calc.cortesAjenosDespues(terminal, turno.abierto_en);
  if (ajenos.length > 0) {
    const ultimo = ajenos[ajenos.length - 1];
    return `Corte de la caja ${ctx.etiqueta(ultimo.terminal)} (${ultimo.cerradoEn})`;
  }
  const salida = ctx.calc.ventanas(terminal).find((w) => w.hasta !== null && w.hasta > turno.abierto_en);
  if (salida) return `Esta caja volvió a corte propio (${salida.hasta})`;
  return null;
}

/** Tickets abiertos con productos en el turno (no se rota con una venta a medias o en espera). */
export function ticketsConLineas(turnoId: number): number {
  return ticketsEnEspera(turnoId);
}

/**
 * Cierra el turno abierto SIN conteo (no es un corte: el corte lo hizo otra caja del grupo) y abre otro con fondo 0
 * y el mismo usuario, en una sola transaccion. Los tickets abiertos vacios del turno viejo se descartan.
 * El cierre (UPDATE) y la apertura (INSERT) se encolan en ese orden y con ids crecientes: suben y bajan en ese orden.
 */
export function rotarTurnoPorCorte(turnoId: number): { anterior: number; nuevo: number } | null {
  return transaccion(() => {
    const t = sql("SELECT id, caja_id, usuario_apertura_id FROM turnos_caja WHERE id = ? AND estado = 'abierto'").get(turnoId) as
      | { id: number; caja_id: number; usuario_apertura_id: number }
      | undefined;
    if (!t || !motivoRotacion(turnoId)) return null;
    if (ticketsConLineas(turnoId) > 0) throw new ErrorNegocio('Hay tickets con productos en el turno: la rotacion se aplaza');
    sql(
      `DELETE FROM tickets WHERE turno_id = ? AND estado = 'abierto'
         AND NOT EXISTS (SELECT 1 FROM ticket_detalles d WHERE d.ticket_id = tickets.id)
         AND NOT EXISTS (SELECT 1 FROM ticket_pagos p WHERE p.ticket_id = tickets.id)`,
    ).run(turnoId);
    const cerrado = sql(
      `UPDATE turnos_caja SET estado = 'cerrado', cerrado_en = datetime('now','localtime'),
         usuario_cierre_id = NULL, efectivo_contado_centavos = NULL
       WHERE id = ? AND estado = 'abierto'`,
    ).run(turnoId);
    if (cerrado.changes === 0) return null;
    const nuevo = nuevoId('turnos_caja');
    sql('INSERT INTO turnos_caja (id, caja_id, usuario_apertura_id, fondo_inicial_centavos) VALUES (?, ?, ?, 0)').run(
      nuevo,
      t.caja_id,
      t.usuario_apertura_id,
    );
    return { anterior: turnoId, nuevo };
  });
}

// ---------------------------------------------------------------------
// Configuracion desde Sincronizacion
// ---------------------------------------------------------------------
function terminalesConocidas(mapa: Map<number, ConfigCorteTerminal>, etiquetas: Record<string, string>, propia: number): number[] {
  const set = new Set<number>([propia, ...mapa.keys(), ...Object.keys(etiquetas).map(Number)]);
  for (const c of mapa.values()) {
    if (c.lider !== null) set.add(c.lider);
    for (const h of c.historial) set.add(h.lider);
  }
  const filas = sql('SELECT DISTINCT id >> 40 AS t FROM turnos_caja WHERE id > 0').pluck().all() as number[];
  for (const t of filas) set.add(t);
  return [...set].filter((t) => Number.isInteger(t) && t >= 0).sort((a, b) => a - b);
}

export function estadoCorteGrupo(): EstadoCorteGrupo {
  const { terminalId: propia } = requiereIdentidad();
  const mapa = leerMapaCorte();
  const etiquetas = leerMapaEtiquetas();
  const et = (t: number) => etiquetaCaja(t, etiquetas);
  const propio = mapa.get(propia);
  const vigente = vinculoVigente(mapa, propia);
  const lider = liderActual(mapa, propia);
  const grupo = [lider, ...seguidoresDe(mapa, lider)];
  return {
    terminal: propia,
    etiqueta: et(propia),
    sigueA: propio?.lider ?? null,
    sigueAEtiqueta: propio?.lider != null ? et(propio.lider) : null,
    desde: propio?.lider != null ? propio.desde : null,
    vinculoVigente: propio?.lider == null || vigente !== null,
    seguidores: seguidoresDe(mapa, propia).map(et),
    grupo: grupo.length > 1 ? grupo.map(et) : [],
    opciones: terminalesConocidas(mapa, etiquetas, propia)
      .filter((t) => t !== propia)
      .map((t) => {
        const motivo = motivoNoPuedeSeguir(mapa, propia, t);
        return { terminal: t, etiqueta: et(t), disponible: motivo === null, motivo };
      }),
  };
}

function ahora(): string {
  return sql("SELECT datetime('now','localtime')").pluck().get() as string;
}

/** Ultimo cierre (cualquiera) de los turnos de esta terminal, o su ultima salida de un grupo: el ancla al unirse. */
function anclaPropia(terminal: number, cfg: ConfigCorteTerminal | undefined): string | null {
  let ancla = sql('SELECT MAX(cerrado_en) FROM turnos_caja WHERE id >= ? AND id < ? AND cerrado_en IS NOT NULL')
    .pluck()
    .get(terminal * 2 ** 40, (terminal + 1) * 2 ** 40) as string | null;
  for (const h of cfg?.historial ?? []) if (ancla === null || h.hasta! > ancla) ancla = h.hasta;
  return ancla;
}

/**
 * Esta terminal sigue el corte de `lider` (null = vuelve a corte propio). Solo escribe la clave de ESTA terminal.
 * Al dejar un grupo, el vinculo pasa al historial con su `hasta`: lo anterior sigue contando en el grupo.
 */
export function configurarCorteGrupo(lider: number | null): EstadoCorteGrupo {
  const { terminalId: propia, serie } = requiereIdentidad();
  transaccion(() => {
    const mapa = leerMapaCorte();
    const actual = mapa.get(propia) ?? { lider: null, desde: null, ancla: null, historial: [] };
    if (lider === actual.lider) return;
    if (lider !== null) {
      const motivo = motivoNoPuedeSeguir(mapa, propia, lider);
      if (motivo) throw new ErrorNegocio(motivo);
    }
    const momento = ahora();
    const historial = [...actual.historial];
    if (actual.lider !== null && actual.desde !== null) {
      historial.push({ lider: actual.lider, desde: actual.desde, ancla: actual.ancla, hasta: momento });
    }
    const nuevo: ConfigCorteTerminal =
      lider === null
        ? { lider: null, desde: momento, ancla: null, historial }
        : { lider, desde: momento, ancla: anclaPropia(propia, { ...actual, historial }), historial };
    escribirAjuste(claveCorteDe(propia), escribirConfigCorte(nuevo));
    // La etiqueta de esta caja en las demas es su serie de folios. Solo se escribe si difiere de la letra de su
    // terminal (0 -> A, 1 -> B...): en una instalacion normal la clave compartida ni se toca y no hay choques.
    const etiquetas = leerMapaEtiquetas();
    if (etiquetaCaja(propia, etiquetas) !== serie) {
      escribirAjuste(CLAVE_ETIQUETAS_CAJA, JSON.stringify({ ...etiquetas, [String(propia)]: serie }));
    }
  });
  return estadoCorteGrupo();
}

/** Para pruebas y diagnostico: terminal de esta PC (o null sin identidad). */
export function terminalPropia(): number | null {
  return identidadActual()?.terminalId ?? null;
}

export { PREFIJO_CLAVE_CORTE };
