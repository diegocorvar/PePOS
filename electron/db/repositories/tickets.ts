// =====================================================================
// Tickets: lineas, precios, espera y CIERRE DE VENTA (transaccion ACID).
//
// Convenciones del esquema:
//  - ticket_detalles.cantidad esta en UNIDADES BASE (ya multiplicada por el
//    factor_conversion del codigo escaneado) y precio_unitario es por unidad base.
//  - Totales, impuestos y cambio NO se almacenan: salen de las vistas.
//  - Los triggers impiden editar lineas/pagos de tickets no abiertos y exigen
//    que al cerrar los pagos cuadren exactamente con el total.
// =====================================================================
import { sql, transaccion } from '../connection';
import { nuevoId, serieActual } from '../identidad';
import { CODIGO_ARTICULO_COMUN, ErrorNegocio, bool, esEntero, redondear6, textoONulo } from './comun';
import { registrarMovimiento } from './inventario';
import { buscarCodigoSinCeros, productoBusquedaPorId } from './productos';
import { saldoCliente } from './clientes';
import { formatoFolio, formatoMoneda } from '../../../src/utils/format';
import { articulosDeLinea, esPorPeso } from '../../../src/utils/cantidades';
import type {
  CobroInput,
  LineaTicket,
  MetodoPago,
  ResultadoAgregar,
  TicketEnEspera,
  TicketVista,
  TipoPrecio,
  TipoVenta,
  TotalesTicket,
  UltimaVenta,
} from '../../../src/types/pos';

export interface ContextoCaja {
  turnoId: number;
  usuarioId: number;
}

interface FilaProducto {
  id: number;
  nombre_completo: string;
  tipo_venta: TipoVenta;
  activo: number;
  precio_costo_centavos: number;
  precio_venta_centavos: number;
  precio_mayoreo_centavos: number;
  cantidad_mayoreo: number;
  permite_decimales: number;
  unidad_clave: string;
}

interface FilaCodigo {
  id: number;
  producto_id: number;
  factor_conversion: number;
  precio_venta_centavos: number | null;
}

interface PrecioCalculado {
  precioUnitario: number;
  descuento: number;
  tipo: TipoPrecio;
  promocionId: number | null;
}

const SELECT_PRODUCTO = `
  SELECT p.id, v.nombre_completo, p.tipo_venta, p.activo, p.precio_costo_centavos, p.precio_venta_centavos,
         p.precio_mayoreo_centavos, p.cantidad_mayoreo, u.permite_decimales, u.clave AS unidad_clave
  FROM v_productos p
  JOIN v_productos_busqueda v ON v.producto_id = p.id
  JOIN unidades_medida u      ON u.id = p.unidad_medida_id
  WHERE p.id = ?`;

function producto(id: number): FilaProducto {
  const p = sql(SELECT_PRODUCTO).get(id) as FilaProducto | undefined;
  if (!p) throw new ErrorNegocio('Producto no encontrado');
  return p;
}

function codigoPorId(id: number | null): FilaCodigo | null {
  if (id === null) return null;
  return (
    (sql('SELECT id, producto_id, factor_conversion, precio_venta_centavos FROM producto_codigos WHERE id = ?').get(
      id,
    ) as FilaCodigo | undefined) ?? null
  );
}

/**
 * Precio de una linea segun su cantidad en unidades base. Prioridad:
 *  1. Codigo con precio propio (ej. caja de 24 a $390): el importe debe ser
 *     exactamente presentaciones x precio. Como precio_unitario es entero por
 *     unidad base, se usa ceil(precio/factor) y la diferencia de redondeo se
 *     registra como descuento_centavos (siempre >= 0).
 *  2. Promocion por cantidad vigente.
 *  3. Mayoreo (cantidad_mayoreo > 0).
 *  4. Precio normal.
 */
export function calcularPrecio(p: FilaProducto, codigo: FilaCodigo | null, cantidadBase: number): PrecioCalculado {
  if (codigo && codigo.precio_venta_centavos !== null) {
    const factor = codigo.factor_conversion;
    const presentaciones = cantidadBase / factor;
    const importeObjetivo = Math.round(presentaciones * codigo.precio_venta_centavos);
    const precioUnitario = Math.ceil(codigo.precio_venta_centavos / factor);
    const bruto = Math.round(cantidadBase * precioUnitario);
    return { precioUnitario, descuento: Math.max(0, bruto - importeObjetivo), tipo: 'normal', promocionId: null };
  }

  const promo = sql(
    `SELECT id, precio_unitario_centavos FROM promociones_cantidad
     WHERE producto_id = ? AND activa = 1 AND cantidad_desde <= ?
       AND (cantidad_hasta IS NULL OR cantidad_hasta >= ?)
     ORDER BY cantidad_desde DESC LIMIT 1`,
  ).get(p.id, cantidadBase, cantidadBase) as { id: number; precio_unitario_centavos: number } | undefined;
  if (promo) {
    return { precioUnitario: promo.precio_unitario_centavos, descuento: 0, tipo: 'promocion', promocionId: promo.id };
  }

  if (p.cantidad_mayoreo > 0 && p.precio_mayoreo_centavos > 0 && cantidadBase >= p.cantidad_mayoreo) {
    return { precioUnitario: p.precio_mayoreo_centavos, descuento: 0, tipo: 'mayoreo', promocionId: null };
  }
  return { precioUnitario: p.precio_venta_centavos, descuento: 0, tipo: 'normal', promocionId: null };
}

// ---------------------------------------------------------------------
// Lectura
// ---------------------------------------------------------------------
interface FilaTicket {
  id: number;
  folio: number | null;
  serie: string;
  turno_id: number;
  alias_espera: string | null;
  estado: 'abierto' | 'cerrado' | 'cancelado';
  cliente_id: number | null;
  creado_en: string;
}

function filaTicket(id: number): FilaTicket {
  const t = sql(
    'SELECT id, folio, serie, turno_id, alias_espera, estado, cliente_id, creado_en FROM tickets WHERE id = ?',
  ).get(id) as FilaTicket | undefined;
  if (!t) throw new ErrorNegocio('Ticket no encontrado');
  return t;
}

function totalesTicket(ticketId: number): Omit<TotalesTicket, 'articulos'> {
  const t = sql(
    'SELECT subtotal_centavos, impuestos_centavos, total_centavos FROM v_tickets_totales WHERE ticket_id = ?',
  ).get(ticketId) as { subtotal_centavos: number; impuestos_centavos: number; total_centavos: number } | undefined;
  return {
    subtotalCentavos: t?.subtotal_centavos ?? 0,
    impuestosCentavos: t?.impuestos_centavos ?? 0,
    totalCentavos: t?.total_centavos ?? 0,
  };
}

/** Ticket del turno, abierto y con productos: es el unico caso en que F12 muestra el cobro. */
export function ticketCobrable(ticketId: number, turnoId: number): boolean {
  return (
    sql(
      `SELECT 1 FROM tickets t WHERE t.id = ? AND t.turno_id = ? AND t.estado = 'abierto'
        AND EXISTS (SELECT 1 FROM ticket_detalles d WHERE d.ticket_id = t.id)`,
    )
      .pluck()
      .get(ticketId, turnoId) === 1
  );
}

export function obtenerTicket(ticketId: number): TicketVista {
  const t = filaTicket(ticketId);
  const filas = sql(
    `SELECT d.id, d.producto_id, d.descripcion_snapshot, d.cantidad, COALESCE(c.factor_conversion, 1) AS factor,
            c.descripcion_presentacion, p.tipo_venta, u.clave AS unidad_clave, d.precio_unitario_centavos,
            d.descuento_centavos, d.tipo_precio_aplicado, vt.total_centavos,
            COALESCE(c.codigo_barras,
              (SELECT pc.codigo_barras FROM producto_codigos pc WHERE pc.producto_id = d.producto_id AND pc.es_principal = 1)) AS codigo,
            CASE WHEN p.controla_inventario = 1 AND p.tipo_venta <> 'paquete' THEN p.inventario_actual END AS existencia
     FROM v_detalle_totales vt
     JOIN ticket_detalles d      ON d.id = vt.ticket_detalle_id
     JOIN v_productos p          ON p.id = d.producto_id
     JOIN unidades_medida u      ON u.id = p.unidad_medida_id
     LEFT JOIN producto_codigos c ON c.id = d.codigo_id
     WHERE vt.ticket_id = ?
     ORDER BY d.id`,
  ).all(ticketId) as {
    id: number;
    producto_id: number;
    descripcion_snapshot: string;
    cantidad: number;
    factor: number;
    descripcion_presentacion: string | null;
    tipo_venta: TipoVenta;
    unidad_clave: string;
    precio_unitario_centavos: number;
    descuento_centavos: number;
    tipo_precio_aplicado: TipoPrecio;
    total_centavos: number;
    codigo: string | null;
    existencia: number | null;
  }[];

  const lineas: LineaTicket[] = filas.map((f) => ({
    id: f.id,
    productoId: f.producto_id,
    descripcion: f.descripcion_snapshot,
    codigo: f.codigo === CODIGO_ARTICULO_COMUN ? null : f.codigo,
    existencia: f.existencia,
    cantidad: f.cantidad,
    factor: f.factor,
    presentacion: f.factor !== 1 ? f.descripcion_presentacion : null,
    tipoVenta: f.tipo_venta,
    unidadClave: f.unidad_clave,
    precioUnitarioCentavos: f.precio_unitario_centavos,
    descuentoCentavos: f.descuento_centavos,
    tipoPrecio: f.tipo_precio_aplicado,
    importeCentavos: f.total_centavos,
  }));

  // Articulos = presentaciones vendidas (una caja de 24 cuenta 1; lo pesado cuenta 1 por linea)
  const articulos = lineas.reduce((s, l) => s + articulosDeLinea(l.tipoVenta, l.unidadClave, l.cantidad / l.factor), 0);
  return {
    id: t.id,
    folio: t.folio,
    serie: t.serie,
    aliasEspera: t.alias_espera,
    estado: t.estado,
    clienteId: t.cliente_id,
    creadoEn: t.creado_en,
    lineas,
    totales: { ...totalesTicket(ticketId), articulos: redondear6(articulos) },
  };
}

export function ticketsEnEspera(turnoId: number): TicketEnEspera[] {
  const filas = sql(
    `SELECT t.id, t.alias_espera, t.creado_en,
            (SELECT COUNT(*) FROM ticket_detalles d WHERE d.ticket_id = t.id) AS lineas
     FROM tickets t
     WHERE t.turno_id = ? AND t.estado = 'abierto'
     ORDER BY t.id`,
  ).all(turnoId) as { id: number; alias_espera: string | null; creado_en: string; lineas: number }[];
  return filas
    .filter((f) => f.lineas > 0)
    .map((f) => ({
      id: f.id,
      alias: f.alias_espera,
      creadoEn: f.creado_en,
      lineas: f.lineas,
      totalCentavos: totalesTicket(f.id).totalCentavos,
    }));
}

export function ultimoTicketCerrado(turnoId: number): number | null {
  return (
    (sql("SELECT MAX(id) FROM tickets WHERE turno_id = ? AND estado = 'cerrado'").pluck().get(turnoId) as
      | number
      | null) ?? null
  );
}

export function ultimaVenta(turnoId: number): UltimaVenta | null {
  const id = ultimoTicketCerrado(turnoId);
  if (id === null) return null;
  const t = sql('SELECT folio, serie FROM tickets WHERE id = ?').get(id) as { folio: number; serie: string };
  const pagos = sql(
    'SELECT monto_centavos, monto_recibido_centavos, cambio_centavos FROM v_ticket_pagos WHERE ticket_id = ?',
  ).all(id) as { monto_centavos: number; monto_recibido_centavos: number | null; cambio_centavos: number }[];
  return {
    ticketId: id,
    folio: t.folio,
    serie: t.serie,
    totalCentavos: totalesTicket(id).totalCentavos,
    pagoConCentavos: pagos.reduce((s, p) => s + (p.monto_recibido_centavos ?? p.monto_centavos), 0),
    cambioCentavos: pagos.reduce((s, p) => s + p.cambio_centavos, 0),
  };
}

// ---------------------------------------------------------------------
// Edicion (solo tickets abiertos del turno vigente)
// ---------------------------------------------------------------------
function ticketEditable(ticketId: number, ctx: ContextoCaja): FilaTicket {
  const t = filaTicket(ticketId);
  if (t.estado !== 'abierto') throw new ErrorNegocio('El ticket ya no se puede modificar');
  if (t.turno_id !== ctx.turnoId) throw new ErrorNegocio('El ticket pertenece a otro turno');
  return t;
}

function crearTicket(ctx: ContextoCaja): number {
  const id = nuevoId('tickets');
  sql('INSERT INTO tickets (id, serie, turno_id, cajero_id) VALUES (?, ?, ?, ?)').run(id, serieActual(), ctx.turnoId, ctx.usuarioId);
  return id;
}

function validarCantidad(p: FilaProducto, cantidadBase: number): void {
  if (!Number.isFinite(cantidadBase) || cantidadBase <= 0) throw new ErrorNegocio('Cantidad invalida');
  if (cantidadBase > 100000) throw new ErrorNegocio('Cantidad fuera de rango');
  if (p.permite_decimales !== 1 && !esEntero(cantidadBase)) {
    throw new ErrorNegocio(`${p.nombre_completo} se vende por pieza: la cantidad debe ser entera`);
  }
}

function actualizarPrecioLinea(lineaId: number, p: FilaProducto, codigo: FilaCodigo | null, cantidadBase: number): void {
  const actual = sql('SELECT tipo_precio_aplicado FROM ticket_detalles WHERE id = ?').pluck().get(lineaId) as TipoPrecio;
  if (actual === 'manual') {
    // Articulo comun / precio capturado: solo cambia la cantidad, el precio no se recalcula
    sql('UPDATE ticket_detalles SET cantidad = ? WHERE id = ?').run(cantidadBase, lineaId);
    return;
  }
  const precioPropio = codigo !== null && codigo.precio_venta_centavos !== null;
  if (actual === 'mayoreo' && p.cantidad_mayoreo === 0 && p.precio_mayoreo_centavos > 0 && !precioPropio) {
    // cantidad_mayoreo = 0 significa mayoreo manual (F11): cambiar la cantidad no lo revierte
    sql('UPDATE ticket_detalles SET cantidad = ? WHERE id = ?').run(cantidadBase, lineaId);
    return;
  }
  const precio = calcularPrecio(p, codigo, cantidadBase);
  sql(
    `UPDATE ticket_detalles SET cantidad = ?, precio_unitario_centavos = ?, descuento_centavos = ?,
       tipo_precio_aplicado = ?, promocion_id = ? WHERE id = ?`,
  ).run(cantidadBase, precio.precioUnitario, precio.descuento, precio.tipo, precio.promocionId, lineaId);
}

/** Agrega (o acumula, salvo lo pesado: cada pesada es su linea) una linea. Debe ir dentro de una transaccion. */
function agregarLinea(ticketId: number, p: FilaProducto, codigo: FilaCodigo | null, cantidadBase: number): number {
  const cantidad = redondear6(cantidadBase);
  validarCantidad(p, cantidad);

  if (!esPorPeso(p.tipo_venta, p.unidad_clave)) {
    const existente = sql(
      `SELECT id, cantidad FROM ticket_detalles
       WHERE ticket_id = ? AND producto_id = ? AND codigo_id IS ? AND tipo_precio_aplicado <> 'manual'
       ORDER BY id DESC LIMIT 1`,
    ).get(ticketId, p.id, codigo?.id ?? null) as { id: number; cantidad: number } | undefined;
    if (existente) {
      const nueva = redondear6(existente.cantidad + cantidad);
      validarCantidad(p, nueva);
      actualizarPrecioLinea(existente.id, p, codigo, nueva);
      return existente.id;
    }
  }

  const precio = calcularPrecio(p, codigo, cantidad);
  const lineaId = nuevoId('ticket_detalles');
  sql(
    `INSERT INTO ticket_detalles (id, ticket_id, producto_id, codigo_id, promocion_id, descripcion_snapshot, cantidad,
       precio_costo_centavos, precio_unitario_centavos, descuento_centavos, tipo_precio_aplicado)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    lineaId,
    ticketId,
    p.id,
    codigo?.id ?? null,
    precio.promocionId,
    p.nombre_completo,
    cantidad,
    p.precio_costo_centavos,
    precio.precioUnitario,
    precio.descuento,
    precio.tipo,
  );
  // Snapshot de impuestos vigentes del producto
  sql(
    `INSERT INTO ticket_detalle_impuestos (ticket_detalle_id, impuesto_id, tasa_bp, incluido_en_precio)
     SELECT ?, i.id, i.tasa_bp, i.incluido_en_precio
     FROM producto_impuestos pi JOIN impuestos i ON i.id = pi.impuesto_id
     WHERE pi.producto_id = ?`,
  ).run(lineaId, p.id);
  return lineaId;
}

export function agregarPorCodigo(
  ticketId: number | null,
  codigoTexto: string,
  cantidad: number | undefined,
  ctx: ContextoCaja,
): ResultadoAgregar {
  const codigoLimpio = codigoTexto.trim();
  const codigo = sql(
    `SELECT c.id, c.producto_id, c.factor_conversion, c.precio_venta_centavos
     FROM producto_codigos c JOIN v_productos p ON p.id = c.producto_id
     WHERE c.codigo_barras = ? AND c.eliminado = 0 AND p.activo = 1`,
  ).get(codigoLimpio) as FilaCodigo | undefined;
  if (!codigo) {
    // Respaldo solo si no hubo coincidencia exacta: el mismo codigo con otros ceros a la izquierda
    const sinCeros = buscarCodigoSinCeros(codigoLimpio);
    if (sinCeros.tipo === 'unica') return { tipo: 'codigo_similar', codigo: codigoLimpio, sugerencia: sinCeros.sugerencia };
    return sinCeros.tipo === 'varias'
      ? { tipo: 'no_encontrado', codigo: codigoLimpio, sinCeros: sinCeros.total }
      : { tipo: 'no_encontrado', codigo: codigoLimpio };
  }

  const p = producto(codigo.producto_id);
  if (p.tipo_venta === 'granel' && cantidad === undefined) {
    const info = productoBusquedaPorId(p.id);
    if (info) return { tipo: 'requiere_granel', producto: info };
  }

  return transaccion(() => {
    const id = ticketId ?? crearTicket(ctx);
    ticketEditable(id, ctx);
    const lineaId = agregarLinea(id, p, codigo, (cantidad ?? 1) * codigo.factor_conversion);
    return { tipo: 'agregado' as const, ticket: obtenerTicket(id), lineaId };
  });
}

export function agregarProducto(
  ticketId: number | null,
  productoId: number,
  cantidadBase: number,
  ctx: ContextoCaja,
): ResultadoAgregar {
  const p = producto(productoId);
  if (p.activo !== 1) throw new ErrorNegocio('El producto esta inactivo');
  // Se usa el codigo principal (si es de factor 1) para que acumule con lo escaneado
  const principal = sql(
    `SELECT id, producto_id, factor_conversion, precio_venta_centavos FROM producto_codigos
     WHERE producto_id = ? AND es_principal = 1 AND eliminado = 0 AND factor_conversion = 1`,
  ).get(productoId) as FilaCodigo | undefined;

  return transaccion(() => {
    const id = ticketId ?? crearTicket(ctx);
    ticketEditable(id, ctx);
    const lineaId = agregarLinea(id, p, principal ?? null, cantidadBase);
    return { tipo: 'agregado' as const, ticket: obtenerTicket(id), lineaId };
  });
}

function lineaEditable(lineaId: number, ctx: ContextoCaja): { ticketId: number; productoId: number; codigoId: number | null; cantidad: number } {
  const l = sql('SELECT ticket_id, producto_id, codigo_id, cantidad FROM ticket_detalles WHERE id = ?').get(lineaId) as
    | { ticket_id: number; producto_id: number; codigo_id: number | null; cantidad: number }
    | undefined;
  if (!l) throw new ErrorNegocio('La linea ya no existe');
  ticketEditable(l.ticket_id, ctx);
  return { ticketId: l.ticket_id, productoId: l.producto_id, codigoId: l.codigo_id, cantidad: l.cantidad };
}

export function establecerCantidad(lineaId: number, cantidadBase: number, ctx: ContextoCaja): TicketVista {
  return transaccion(() => {
    const l = lineaEditable(lineaId, ctx);
    const nueva = redondear6(cantidadBase);
    if (nueva <= 0) {
      sql('DELETE FROM ticket_detalles WHERE id = ?').run(lineaId);
    } else {
      const p = producto(l.productoId);
      validarCantidad(p, nueva);
      actualizarPrecioLinea(lineaId, p, codigoPorId(l.codigoId), nueva);
    }
    return obtenerTicket(l.ticketId);
  });
}

/**
 * delta en lo que muestra la columna Cant.: presentaciones (+1 en una linea de "caja de 24" suma 24 unidades base)
 * o, en lo pesado, kg o litros. Llegar a cero quita la linea.
 */
export function cambiarCantidad(lineaId: number, delta: number, ctx: ContextoCaja): TicketVista {
  if (!Number.isFinite(delta) || delta === 0) throw new ErrorNegocio('Cambio de cantidad invalido');
  const l = sql('SELECT producto_id, codigo_id, cantidad FROM ticket_detalles WHERE id = ?').get(lineaId) as
    | { producto_id: number; codigo_id: number | null; cantidad: number }
    | undefined;
  if (!l) throw new ErrorNegocio('La linea ya no existe');
  const p = producto(l.producto_id);
  const porPeso = esPorPeso(p.tipo_venta, p.unidad_clave);
  const factor = porPeso ? 1 : (codigoPorId(l.codigo_id)?.factor_conversion ?? 1);
  const nueva = redondear6(l.cantidad + delta * factor);
  // Una captura por importe guarda 6 decimales: lo que se veria como 0.000 tambien quita la linea
  return establecerCantidad(lineaId, porPeso && Math.round(nueva * 1000) <= 0 ? 0 : nueva, ctx);
}

/**
 * F11: alterna el precio de mayoreo de una linea. Con cantidad_mayoreo = 0 el
 * mayoreo es solo manual y se conserva al cambiar la cantidad; con umbral > 0
 * el cambio de cantidad vuelve a evaluar el precio automaticamente.
 */
export function alternarMayoreo(lineaId: number, ctx: ContextoCaja): TicketVista {
  return transaccion(() => {
    const l = lineaEditable(lineaId, ctx);
    // pluck() igual que en actualizarPrecioLinea: las sentencias preparadas se cachean por texto
    const tipoActual = sql('SELECT tipo_precio_aplicado FROM ticket_detalles WHERE id = ?').pluck().get(lineaId) as TipoPrecio;
    if (tipoActual === 'manual') throw new ErrorNegocio('El precio de esta linea fue capturado a mano');
    const p = producto(l.productoId);
    const codigo = codigoPorId(l.codigoId);
    if (codigo && codigo.precio_venta_centavos !== null) {
      throw new ErrorNegocio('Esta presentacion tiene precio propio; no aplica mayoreo');
    }
    if (tipoActual === 'mayoreo') {
      const normal = calcularPrecio({ ...p, cantidad_mayoreo: 0 }, codigo, l.cantidad);
      sql(
        'UPDATE ticket_detalles SET precio_unitario_centavos = ?, descuento_centavos = ?, tipo_precio_aplicado = ?, promocion_id = ? WHERE id = ?',
      ).run(normal.precioUnitario, normal.descuento, normal.tipo, normal.promocionId, lineaId);
    } else {
      if (p.precio_mayoreo_centavos <= 0) throw new ErrorNegocio('Este producto no tiene precio de mayoreo');
      sql(
        `UPDATE ticket_detalles SET precio_unitario_centavos = ?, descuento_centavos = 0,
           tipo_precio_aplicado = 'mayoreo', promocion_id = NULL WHERE id = ?`,
      ).run(p.precio_mayoreo_centavos, lineaId);
    }
    return obtenerTicket(l.ticketId);
  });
}

/**
 * Producto interno oculto que respalda las lineas de articulo comun. Viene sembrado en la base (id reservado -1 en
 * bases nuevas; las migradas conservan el suyo): una terminal NUNCA lo crea al vuelo, porque con otro id chocaria
 * con el de las demas cajas al sincronizar.
 */
function productoArticuloComun(): FilaProducto {
  const id = sql('SELECT producto_id FROM producto_codigos WHERE codigo_barras = ? AND eliminado = 0').pluck().get(CODIGO_ARTICULO_COMUN) as
    | number
    | undefined;
  if (id === undefined) throw new ErrorNegocio('Falta el producto interno del articulo comun en la base de datos');
  return producto(id);
}

/** Ctrl+P: venta de un articulo sin codigo, con descripcion libre y precio capturado. */
export function agregarArticuloComun(
  ticketId: number | null,
  descripcion: string,
  precioCentavos: number,
  cantidad: number,
  ctx: ContextoCaja,
): ResultadoAgregar {
  const texto = textoONulo(descripcion)?.slice(0, 80) ?? 'Articulo comun';
  if (!Number.isSafeInteger(precioCentavos) || precioCentavos <= 0) throw new ErrorNegocio('Captura el precio del articulo');
  if (!Number.isFinite(cantidad) || cantidad <= 0 || cantidad > 10000 || !esEntero(cantidad)) {
    throw new ErrorNegocio('La cantidad debe ser un numero entero');
  }
  return transaccion(() => {
    const p = productoArticuloComun();
    const id = ticketId ?? crearTicket(ctx);
    ticketEditable(id, ctx);
    const lineaId = nuevoId('ticket_detalles');
    sql(
      `INSERT INTO ticket_detalles (id, ticket_id, producto_id, descripcion_snapshot, cantidad,
         precio_costo_centavos, precio_unitario_centavos, descuento_centavos, tipo_precio_aplicado)
       VALUES (?, ?, ?, ?, ?, 0, ?, 0, 'manual')`,
    ).run(lineaId, id, p.id, texto, redondear6(cantidad), precioCentavos);
    return { tipo: 'agregado' as const, ticket: obtenerTicket(id), lineaId };
  });
}

export function eliminarLinea(lineaId: number, ctx: ContextoCaja): TicketVista {
  return transaccion(() => {
    const l = lineaEditable(lineaId, ctx);
    sql('DELETE FROM ticket_detalles WHERE id = ?').run(lineaId);
    return obtenerTicket(l.ticketId);
  });
}

export function ponerEnEspera(ticketId: number, alias: string, ctx: ContextoCaja): void {
  transaccion(() => {
    ticketEditable(ticketId, ctx);
    const lineas = sql('SELECT COUNT(*) FROM ticket_detalles WHERE ticket_id = ?').pluck().get(ticketId) as number;
    if (lineas === 0) throw new ErrorNegocio('El ticket esta vacio');
    sql('UPDATE tickets SET alias_espera = ? WHERE id = ?').run(textoONulo(alias)?.slice(0, 40) ?? null, ticketId);
  });
}

/** Elimina un ticket abierto sin lineas (no deja basura en espera). */
export function descartarVacio(ticketId: number, ctx: ContextoCaja): void {
  transaccion(() => {
    const t = sql('SELECT estado, turno_id FROM tickets WHERE id = ?').get(ticketId) as
      | { estado: string; turno_id: number }
      | undefined;
    if (!t || t.estado !== 'abierto' || t.turno_id !== ctx.turnoId) return;
    const lineas = sql('SELECT COUNT(*) FROM ticket_detalles WHERE ticket_id = ?').pluck().get(ticketId) as number;
    const pagos = sql('SELECT COUNT(*) FROM ticket_pagos WHERE ticket_id = ?').pluck().get(ticketId) as number;
    if (lineas === 0 && pagos === 0) sql('DELETE FROM tickets WHERE id = ?').run(ticketId);
  });
}

/**
 * Crea un ticket abierto vacio y lo devuelve. Antes borra los vacios que hayan
 * quedado de un cierre inesperado (sin lineas ni pagos): no aparecen en pestanas.
 */
export function nuevoTicket(ctx: ContextoCaja): TicketVista {
  return transaccion(() => {
    sql(
      `DELETE FROM tickets WHERE turno_id = ? AND estado = 'abierto'
         AND id NOT IN (SELECT ticket_id FROM ticket_detalles)
         AND id NOT IN (SELECT ticket_id FROM ticket_pagos)`,
    ).run(ctx.turnoId);
    return obtenerTicket(crearTicket(ctx));
  });
}

export function cancelarTicket(ticketId: number, motivo: string, ctx: ContextoCaja): void {
  transaccion(() => {
    ticketEditable(ticketId, ctx);
    sql(
      `UPDATE tickets SET estado = 'cancelado', cancelado_en = datetime('now','localtime'),
         cancelado_por_id = ?, motivo_cancelacion = ? WHERE id = ?`,
    ).run(ctx.usuarioId, textoONulo(motivo) ?? 'Cancelado en caja', ticketId);
  });
}

// ---------------------------------------------------------------------
// CIERRE DE VENTA (una sola transaccion ACID)
// ---------------------------------------------------------------------
const METODOS: MetodoPago[] = ['efectivo', 'tarjeta', 'transferencia', 'credito'];

export function cobrarTicket(
  input: Omit<CobroInput, 'imprimir'>,
  ctx: ContextoCaja,
): { ticketId: number; folio: number; serie: string; totalCentavos: number; cambioCentavos: number } {
  // Validacion de forma (antes de abrir la transaccion)
  if (!Array.isArray(input.pagos) || input.pagos.length === 0) throw new ErrorNegocio('Captura al menos un pago');
  const pagos = input.pagos.filter((p) => p.montoCentavos > 0);
  for (const p of pagos) {
    if (!METODOS.includes(p.metodo)) throw new ErrorNegocio(`Metodo de pago invalido: ${String(p.metodo)}`);
    if (!Number.isSafeInteger(p.montoCentavos)) throw new ErrorNegocio('Monto de pago invalido');
    if (p.metodo === 'efectivo') {
      if (p.recibidoCentavos !== undefined && (!Number.isSafeInteger(p.recibidoCentavos) || p.recibidoCentavos < p.montoCentavos)) {
        throw new ErrorNegocio('El efectivo recibido es menor al monto aplicado');
      }
    } else if (p.recibidoCentavos !== undefined) {
      throw new ErrorNegocio('Solo el efectivo admite monto recibido');
    }
  }
  if (new Set(pagos.map((p) => p.metodo)).size !== pagos.length) {
    throw new ErrorNegocio('Cada metodo de pago debe capturarse una sola vez');
  }

  return transaccion(() => {
    const t = ticketEditable(input.ticketId, ctx);

    const lineas = sql('SELECT id, producto_id, cantidad FROM ticket_detalles WHERE ticket_id = ?').all(t.id) as {
      id: number;
      producto_id: number;
      cantidad: number;
    }[];
    if (lineas.length === 0) throw new ErrorNegocio('El ticket no tiene productos');

    // 1. Cliente (obligatorio para credito) y limite de credito
    const clienteId = input.clienteId ?? t.cliente_id;
    if (clienteId !== null) {
      const activo = sql('SELECT activo FROM clientes WHERE id = ?').pluck().get(clienteId) as number | undefined;
      if (activo !== 1) throw new ErrorNegocio('Cliente inexistente o inactivo');
      sql('UPDATE tickets SET cliente_id = ? WHERE id = ?').run(clienteId, t.id);
    }
    const credito = pagos.find((p) => p.metodo === 'credito');
    if (credito) {
      if (clienteId === null) throw new ErrorNegocio('La venta a credito requiere seleccionar un cliente');
      const { saldoCentavos, limiteCreditoCentavos } = saldoCliente(clienteId);
      // limite 0 = sin limite (asi lo maneja Eleventa)
      if (limiteCreditoCentavos > 0 && saldoCentavos + credito.montoCentavos > limiteCreditoCentavos) {
        throw new ErrorNegocio(
          `Excede el limite de credito del cliente (disponible: ${formatoMoneda(Math.max(0, limiteCreditoCentavos - saldoCentavos))})`,
        );
      }
    }

    // 2. Total autoritativo desde la vista y cuadre de pagos
    const total = totalesTicket(t.id).totalCentavos;
    const suma = pagos.reduce((s, p) => s + p.montoCentavos, 0);
    if (suma !== total) {
      throw new ErrorNegocio(`Los pagos (${formatoMoneda(suma)}) no coinciden con el total (${formatoMoneda(total)})`);
    }

    // 3. Snapshot de componentes de paquetes vendidos
    sql(
      `INSERT OR IGNORE INTO ticket_detalle_componentes (ticket_detalle_id, producto_id, cantidad_por_paquete)
       SELECT d.id, pc.componente_id, pc.cantidad
       FROM ticket_detalles d
       JOIN producto_componentes pc ON pc.paquete_id = d.producto_id
       WHERE d.ticket_id = ?`,
    ).run(t.id);

    // 4. Pagos (antes de cerrar: los triggers bloquean pagos en tickets cerrados)
    sql('DELETE FROM ticket_pagos WHERE ticket_id = ?').run(t.id);
    for (const p of pagos) {
      sql(
        `INSERT INTO ticket_pagos (id, ticket_id, metodo, monto_centavos, monto_recibido_centavos, referencia)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        nuevoId('ticket_pagos'),
        t.id,
        p.metodo,
        p.montoCentavos,
        p.metodo === 'efectivo' ? (p.recibidoCentavos ?? null) : null,
        textoONulo(p.referencia),
      );
    }

    // 5. Cierre con folio consecutivo DENTRO de la serie del ticket (la de la caja que lo creo); trg_ticket_cierre_cuadra revalida el cuadre
    const folio = ((sql('SELECT MAX(folio) FROM tickets WHERE serie = ?').pluck().get(t.serie) as number | null) ?? 0) + 1;
    sql(
      `UPDATE tickets SET estado = 'cerrado', folio = ?, cerrado_en = datetime('now','localtime')
       WHERE id = ? AND estado = 'abierto'`,
    ).run(folio, t.id);

    // 6. Inventario + kardex. Paquetes descuentan sus componentes (segun snapshot).
    const salidas = new Map<number, number>();
    const acumular = (productoId: number, cantidad: number): void => {
      salidas.set(productoId, (salidas.get(productoId) ?? 0) + cantidad);
    };
    for (const l of lineas) {
      const info = sql('SELECT tipo_venta, controla_inventario FROM v_productos WHERE id = ?').get(l.producto_id) as {
        tipo_venta: TipoVenta;
        controla_inventario: number;
      };
      if (info.tipo_venta === 'paquete') {
        const componentes = sql(
          `SELECT c.producto_id, c.cantidad_por_paquete, p.controla_inventario
           FROM ticket_detalle_componentes c JOIN v_productos p ON p.id = c.producto_id
           WHERE c.ticket_detalle_id = ?`,
        ).all(l.id) as { producto_id: number; cantidad_por_paquete: number; controla_inventario: number }[];
        for (const c of componentes) {
          if (bool(c.controla_inventario)) acumular(c.producto_id, l.cantidad * c.cantidad_por_paquete);
        }
      } else if (bool(info.controla_inventario)) {
        acumular(l.producto_id, l.cantidad);
      }
    }
    for (const [productoId, cantidad] of salidas) {
      registrarMovimiento({
        productoId,
        usuarioId: ctx.usuarioId,
        tipo: 'venta',
        cantidad: -cantidad,
        ticketId: t.id,
        nota: `Venta folio ${formatoFolio(t.serie, folio)}`,
      });
    }

    const efectivo = pagos.find((p) => p.metodo === 'efectivo');
    const cambio = efectivo?.recibidoCentavos !== undefined ? efectivo.recibidoCentavos - efectivo.montoCentavos : 0;
    return { ticketId: t.id, folio, serie: t.serie, totalCentavos: total, cambioCentavos: cambio };
  });
}

// ---------------------------------------------------------------------
// Datos para impresion
// ---------------------------------------------------------------------
export interface TicketImpresion {
  folio: number | null;
  serie: string;
  fecha: string;
  cajero: string;
  cliente: string | null;
  lineas: {
    descripcion: string;
    cantidad: number;
    /** Se vende por peso o volumen: la cantidad lleva 3 decimales y su unidad */
    porPeso: boolean;
    /** Lo que suma al contador de articulos del comprobante */
    articulos: number;
    unidad: string;
    precioCentavos: number;
    importeCentavos: number;
  }[];
  subtotalCentavos: number;
  impuestos: { nombre: string; montoCentavos: number }[];
  totalCentavos: number;
  pagos: { metodo: MetodoPago | 'vales'; montoCentavos: number; recibidoCentavos: number | null }[];
  cambioCentavos: number;
}

export function datosImpresion(ticketId: number): TicketImpresion {
  const vista = obtenerTicket(ticketId);
  const cab = sql(
    `SELECT COALESCE(t.cerrado_en, t.creado_en) AS fecha, u.nombre_completo AS cajero, c.nombre AS cliente
     FROM tickets t JOIN usuarios u ON u.id = t.cajero_id LEFT JOIN clientes c ON c.id = t.cliente_id
     WHERE t.id = ?`,
  ).get(ticketId) as { fecha: string; cajero: string; cliente: string | null };
  const impuestos = sql(
    `SELECT i.nombre, SUM(m.monto_centavos) AS monto
     FROM v_detalle_impuestos_monto m
     JOIN ticket_detalles d ON d.id = m.ticket_detalle_id
     JOIN impuestos i       ON i.id = m.impuesto_id
     WHERE d.ticket_id = ? AND i.tasa_bp > 0
     GROUP BY i.id ORDER BY i.tasa_bp`,
  ).all(ticketId) as { nombre: string; monto: number }[];
  const pagos = sql(
    `SELECT metodo, monto_centavos, monto_recibido_centavos, cambio_centavos FROM v_ticket_pagos
     WHERE ticket_id = ? ORDER BY id`,
  ).all(ticketId) as {
    metodo: MetodoPago | 'vales';
    monto_centavos: number;
    monto_recibido_centavos: number | null;
    cambio_centavos: number;
  }[];

  return {
    folio: vista.folio,
    serie: vista.serie,
    fecha: cab.fecha,
    cajero: cab.cajero,
    cliente: cab.cliente,
    lineas: vista.lineas.map((l) => ({
      descripcion: l.presentacion ? `${l.descripcion} (${l.presentacion})` : l.descripcion,
      cantidad: l.presentacion ? l.cantidad / l.factor : l.cantidad,
      porPeso: esPorPeso(l.tipoVenta, l.unidadClave),
      articulos: articulosDeLinea(l.tipoVenta, l.unidadClave, l.presentacion ? l.cantidad / l.factor : l.cantidad),
      unidad: l.unidadClave,
      precioCentavos: l.presentacion
        ? Math.round(l.importeCentavos / (l.cantidad / l.factor))
        : l.precioUnitarioCentavos,
      importeCentavos: l.importeCentavos,
    })),
    subtotalCentavos: vista.totales.subtotalCentavos,
    impuestos: impuestos.map((i) => ({ nombre: i.nombre, montoCentavos: i.monto })),
    totalCentavos: vista.totales.totalCentavos,
    pagos: pagos.map((p) => ({ metodo: p.metodo, montoCentavos: p.monto_centavos, recibidoCentavos: p.monto_recibido_centavos })),
    cambioCentavos: pagos.reduce((s, p) => s + p.cambio_centavos, 0),
  };
}
