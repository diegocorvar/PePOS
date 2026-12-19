// Productos a granel que se venden por pieza (cigarros sueltos, dulces): abren la ventana de cantidad como el
// granel, pero solo admiten enteros y se muestran como cualquier pieza, sin decimales ni KG/LT.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getDb } from '../electron/db/connection';
import { registrarDevolucion, lineasDevolvibles } from '../electron/db/repositories/devoluciones';
import { ajustarInventario, guardarProducto, obtenerProducto, registrarEntradaCompra } from '../electron/db/repositories/productos';
import {
  agregarPorCodigo,
  agregarProducto,
  cambiarCantidad,
  cobrarTicket,
  datosImpresion,
  establecerCantidad,
  obtenerTicket,
} from '../electron/db/repositories/tickets';
import { abrirTurno } from '../electron/db/repositories/turnos';
import { detalleVenta, listarVentas } from '../electron/db/repositories/ventas';
import { documentoTicket } from '../electron/services/documento';
import {
  CAPTURA_PIEZAS_VACIA,
  editarPiezas,
  textoAPiezas,
  textoCantidadLinea,
  unidadValidaGranel,
  type CapturaPiezas,
} from '../src/utils/cantidades';
import { validarFicha, type FichaValidable } from '../src/utils/validacionProducto';
import type { ProductoDetalle, ProductoGuardarInput } from '../src/types/pos';
import { baseNueva, cerrarYBorrar, comoTerminal, TERMINAL_A } from './ayudas';

const PZA = 1;
const KG = 2;
const CAJA = 4;
const CODIGO = '7501999000024';

function alta(cambios: Partial<ProductoGuardarInput> = {}): ProductoGuardarInput {
  return {
    nombre: 'Cigarro suelto',
    marcaId: null,
    departamentoId: null,
    tipoVenta: 'granel',
    unidadMedidaId: PZA,
    controlaInventario: true,
    presentacionCantidad: null,
    presentacionUnidad: null,
    presentacion: null,
    sabor: null,
    precioCostoCentavos: 200,
    precioVentaCentavos: 350,
    precioMayoreoCentavos: 0,
    cantidadMayoreo: 0,
    inventarioMinimo: 5,
    esAccesoRapido: false,
    activo: true,
    impuestoIds: [],
    codigos: [{ codigoBarras: CODIGO, descripcionPresentacion: 'Pieza', factorConversion: 1, precioVentaCentavos: null, esPrincipal: true }],
    inventarioInicial: 20,
    ...cambios,
  };
}

/** La ficha abierta en F3, con los cambios del cajero */
const edicion = (d: ProductoDetalle, cambios: Partial<ProductoGuardarInput>): ProductoGuardarInput => ({
  ...alta(),
  id: d.id,
  familiaId: d.familiaId,
  nombre: d.nombre,
  tipoVenta: d.tipoVenta,
  unidadMedidaId: d.unidadMedidaId,
  precioCostoCentavos: d.precioCostoCentavos,
  precioVentaCentavos: d.precioVentaCentavos,
  inventarioMinimo: d.inventarioMinimo,
  codigos: d.codigos.map((c) => ({ ...c })),
  inventarioInicial: undefined,
  ...cambios,
});

function preparar() {
  const { carpeta } = baseNueva();
  comoTerminal(TERMINAL_A);
  const ctx = { turnoId: abrirTurno(1, 1, 100_000).id, usuarioId: 1 };
  return { carpeta, ctx };
}

const pagar = (ticketId: number, ctx: { turnoId: number; usuarioId: number }) => {
  const total = obtenerTicket(ticketId).totales.totalCentavos;
  return cobrarTicket({ ticketId, pagos: [{ metodo: 'efectivo', montoCentavos: total, recibidoCentavos: total }], clienteId: null }, ctx);
};

const comprobante = (ticketId: number): string[] =>
  documentoTicket(datosImpresion(ticketId), { columnas: 32, fuenteNormalTotales: false }, {
    nombre: 'Tienda',
    direccion: '',
    telefono: '',
    rfc: '',
    mensajePie: '',
  }).map((l) => l.texto);

test('ventana de piezas: acepta enteros de 1 en adelante y rechaza lo demas', () => {
  assert.equal(textoAPiezas('1'), 1);
  assert.equal(textoAPiezas('5'), 5);
  assert.equal(textoAPiezas('12'), 12);
  for (const malo of ['0', '-2', '1.5', '2,5', '', 'abc', ' 3', '3 ', '1e2']) assert.equal(textoAPiezas(malo), null, JSON.stringify(malo));
});

test('ventana de piezas: el punto y la coma no entran y "2.5" no se convierte en 25', () => {
  const teclear = (...valores: string[]): CapturaPiezas => valores.reduce(editarPiezas, CAPTURA_PIEZAS_VACIA);

  // 2 . 5 : el punto se rechaza y el 5 tampoco entra hasta borrar
  const conPunto = teclear('2', '2.', '25');
  assert.deepEqual(conPunto, { texto: '2', bloqueada: true, rechazo: true });
  assert.equal(teclear('2', '2,', '25').texto, '2');
  // Borrar destraba
  assert.deepEqual(editarPiezas(conPunto, ''), { texto: '', bloqueada: false, rechazo: false });
  assert.equal(editarPiezas(editarPiezas(conPunto, ''), '3').texto, '3');
  // Reemplazar todo lo seleccionado tambien
  assert.equal(editarPiezas(conPunto, '4').texto, '4');
  // Pegar algo invalido no deja nada a medias
  for (const pegado of ['2.5', '2,5', '-2', 'abc']) assert.deepEqual(teclear(pegado), { texto: '', bloqueada: false, rechazo: true }, pegado);
  // Un signo o una letra se ignoran sin trabar el campo
  assert.equal(teclear('1', '1-', '12').texto, '12');
});

test('a granel admite KG, LT y PZA; no CAJA', () => {
  assert.equal(unidadValidaGranel({ clave: 'KG', permiteDecimales: true }), true);
  assert.equal(unidadValidaGranel({ clave: 'PZA', permiteDecimales: false }), true);
  assert.equal(unidadValidaGranel({ clave: 'CAJA', permiteDecimales: false }), false);

  const ficha = { nombre: 'X', tipoVenta: 'granel', venta: '1', costo: '', mayoreo: '', cantidadMayoreo: '', minimo: '', inicial: '1.5', controla: true, codigos: [], sabor: '' } as unknown as FichaValidable;
  const contexto = { unidadDecimales: false, unidadGranel: true, presentacion: null, presentacionInvalida: false, variantes: [] };
  // La existencia inicial de piezas sigue siendo entera
  assert.equal(validarFicha(ficha, contexto)?.campo, 'inicial');
  assert.equal(validarFicha({ ...ficha, inicial: '20' }, contexto), null);
  assert.equal(validarFicha(ficha, { ...contexto, unidadGranel: false })?.campo, 'unidad');

  const { carpeta } = preparar();
  try {
    const d = guardarProducto(alta(), 1);
    assert.equal(d.tipoVenta, 'granel');
    assert.equal(d.unidadMedidaId, PZA);
    assert.equal(obtenerProducto(d.id).inventarioActual, 20);
    assert.throws(() => guardarProducto(edicion(d, { unidadMedidaId: CAJA }), 1), /KG, LT o PZA/);
    assert.throws(() => registrarEntradaCompra(d.id, 1.5, null, '', 1), /entero/);
    assert.throws(() => ajustarInventario(d.id, 1.5, '', 1), /entero/);
  } finally {
    cerrarYBorrar(carpeta);
  }
});

test('granel por pieza: pide cantidad, solo enteros y sale como pieza en carrito, ticket, historial y devoluciones', () => {
  const { carpeta, ctx } = preparar();
  try {
    const d = guardarProducto(alta(), 1);

    // Al escanear sin multiplicador abre la ventana (con su unidad, para que sea la de piezas)
    const pide = agregarPorCodigo(null, CODIGO, undefined, ctx);
    assert.equal(pide.tipo, 'requiere_granel');
    assert.equal(pide.tipo === 'requiere_granel' && pide.producto.unidadClave, 'PZA');
    assert.throws(() => agregarPorCodigo(null, CODIGO, 2.5, ctx), /entera/);
    assert.throws(() => agregarProducto(null, d.id, 2.5, ctx), /entera/);

    const r = agregarProducto(null, d.id, 3, ctx);
    assert.equal(r.tipo, 'agregado');
    if (r.tipo !== 'agregado') return;
    const ticketId = r.ticket.id;
    assert.throws(() => establecerCantidad(r.lineaId, 1.5, ctx), /entera/);
    assert.throws(() => cambiarCantidad(r.lineaId, 0.5, ctx), /entera/);
    cambiarCantidad(r.lineaId, 1, ctx);
    // Como todo el granel, volver a escanear agrega otra linea
    agregarPorCodigo(ticketId, CODIGO, 2, ctx);

    const vista = obtenerTicket(ticketId);
    assert.deepEqual(vista.lineas.map(textoCantidadLinea), ['4', '2']);
    assert.deepEqual(vista.lineas.map((l) => l.importeCentavos), [1400, 700]);
    assert.equal(vista.totales.totalCentavos, 2100);
    assert.equal(vista.totales.articulos, 6);
    pagar(ticketId, ctx);
    assert.equal(obtenerProducto(d.id).inventarioActual, 14);

    const papel = comprobante(ticketId);
    assert.ok(papel.includes('  4 x 3.50                 14.00'), papel.join('\n'));
    assert.ok(papel.includes('Articulos: 6'));
    assert.ok(papel.every((l) => l.length <= 32));
    assert.ok(!papel.some((l) => /PZA|KG|LT\b|4\.000|4\.00 x/.test(l)), papel.join('\n'));

    const detalle = detalleVenta(ticketId);
    assert.deepEqual(detalle.lineas.map((l) => [l.cantidad, l.porPeso]), [[4, false], [2, false]]);
    assert.equal(listarVentas({ turnoId: ctx.turnoId }).ventas[0].articulos, 6);

    const [linea] = lineasDevolvibles(ticketId);
    assert.equal(linea.permiteDecimales, false);
    assert.throws(() => registrarDevolucion({ ticketId, metodo: 'efectivo', motivo: '', lineas: [{ lineaId: linea.lineaId, cantidad: 1.5 }] }, ctx), /entera/);
    const dev = registrarDevolucion({ ticketId, metodo: 'efectivo', motivo: '', lineas: [{ lineaId: linea.lineaId, cantidad: 1 }] }, ctx);
    assert.equal(dev.reembolsoCentavos, 350);
    const despues = detalleVenta(ticketId);
    assert.equal(despues.lineas[0].cantidadDisponible, 3);
    assert.deepEqual(despues.devoluciones[0].lineas.map((l) => [l.cantidad, l.porPeso]), [[1, false]]);
    assert.equal(obtenerProducto(d.id).inventarioActual, 15);
  } finally {
    cerrarYBorrar(carpeta);
  }
});

test('pasar de granel KG a granel PZA: las ventas por peso conservan su decimal y se pueden devolver', () => {
  const { carpeta, ctx } = preparar();
  try {
    const d = guardarProducto(alta({ nombre: 'Dulce', unidadMedidaId: KG, precioVentaCentavos: 8000, inventarioInicial: 10 }), 1);
    const r = agregarProducto(null, d.id, 0.35, ctx);
    assert.equal(r.tipo, 'agregado');
    if (r.tipo !== 'agregado') return;
    const ticketId = r.ticket.id;
    assert.equal(textoCantidadLinea(r.ticket.lineas[0]), '0.350 KG');
    pagar(ticketId, ctx);
    assert.ok(comprobante(ticketId).includes('  0.350 KG 80.00           28.00'));

    const cambiado = guardarProducto(edicion(obtenerProducto(d.id), { unidadMedidaId: PZA }), 1);
    assert.equal(cambiado.unidadMedidaId, PZA);
    // El saldo fraccionario heredado no se redondea; el siguiente conteo si es entero
    assert.equal(cambiado.inventarioActual, 9.65);
    assert.throws(() => agregarProducto(null, d.id, 0.35, ctx), /entera/);

    // La venta pasada no se redondea ni cambia de importe (la linea no guarda su unidad: sale sin KG)
    const detalle = detalleVenta(ticketId);
    assert.equal(detalle.lineas[0].cantidad, 0.35);
    assert.equal(detalle.totalCentavos, 2800);
    const papel = comprobante(ticketId);
    assert.ok(papel.includes('  0.35 x 80.00             28.00'), papel.join('\n'));
    assert.ok(papel.includes('Articulos: 1'));
    assert.equal(listarVentas({ turnoId: ctx.turnoId }).ventas[0].articulos, 1);

    const [linea] = lineasDevolvibles(ticketId);
    assert.equal(linea.permiteDecimales, true);
    const dev = registrarDevolucion({ ticketId, metodo: 'efectivo', motivo: '', lineas: [{ lineaId: linea.lineaId, cantidad: 0.35 }] }, ctx);
    assert.equal(dev.reembolsoCentavos, 2800);
    assert.equal(obtenerProducto(d.id).inventarioActual, 10);
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM ticket_detalles').pluck().get(), 1);
  } finally {
    cerrarYBorrar(carpeta);
  }
});
