// Flujo rapido del granel en F1: + y - sin ventana (una pieza, o medio kilo/litro), piezas repetidas en una sola
// linea y la ventana de peso con cantidad e importe que se calculan entre si.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getDb } from '../electron/db/connection';
import { guardarProducto } from '../electron/db/repositories/productos';
import {
  agregarPorCodigo,
  agregarProducto,
  alternarMayoreo,
  cambiarCantidad,
  obtenerTicket,
} from '../electron/db/repositories/tickets';
import { abrirTurno } from '../electron/db/repositories/turnos';
import {
  CAPTURA_PESO_VACIA,
  calcularCapturaPeso,
  editarCapturaPeso,
  pasoDeTecla,
  textoCantidadLinea,
  type CampoGranel,
} from '../src/utils/cantidades';
import type { ProductoGuardarInput, ResultadoAgregar } from '../src/types/pos';
import { baseNueva, cerrarYBorrar, comoTerminal, TERMINAL_A } from './ayudas';

const PZA = 1;
const KG = 2;
const LT = 3;
const CODIGO = '7501999000031';
const CODIGO_COSTAL = '7501999000048';

function alta(cambios: Partial<ProductoGuardarInput> = {}): ProductoGuardarInput {
  return {
    nombre: 'Granel',
    marcaId: null,
    departamentoId: null,
    tipoVenta: 'granel',
    unidadMedidaId: PZA,
    controlaInventario: true,
    presentacionCantidad: null,
    presentacionUnidad: null,
    presentacion: null,
    sabor: null,
    precioCostoCentavos: 100,
    precioVentaCentavos: 350,
    precioMayoreoCentavos: 0,
    cantidadMayoreo: 0,
    inventarioMinimo: 0,
    esAccesoRapido: false,
    activo: true,
    impuestoIds: [],
    codigos: [{ codigoBarras: CODIGO, descripcionPresentacion: null, factorConversion: 1, precioVentaCentavos: null, esPrincipal: true }],
    inventarioInicial: 50,
    ...cambios,
  };
}

function preparar(cambios: Partial<ProductoGuardarInput> = {}) {
  const { carpeta } = baseNueva();
  comoTerminal(TERMINAL_A);
  const ctx = { turnoId: abrirTurno(1, 1, 100_000).id, usuarioId: 1 };
  const producto = guardarProducto(alta(cambios), 1);
  return { carpeta, ctx, producto };
}

function agregado(r: ResultadoAgregar) {
  assert.equal(r.tipo, 'agregado');
  if (r.tipo !== 'agregado') throw new Error('no se agrego');
  return r;
}

/** Lo que hace F1 al presionar + o - sobre la linea */
function tecla(ticketId: number, lineaId: number, signo: 1 | -1, ctx: { turnoId: number; usuarioId: number }) {
  const l = obtenerTicket(ticketId).lineas.find((x) => x.id === lineaId)!;
  return cambiarCantidad(lineaId, signo * pasoDeTecla(l.tipoVenta, l.unidadClave), ctx);
}

const cantidades = (ticketId: number) => obtenerTicket(ticketId).lineas.map((l) => l.cantidad);

test('paso de + y -: medio en lo pesado, uno en lo demas', () => {
  assert.equal(pasoDeTecla('granel', 'KG'), 0.5);
  assert.equal(pasoDeTecla('granel', 'LT'), 0.5);
  assert.equal(pasoDeTecla('granel', 'PZA'), 1);
  assert.equal(pasoDeTecla('unidad', 'PZA'), 1);
  assert.equal(pasoDeTecla('unidad', 'KG'), 1);
});

test('granel PZA: + y - van de una pieza y en 1 el - quita la linea', () => {
  const { carpeta, ctx, producto } = preparar();
  try {
    const r = agregado(agregarProducto(null, producto.id, 2, ctx));
    const id = r.ticket.id;
    tecla(id, r.lineaId, 1, ctx);
    assert.deepEqual(obtenerTicket(id).lineas.map(textoCantidadLinea), ['3']);
    assert.equal(obtenerTicket(id).totales.totalCentavos, 1050);
    tecla(id, r.lineaId, -1, ctx);
    tecla(id, r.lineaId, -1, ctx);
    assert.deepEqual(cantidades(id), [1]);
    tecla(id, r.lineaId, -1, ctx);
    assert.deepEqual(cantidades(id), []);
  } finally {
    cerrarYBorrar(carpeta);
  }
});

test('granel PZA: buscar o escanear otra vez suma en la misma linea y recalcula mayoreo y promocion', () => {
  const { carpeta, ctx, producto } = preparar({ precioMayoreoCentavos: 300, cantidadMayoreo: 5 });
  try {
    getDb().prepare('INSERT INTO promociones_cantidad (producto_id, cantidad_desde, precio_unitario_centavos) VALUES (?, 10, 250)').run(producto.id);
    const r = agregado(agregarProducto(null, producto.id, 2, ctx));
    const id = r.ticket.id;
    const otra = agregado(agregarProducto(id, producto.id, 3, ctx));
    assert.equal(otra.lineaId, r.lineaId);
    assert.deepEqual(obtenerTicket(id).lineas.map((l) => [textoCantidadLinea(l), l.tipoPrecio, l.importeCentavos]), [['5', 'mayoreo', 1500]]);

    // Con multiplicador en el escaner tambien cae en la misma linea
    agregado(agregarPorCodigo(id, CODIGO, 5, ctx));
    assert.deepEqual(obtenerTicket(id).lineas.map((l) => [l.cantidad, l.tipoPrecio, l.importeCentavos]), [[10, 'promocion', 2500]]);
    tecla(id, r.lineaId, -1, ctx);
    assert.deepEqual(obtenerTicket(id).lineas.map((l) => [l.cantidad, l.tipoPrecio]), [[9, 'mayoreo']]);
  } finally {
    cerrarYBorrar(carpeta);
  }
});

test('granel PZA con mayoreo manual (F11): sumar piezas lo conserva', () => {
  const { carpeta, ctx, producto } = preparar({ precioMayoreoCentavos: 300 });
  try {
    const r = agregado(agregarProducto(null, producto.id, 2, ctx));
    alternarMayoreo(r.lineaId, ctx);
    agregado(agregarProducto(r.ticket.id, producto.id, 3, ctx));
    assert.deepEqual(obtenerTicket(r.ticket.id).lineas.map((l) => [l.cantidad, l.tipoPrecio, l.importeCentavos]), [[5, 'mayoreo', 1500]]);
  } finally {
    cerrarYBorrar(carpeta);
  }
});

for (const [unidad, clave] of [[KG, 'KG'], [LT, 'LT']] as const) {
  test(`granel ${clave}: cada captura es su linea y + / - van de medio en medio sin errores de flotante`, () => {
    const { carpeta, ctx, producto } = preparar({ unidadMedidaId: unidad, precioVentaCentavos: 3200 });
    try {
      const r = agregado(agregarProducto(null, producto.id, 0.3, ctx));
      const id = r.ticket.id;
      tecla(id, r.lineaId, 1, ctx);
      assert.deepEqual(cantidades(id), [0.8]);
      assert.equal(textoCantidadLinea(obtenerTicket(id).lineas[0]), `0.800 ${clave}`);
      assert.equal(obtenerTicket(id).totales.totalCentavos, 2560);
      tecla(id, r.lineaId, -1, ctx);
      assert.deepEqual(cantidades(id), [0.3]);

      // Otra pesada del mismo producto (buscada o escaneada) no se junta
      agregado(agregarProducto(id, producto.id, 0.5, ctx));
      agregado(agregarPorCodigo(id, CODIGO, 0.375, ctx));
      assert.deepEqual(cantidades(id), [0.3, 0.5, 0.375]);

      // En 0.5 o menos, el - quita la linea: nunca queda en cero ni en negativo
      for (const linea of obtenerTicket(id).lineas) tecla(id, linea.id, -1, ctx);
      assert.deepEqual(cantidades(id), []);
    } finally {
      cerrarYBorrar(carpeta);
    }
  });
}

test('granel KG: el resto que se veria como 0.000 tambien quita la linea', () => {
  const { carpeta, ctx, producto } = preparar({ unidadMedidaId: KG, precioVentaCentavos: 3999 });
  try {
    const captura = calcularCapturaPeso({ campo: 'importe', texto: '20' }, 3999);
    assert.equal(captura.cantidad, 0.500125);
    const r = agregado(agregarProducto(null, producto.id, captura.cantidad!, ctx));
    assert.equal(textoCantidadLinea(r.ticket.lineas[0]), '0.500 KG');
    tecla(r.ticket.id, r.lineaId, -1, ctx);
    assert.deepEqual(cantidades(r.ticket.id), []);
  } finally {
    cerrarYBorrar(carpeta);
  }
});

test('granel KG escaneado con un codigo de costal: + y - siguen siendo medio kilo', () => {
  const { carpeta, ctx } = preparar({
    unidadMedidaId: KG,
    precioVentaCentavos: 3000,
    codigos: [
      { codigoBarras: CODIGO, descripcionPresentacion: null, factorConversion: 1, precioVentaCentavos: null, esPrincipal: true },
      { codigoBarras: CODIGO_COSTAL, descripcionPresentacion: 'Costal', factorConversion: 25, precioVentaCentavos: null, esPrincipal: false },
    ],
  });
  try {
    const r = agregado(agregarPorCodigo(null, CODIGO_COSTAL, 1, ctx));
    tecla(r.ticket.id, r.lineaId, 1, ctx);
    assert.deepEqual(cantidades(r.ticket.id), [25.5]);
  } finally {
    cerrarYBorrar(carpeta);
  }
});

const escribir = (campo: CampoGranel, texto: string, precio: number) =>
  calcularCapturaPeso(editarCapturaPeso(CAPTURA_PESO_VACIA, campo, texto), precio);

test('ventana de peso: la cantidad calcula el importe y el importe la cantidad', () => {
  const porPeso = escribir('cantidad', '0.500', 3200);
  assert.deepEqual([porPeso.cantidad, porPeso.textoCantidad, porPeso.textoImporte, porPeso.valida], [0.5, '0.500', '16.00', true]);

  const porImporte = escribir('importe', '20.00', 3200);
  assert.deepEqual([porImporte.cantidad, porImporte.textoCantidad, porImporte.textoImporte], [0.625, '0.625', '20.00']);

  // Coma decimal (teclado con region de Espana) y texto a medio escribir: el campo que se teclea no se reescribe
  assert.equal(escribir('cantidad', '0,5', 3200).textoImporte, '16.00');
  assert.equal(escribir('importe', '20.', 3200).textoImporte, '20.');
});

test('ventana de peso: $20 a $30/KG se cobra exacto aunque el campo muestre 0.667', () => {
  const captura = escribir('importe', '20.00', 3000);
  assert.equal(captura.textoCantidad, '0.667');
  assert.equal(captura.cantidad, 0.666667);
  assert.equal(captura.importeCentavos, 2000);

  const { carpeta, ctx, producto } = preparar({ unidadMedidaId: KG, precioVentaCentavos: 3000 });
  try {
    const r = agregado(agregarProducto(null, producto.id, captura.cantidad!, ctx));
    assert.equal(textoCantidadLinea(r.ticket.lineas[0]), '0.667 KG');
    assert.equal(r.ticket.lineas[0].importeCentavos, 2000);
    assert.equal(r.ticket.totales.totalCentavos, 2000);
    tecla(r.ticket.id, r.lineaId, 1, ctx);
    assert.equal(obtenerTicket(r.ticket.id).totales.totalCentavos, 3500);
  } finally {
    cerrarYBorrar(carpeta);
  }
});

test('ventana de peso: cualquier importe se reproduce al centavo con ROUND(cantidad x precio)', () => {
  for (const precio of [1, 99, 1234, 2999, 3000, 3200, 3333, 18999, 99999]) {
    for (let importe = 1; importe <= 5000; importe += 7) {
      const { cantidad } = calcularCapturaPeso({ campo: 'importe', texto: (importe / 100).toFixed(2) }, precio);
      assert.equal(Math.round(cantidad! * precio), importe, `$${importe} a ${precio}`);
    }
  }
});

test('ventana de peso: vacios, ceros, signos, decimales de mas y topes no permiten agregar', () => {
  for (const [campo, texto] of [['cantidad', ''], ['cantidad', '0'], ['cantidad', '.'], ['cantidad', '1000.001'], ['importe', ''], ['importe', '0'], ['importe', '0.01'], ['importe', '99999999999999999999']] as const) {
    const r = escribir(campo, texto, 3200);
    assert.equal(r.valida, false, `${campo} ${JSON.stringify(texto)}`);
    assert.ok(!/NaN|Infinity/.test(r.textoCantidad + r.textoImporte));
  }
  assert.equal(escribir('cantidad', '1000', 3200).valida, true);
  // Sin precio no se puede calcular desde el importe
  assert.equal(escribir('importe', '20', 0).valida, false);
  assert.equal(escribir('cantidad', '1', 0).textoImporte, '0.00');

  // Lo que no cabe en el formato no entra: se conserva lo que habia
  const antes = editarCapturaPeso(CAPTURA_PESO_VACIA, 'cantidad', '0.375');
  for (const [campo, texto] of [['cantidad', '0.3751'], ['cantidad', '-1'], ['cantidad', '1.2.'], ['importe', '1.234']] as const) {
    const despues = editarCapturaPeso(antes, campo, texto);
    assert.deepEqual(despues, antes, texto);
    assert.notEqual(despues, antes);
  }
});
