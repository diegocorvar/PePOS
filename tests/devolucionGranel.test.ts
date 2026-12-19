// Devolver lineas a granel. Una venta por importe guarda 6 decimales ($20 a $30/KG = 0.666667) y la pantalla muestra
// y acepta 3; ademas el trigger compara contra una resta en flotante (0.3 - 0.1 = 0.19999999999999998).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getDb } from '../electron/db/connection';
import { lineasDevolvibles, registrarDevolucion } from '../electron/db/repositories/devoluciones';
import { guardarProducto, obtenerProducto } from '../electron/db/repositories/productos';
import { agregarProducto, cobrarTicket } from '../electron/db/repositories/tickets';
import { abrirTurno } from '../electron/db/repositories/turnos';
import { detalleVenta } from '../electron/db/repositories/ventas';
import { cantidadADevolver, textoDevolverTodo } from '../src/utils/cantidades';
import { textoACantidad } from '../src/utils/format';
import { baseNueva, cerrarYBorrar, comoTerminal, TERMINAL_A } from './ayudas';

const PZA = 1;
const KG = 2;

/** Vende una linea a $30 por unidad y la cobra */
function venta(cantidad: number, unidadMedidaId = KG) {
  const { carpeta } = baseNueva();
  comoTerminal(TERMINAL_A);
  const ctx = { turnoId: abrirTurno(1, 1, 100_000).id, usuarioId: 1 };
  const p = guardarProducto(
    {
      nombre: 'Azucar', marcaId: null, departamentoId: null, tipoVenta: 'granel', unidadMedidaId, controlaInventario: true,
      presentacionCantidad: null, presentacionUnidad: null, presentacion: null, sabor: null, precioCostoCentavos: 100,
      precioVentaCentavos: 3000, precioMayoreoCentavos: 0, cantidadMayoreo: 0, inventarioMinimo: 0, esAccesoRapido: false,
      activo: true, impuestoIds: [], codigos: [], inventarioInicial: 10,
    },
    1,
  );
  const r = agregarProducto(null, p.id, cantidad, ctx);
  if (r.tipo !== 'agregado') throw new Error('no se agrego');
  const total = r.ticket.totales.totalCentavos;
  cobrarTicket({ ticketId: r.ticket.id, pagos: [{ metodo: 'efectivo', montoCentavos: total, recibidoCentavos: total }], clienteId: null }, ctx);
  const ticketId = r.ticket.id;
  /** Lo que se teclea en la columna Devolver */
  const devolver = (texto: string) =>
    registrarDevolucion({ ticketId, metodo: 'efectivo', motivo: '', lineas: [{ lineaId: r.lineaId, cantidad: textoACantidad(texto) ?? 0 }] }, ctx);
  const disponible = () => lineasDevolvibles(ticketId)[0].cantidadDisponible;
  return { carpeta, ticketId, total, devolver, disponible, existencia: () => obtenerProducto(p.id).inventarioActual };
}

/** La linea quedo devuelta por completo: nada disponible, todo el importe reembolsado y la existencia de regreso */
function sinRestos(v: ReturnType<typeof venta>) {
  assert.equal(v.disponible(), 0);
  assert.equal(detalleVenta(v.ticketId).lineas[0].cantidadDisponible, 0);
  assert.equal(getDb().prepare('SELECT SUM(monto_reembolso_centavos) FROM devolucion_detalles').pluck().get(), v.total);
  assert.ok(Math.abs(v.existencia() - 10) < 1e-9, String(v.existencia()));
}

test('solo se ajusta una cantidad que se ve igual que lo disponible', () => {
  assert.equal(cantidadADevolver(0.667, 0.666667), 0.666667);
  assert.equal(cantidadADevolver(0.5, 0.500125), 0.500125);
  assert.equal(cantidadADevolver(0.666, 0.666667), 0.666);
  assert.equal(cantidadADevolver(0.668, 0.666667), 0.668);
  assert.equal(cantidadADevolver(3.0004, 3), 3.0004);
  assert.equal(textoDevolverTodo(0.666667), '0.667');
  assert.equal(textoDevolverTodo(0.35), '0.35');
  assert.equal(textoDevolverTodo(5), '5');
});

test('venta por importe: "Devolver todo" reembolsa exactamente lo cobrado', () => {
  const v = venta(0.666667);
  try {
    assert.equal(v.total, 2000);
    const texto = textoDevolverTodo(v.disponible());
    assert.equal(textoACantidad(texto), 0.667);
    assert.equal(v.devolver(texto).reembolsoCentavos, 2000);
    sinRestos(v);
    assert.throws(() => v.devolver('0.001'), /excede/);
  } finally {
    cerrarYBorrar(v.carpeta);
  }
});

test('venta por importe: parciales y despues el resto como se ve en pantalla', () => {
  const v = venta(0.666667);
  try {
    assert.equal(v.devolver('0.3').reembolsoCentavos, 900);
    assert.equal(v.devolver('0.1').reembolsoCentavos, 300);
    assert.equal(v.disponible(), 0.266667);
    assert.throws(() => v.devolver('0.268'), /excede/);
    assert.equal(v.devolver('0.267').reembolsoCentavos, 800);
    sinRestos(v);
  } finally {
    cerrarYBorrar(v.carpeta);
  }
});

test('venta por importe: devolver casi todo deja un resto visible que tambien se puede devolver', () => {
  const v = venta(0.666667);
  try {
    assert.equal(v.devolver('0.666').reembolsoCentavos, 1998);
    assert.equal(textoDevolverTodo(v.disponible()), '0.001');
    assert.equal(v.devolver('0.001').reembolsoCentavos, 2);
    sinRestos(v);
  } finally {
    cerrarYBorrar(v.carpeta);
  }
});

test('venta por peso: el resto despues de una parcial no lo rechaza el redondeo del flotante', () => {
  for (const [vendida, primera, resto] of [[0.3, '0.1', '0.2'], [1, '0.9', '0.1'], [0.8, '0.7', '0.1'], [2.1, '0.7', '1.4']] as const) {
    const v = venta(vendida);
    try {
      v.devolver(primera);
      v.devolver(resto);
      sinRestos(v);
      // Nunca se guarda mas de lo que dice la cantidad redondeada (la nube compara con 6 decimales)
      const guardadas = getDb().prepare('SELECT cantidad FROM devolucion_detalles').pluck().all() as number[];
      assert.ok(guardadas[1] <= Number(resto), `${vendida}: ${guardadas[1]}`);
    } finally {
      cerrarYBorrar(v.carpeta);
    }
  }
});

test('granel PZA: la devolucion sigue siendo de piezas enteras', () => {
  const v = venta(5, PZA);
  try {
    for (const malo of ['1.5', '0.001', '4.999']) assert.throws(() => v.devolver(malo), /entera/, malo);
    assert.throws(() => v.devolver('5.001'), /excede/);
    assert.equal(v.devolver('2').reembolsoCentavos, 6000);
    assert.equal(textoDevolverTodo(v.disponible()), '3');
    assert.equal(v.devolver('3').reembolsoCentavos, 9000);
    sinRestos(v);
  } finally {
    cerrarYBorrar(v.carpeta);
  }
});
