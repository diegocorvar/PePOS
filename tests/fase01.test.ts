// Fase 0 + Fase 1 de la sincronizacion: identidad de terminal, ids globales, folios por serie, borrado logico,
// conteo fisico, cola de captura (outbox) y permisos solo por cuenta. Todo sobre bases temporales aisladas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { closeDatabase, getDb, sql, transaccion } from '../electron/db/connection';
import { fijarIdentidad, identidadActual, nuevoId } from '../electron/db/identidad';
import { rotarEpocaEnArchivo } from '../electron/db/epoca';
import { agregarPorCodigo, cobrarTicket, nuevoTicket, obtenerTicket, cancelarTicket, ultimaVenta } from '../electron/db/repositories/tickets';
import { abrirTurno, movimientosTurno, registrarMovimientoCaja, turnoAbierto } from '../electron/db/repositories/turnos';
import { registrarDevolucion } from '../electron/db/repositories/devoluciones';
import { detalleVenta, listarVentas } from '../electron/db/repositories/ventas';
import { kardexProducto } from '../electron/db/repositories/inventario';
import { autenticar, cambiarPassword, permisosDe } from '../electron/db/repositories/usuarios';
import { escribirAjustesImpresora, escribirNegocio, leerNegocio } from '../electron/db/repositories/ajustes';
import { activarCatalogo, eliminarCatalogo, guardarCatalogo, listarCatalogo } from '../electron/db/repositories/catalogos';
import { guardarCliente } from '../electron/db/repositories/clientes';
import {
  ajustarInventario,
  buscarProductos,
  cambiarPrecios,
  crearMarca,
  eliminarFamilia,
  eliminarVariante,
  guardarProducto,
  moverAFamilia,
  obtenerProducto,
  registrarEntradaCompra,
} from '../electron/db/repositories/productos';
import { cargarIdentidadTerminal, estadoTerminal, rutaTerminal, validarDatosTerminal } from '../electron/main/terminal';
import { validarConfigSync } from '../electron/main/configSync';
import { cerrarSesion, iniciarSesion, requierePermiso } from '../electron/main/session';
import { construirId, terminalDeId } from '../src/utils/idsGlobales';
import { coincideFolio } from '../src/utils/folio';
import { formatoFolio } from '../src/utils/format';
import type { AjustesImpresora, ProductoDetalle, ProductoGuardarInput } from '../src/types/pos';
import { abrir, baseNueva, carpetaTemporal, cerrarYBorrar } from './ayudas';

const CODIGO_BOLILLO = '2000000000039'; // producto 3, unidad, 120 en existencia
const CODIGO_PAN_BLANCO = '2000000000046'; // producto 4 (familia 4)
const CODIGO_REFRESCO = '2000000000053'; // producto 5

type Terminal = { terminal_id: number; caja_id: number; serie: string };

/** Base demo nueva + userData temporal con terminal.json. */
function entorno(terminal: Terminal = { terminal_id: 0, caja_id: 1, serie: 'A' }) {
  const { carpeta } = baseNueva(true);
  const userData = path.join(carpeta, 'userData');
  fs.mkdirSync(userData);
  getDb().prepare("INSERT OR IGNORE INTO cajas (id, nombre) VALUES (2, 'Caja 2')").run();
  const comoTerminal = (t: Terminal) => {
    fs.writeFileSync(rutaTerminal(userData), JSON.stringify(t));
    const e = cargarIdentidadTerminal(userData);
    assert.equal(e.error, null, e.error ?? '');
  };
  comoTerminal(terminal);
  return { carpeta, userData, comoTerminal };
}

function entrar(usuario = 'admin', clave = 'admin123') {
  const u = autenticar(usuario, clave);
  iniciarSesion(u, permisosDe(u.id));
  return u;
}

const pendientes = (): Record<string, number> =>
  Object.fromEntries(
    (getDb().prepare('SELECT tabla, COUNT(*) n FROM sync_pendiente GROUP BY tabla').all() as { tabla: string; n: number }[]).map((f) => [f.tabla, f.n]),
  );
const limpiarCola = () => getDb().exec('DELETE FROM sync_pendiente');
const alcanceDe = (tabla: string, id: number) => getDb().prepare('SELECT alcance FROM sync_pendiente WHERE tabla = ? AND fila_id = ?').pluck().get(tabla, id);

/** Abre turno en la caja de la terminal actual y devuelve el contexto de venta. */
function turno(cajaId: number, usuarioId: number) {
  const t = turnoAbierto(cajaId) ?? abrirTurno(cajaId, usuarioId, 0);
  return { turnoId: t.id, usuarioId };
}

function vender(codigo: string, cantidad: number, ctx: { turnoId: number; usuarioId: number }) {
  const r = agregarPorCodigo(null, codigo, cantidad, ctx);
  assert.equal(r.tipo, 'agregado');
  if (r.tipo !== 'agregado') throw new Error('no se agrego');
  const total = obtenerTicket(r.ticket.id).totales.totalCentavos;
  const cobro = cobrarTicket({ ticketId: r.ticket.id, pagos: [{ metodo: 'efectivo', montoCentavos: total, recibidoCentavos: total }], clienteId: null }, ctx);
  return { ...cobro, lineaId: r.lineaId };
}

function inputDesde(p: ProductoDetalle, cambios: Partial<ProductoGuardarInput> = {}): ProductoGuardarInput {
  return {
    id: p.id,
    familiaId: p.familiaId,
    nombre: p.nombre,
    marcaId: p.marcaId,
    departamentoId: p.departamentoId,
    tipoVenta: p.tipoVenta,
    unidadMedidaId: p.unidadMedidaId,
    controlaInventario: p.controlaInventario,
    presentacionCantidad: p.presentacionCantidad,
    presentacionUnidad: p.presentacionUnidad,
    presentacion: p.presentacionCantidad === null ? p.presentacion : null,
    sabor: p.sabor,
    precioCostoCentavos: p.precioCostoCentavos,
    precioVentaCentavos: p.precioVentaCentavos,
    precioMayoreoCentavos: p.precioMayoreoCentavos,
    cantidadMayoreo: p.cantidadMayoreo,
    inventarioMinimo: p.inventarioMinimo,
    esAccesoRapido: p.esAccesoRapido,
    activo: p.activo,
    impuestoIds: p.impuestoIds,
    codigos: p.codigos.map((c) => ({ ...c })),
    ...cambios,
  };
}

function productoNuevo(nombre: string, codigo: string, extra: Partial<ProductoGuardarInput> = {}): ProductoGuardarInput {
  return {
    nombre,
    marcaId: null,
    departamentoId: null,
    tipoVenta: 'unidad',
    unidadMedidaId: 1,
    controlaInventario: true,
    presentacionCantidad: null,
    presentacionUnidad: null,
    presentacion: null,
    sabor: null,
    precioCostoCentavos: 500,
    precioVentaCentavos: 900,
    precioMayoreoCentavos: 0,
    cantidadMayoreo: 0,
    inventarioMinimo: 0,
    esAccesoRapido: false,
    activo: true,
    impuestoIds: [],
    codigos: [{ codigoBarras: codigo, descripcionPresentacion: 'Pieza', factorConversion: 1, precioVentaCentavos: null, esPrincipal: true }],
    inventarioInicial: 10,
    ...extra,
  };
}

// ---------------------------------------------------------------------
// Ids globales
// ---------------------------------------------------------------------
test('nuevoId: rangos por terminal, contadores propios y rollback', () => {
  const { carpeta, comoTerminal } = entorno();
  try {
    const maxProductos = sql('SELECT MAX(id) FROM productos').pluck().get() as number;
    assert.equal(nuevoId('productos'), maxProductos + 1);
    assert.equal(nuevoId('productos'), maxProductos + 2);

    comoTerminal({ terminal_id: 1, caja_id: 2, serie: 'B' });
    assert.equal(nuevoId('productos'), 2 ** 40 + 1);
    assert.equal(terminalDeId(nuevoId('productos')), 1);

    comoTerminal({ terminal_id: 1000, caja_id: 2, serie: 'W' });
    assert.equal(nuevoId('tickets'), construirId(1000, 1));
    assert.equal(terminalDeId(nuevoId('tickets')), 1000);

    // Rollback: el contador vuelve atras junto con la transaccion
    comoTerminal({ terminal_id: 0, caja_id: 1, serie: 'A' });
    const leer = () => sql('SELECT ultimo FROM sync_contadores WHERE tabla = ?').pluck().get('departamentos');
    nuevoId('departamentos');
    const antes = leer();
    assert.throws(() =>
      transaccion(() => {
        nuevoId('departamentos');
        throw new Error('falla');
      }),
    );
    assert.equal(leer(), antes);

    fijarIdentidad(null);
    assert.throws(() => nuevoId('tickets'), /identidad de terminal/);
    assert.equal(identidadActual(), null);
  } finally {
    cerrarYBorrar(carpeta);
  }
});

test('una base de la caja A usada como terminal B emite ids en el rango de B y no renumera nada', () => {
  const { carpeta, comoTerminal } = entorno();
  try {
    const u = entrar();
    vender(CODIGO_BOLILLO, 1, turno(1, u.id));
    comoTerminal({ terminal_id: 1, caja_id: 2, serie: 'B' });
    entrar();
    const ctxB = turno(2, u.id);
    const rB = vender(CODIGO_BOLILLO, 1, ctxB);
    assert.equal(terminalDeId(rB.ticketId), 1);
    assert.equal(terminalDeId(ctxB.turnoId), 1);
    assert.ok((sql('SELECT MAX(id) FROM tickets WHERE id < ?').pluck().get(2 ** 40) as number) < 1000, 'los ids de A no cambiaron');
  } finally {
    cerrarSesion();
    cerrarYBorrar(carpeta);
  }
});

// ---------------------------------------------------------------------
// Folios por serie y Ventas del Dia
// ---------------------------------------------------------------------
test('folio por serie: A y B repiten el mismo numero; la busqueda acepta serie o solo numero', () => {
  const { carpeta, comoTerminal } = entorno();
  try {
    const u = entrar();
    const ctxA = turno(1, u.id);
    const a1 = vender(CODIGO_BOLILLO, 1, ctxA);
    const a2 = vender(CODIGO_BOLILLO, 2, ctxA);
    assert.deepEqual([a1.serie, a1.folio, a2.serie, a2.folio], ['A', 1, 'A', 2]);

    comoTerminal({ terminal_id: 1, caja_id: 2, serie: 'B' });
    entrar();
    const ctxB = turno(2, u.id);
    const b1 = vender(CODIGO_BOLILLO, 1, ctxB);
    assert.deepEqual([b1.serie, b1.folio], ['B', 1]);
    const b2 = vender(CODIGO_BOLILLO, 1, ctxB);
    assert.equal(b2.folio, 2);

    assert.throws(() => sql("UPDATE tickets SET folio = 1, serie = 'A' WHERE id = ?").run(b2.ticketId), /UNIQUE/);

    assert.equal(ultimaVenta(ctxB.turnoId)?.serie, 'B');
    const ventas = listarVentas({ fecha: null }).ventas;
    assert.deepEqual(ventas.map((v) => formatoFolio(v.serie, v.folio)).sort(), ['A-1', 'A-2', 'B-1', 'B-2']);
    assert.equal(detalleVenta(b1.ticketId).serie, 'B');
    assert.match(kardexProducto(3).find((k) => k.ticketId === b1.ticketId)?.nota ?? '', /B-1/);

    const busca = (t: string) => ventas.filter((v) => coincideFolio(v.serie, v.folio, t)).map((v) => formatoFolio(v.serie, v.folio)).sort();
    assert.deepEqual(busca('a-2'), ['A-2']);
    assert.deepEqual(busca('b-1'), ['B-1']);
    assert.deepEqual(busca('1'), ['A-1', 'B-1']);
    assert.deepEqual(busca('2'), ['A-2', 'B-2']);
    assert.deepEqual(busca('c-1'), []);
  } finally {
    cerrarSesion();
    cerrarYBorrar(carpeta);
  }
});

test('el folio de la serie A continua en 94207 tras 94206 y B arranca en 1', () => {
  const { carpeta, comoTerminal } = entorno();
  try {
    const u = entrar();
    const ctxA = turno(1, u.id);
    const primero = vender(CODIGO_BOLILLO, 1, ctxA);
    sql('UPDATE tickets SET folio = 94206 WHERE id = ?').run(primero.ticketId);
    const siguiente = vender(CODIGO_BOLILLO, 1, ctxA);
    assert.equal(formatoFolio(siguiente.serie, siguiente.folio), 'A-94207');
    assert.ok(coincideFolio('A', 94207, 'a-94207') && coincideFolio('A', 94207, '94207') && coincideFolio('A', 94207, '9420'));
    comoTerminal({ terminal_id: 1, caja_id: 2, serie: 'B' });
    entrar();
    assert.equal(formatoFolio('B', vender(CODIGO_BOLILLO, 1, turno(2, u.id)).folio), 'B-1');
  } finally {
    cerrarSesion();
    cerrarYBorrar(carpeta);
  }
});

// ---------------------------------------------------------------------
// Captura (outbox)
// ---------------------------------------------------------------------
test('vender encola tickets e historial_inventario, nunca productos; los borradores no se encolan', () => {
  const { carpeta } = entorno();
  try {
    const u = entrar();
    const ctx = turno(1, u.id);
    limpiarCola();

    const r = agregarPorCodigo(null, CODIGO_BOLILLO, 3, ctx);
    assert.equal(r.tipo, 'agregado');
    assert.deepEqual(pendientes(), {});
    nuevoTicket(ctx);
    assert.deepEqual(pendientes(), {});
    if (r.tipo !== 'agregado') return;

    const total = obtenerTicket(r.ticket.id).totales.totalCentavos;
    cobrarTicket({ ticketId: r.ticket.id, pagos: [{ metodo: 'efectivo', montoCentavos: total }], clienteId: null }, ctx);
    const cola = pendientes();
    assert.equal(cola.tickets, 1);
    assert.equal(cola.historial_inventario, 1);
    assert.equal(cola.productos, undefined, 'una venta no debe encolar productos');
    assert.equal(cola.ticket_detalles, undefined);
    assert.equal(sql('SELECT inventario_actual FROM productos WHERE id = 3').pluck().get(), 117);

    // Cancelar un ticket abierto con lineas deja constancia al pasar a estado final
    limpiarCola();
    const c = agregarPorCodigo(null, CODIGO_BOLILLO, 1, ctx);
    assert.equal(c.tipo, 'agregado');
    assert.deepEqual(pendientes(), {});
    if (c.tipo === 'agregado') {
      cancelarTicket(c.ticket.id, 'prueba', ctx);
      assert.deepEqual(pendientes(), { tickets: 1 });
    }

    limpiarCola();
    registrarMovimientoCaja(ctx.turnoId, u.id, 'entrada', 5000, 'cambio');
    assert.deepEqual(pendientes(), { movimientos_caja: 1 });
    assert.equal(movimientosTurno(ctx.turnoId).length, 1);
  } finally {
    cerrarSesion();
    cerrarYBorrar(carpeta);
  }
});

test('editar un precio 5 veces encola productos una sola vez como precios; luego promueve a ficha, nunca al reves', () => {
  const { carpeta } = entorno();
  try {
    entrar();
    limpiarCola();
    for (let i = 1; i <= 5; i++) cambiarPrecios(5, 1350 + i, 1800 + i);
    assert.equal(pendientes().productos, 1);
    assert.equal(alcanceDe('productos', 5), 'precios');

    guardarProducto(inputDesde(obtenerProducto(5), { sabor: 'Cero azucar' }), 1);
    assert.equal(pendientes().productos, 1);
    assert.equal(alcanceDe('productos', 5), 'ficha');

    cambiarPrecios(5, 1400, 1900);
    assert.equal(alcanceDe('productos', 5), 'ficha', 'un cambio de precio no degrada la ficha');

    // Guardar la ficha completa cambiando SOLO el precio sigue siendo "precios"
    limpiarCola();
    const p7 = obtenerProducto(7);
    guardarProducto(inputDesde(p7, { precioVentaCentavos: p7.precioVentaCentavos + 100 }), 1);
    assert.equal(alcanceDe('productos', 7), 'precios');

    // Cambiar un codigo (hijo) promueve a ficha
    guardarProducto(inputDesde(p7, { codigos: [{ ...p7.codigos[0], descripcionPresentacion: 'Botella' }] }), 1);
    assert.equal(alcanceDe('productos', 7), 'ficha');

    // Entradas y ajustes: solo kardex (el saldo viaja como delta)
    limpiarCola();
    registrarEntradaCompra(8, 12, null, 'compra', 1);
    ajustarInventario(8, 20, 'conteo', 1);
    const cola = pendientes();
    assert.equal(cola.historial_inventario, 2);
    assert.equal(cola.productos, undefined);
  } finally {
    cerrarSesion();
    cerrarYBorrar(carpeta);
  }
});

test('ajustes: negocio_* se encola; impresora_* y cajon_* (locales) no', () => {
  const { carpeta } = entorno();
  try {
    limpiarCola();
    escribirNegocio({ nombre: 'Abarrotes Pepe', direccion: 'Calle 1', telefono: '555', rfc: 'XAXX010101000', mensajePie: 'Gracias' });
    assert.equal(pendientes().ajustes, 5);
    assert.equal(leerNegocio({ nombre: 'x', direccion: '', telefono: '', rfc: '', mensajePie: '' }).nombre, 'Abarrotes Pepe');
    limpiarCola();
    escribirAjustesImpresora({
      tipo: 'archivo', destino: 'x.bin', anchoPapel: 58, columnas: 32, tamanoFuente: 12, modo: 'escpos', fuente: 'Consolas',
      fuenteNormalTotales: false, negritas: false, cortarPapel: true,
    } as unknown as AjustesImpresora);
    assert.deepEqual(pendientes(), {});
    assert.ok((sql("SELECT COUNT(*) FROM ajustes WHERE clave LIKE 'impresora\\_%' ESCAPE '\\'").pluck().get() as number) > 0);
  } finally {
    cerrarYBorrar(carpeta);
  }
});

test('mientras se aplican cambios bajados (aplicando = 1) nada se encola', () => {
  const { carpeta } = entorno();
  try {
    entrar();
    limpiarCola();
    sql('UPDATE sync_estado SET aplicando = 1').run();
    cambiarPrecios(5, 1, 2);
    guardarCatalogo('marca', { nombre: 'Remota' });
    assert.deepEqual(pendientes(), {});
    sql('UPDATE sync_estado SET aplicando = 0').run();
    cambiarPrecios(5, 3, 4);
    assert.equal(pendientes().productos, 1);
  } finally {
    cerrarSesion();
    cerrarYBorrar(carpeta);
  }
});

// ---------------------------------------------------------------------
// Permisos solo por cuenta, en cualquier terminal
// ---------------------------------------------------------------------
test('en la terminal B un admin hace todo; un usuario sin permiso sigue restringido por su cuenta', () => {
  const { carpeta } = entorno({ terminal_id: 1, caja_id: 2, serie: 'B' });
  try {
    getDb()
      .prepare("INSERT INTO usuarios (id, nombre_completo, usuario, password_hash, rol_id) VALUES (2, 'Cajero', 'cajero', (SELECT password_hash FROM usuarios WHERE id = 1), 2)")
      .run();
    assert.equal(estadoTerminal().identidad?.terminalId, 1);

    const admin = entrar('admin', 'admin123');
    for (const permiso of ['productos.editar', 'inventario.ajustar', 'ventas.cobrar', 'ventas.cancelar', 'caja.movimientos', 'config.editar']) {
      assert.doesNotThrow(() => requierePermiso(permiso), permiso);
    }
    const ctx = turno(2, admin.id);

    const marca = crearMarca('Marca B');
    assert.equal(terminalDeId(marca.id), 1);
    const nuevo = guardarProducto(productoNuevo('Galletas B', '7501111111111', { marcaId: marca.id }), admin.id);
    assert.equal(terminalDeId(nuevo.id), 1);
    assert.equal(terminalDeId(nuevo.familiaId), 1);
    assert.equal(terminalDeId(nuevo.codigos[0].id as number), 1);
    const dosCodigos = guardarProducto(
      inputDesde(nuevo, { codigos: [...nuevo.codigos, { codigoBarras: '7501111111128', descripcionPresentacion: 'Caja', factorConversion: 12, precioVentaCentavos: null, esPrincipal: false }] }),
      admin.id,
    );
    assert.equal(dosCodigos.codigos.length, 2);
    cambiarPrecios(nuevo.id, 600, 1000);
    registrarEntradaCompra(nuevo.id, 5, 650, 'compra B', admin.id);
    ajustarInventario(nuevo.id, 12, 'conteo B', admin.id);
    const cliente = guardarCliente({ nombre: 'Cliente B', telefono: null, direccion: null, limiteCreditoCentavos: 0, activo: true });
    assert.equal(terminalDeId(cliente.id), 1);

    const venta = vender('7501111111111', 2, ctx);
    assert.equal(formatoFolio(venta.serie, venta.folio), 'B-1');
    assert.equal(terminalDeId(venta.ticketId), 1);
    const dev = registrarDevolucion({ ticketId: venta.ticketId, metodo: 'efectivo', motivo: 'prueba', lineas: [{ lineaId: venta.lineaId, cantidad: 1 }] }, ctx);
    assert.equal(terminalDeId(dev.devolucionId), 1);
    registrarMovimientoCaja(ctx.turnoId, admin.id, 'entrada', 1000, 'ingreso');

    // moverAFamilia: la variante conserva su id y pasa a la familia del Bolillo (3)
    const mov = moverAFamilia({ productoId: nuevo.id, familiaDestinoId: 3, presentacionCantidad: null, presentacionUnidad: null, presentacionTextoLibre: 'Galleta', sabor: null });
    assert.equal(mov.productoId, nuevo.id);
    assert.equal(mov.familiaOrigenEliminada, true);

    // Cajero: depende solo de su cuenta, tambien en la terminal B
    const cajero = entrar('cajero', 'admin123');
    assert.equal(cajero.rol, 'cajero');
    assert.doesNotThrow(() => requierePermiso('ventas.cobrar'));
    for (const permiso of ['productos.editar', 'inventario.ajustar', 'config.editar']) {
      assert.throws(() => requierePermiso(permiso), /permiso/, permiso);
    }
  } finally {
    cerrarSesion();
    cerrarYBorrar(carpeta);
  }
});

// ---------------------------------------------------------------------
// Conteo, lapidas y borrado logico
// ---------------------------------------------------------------------
test('ajustarInventario guarda el conteo fisico; ventas y entradas no', () => {
  const { carpeta } = entorno();
  try {
    const u = entrar();
    const ctx = turno(1, u.id);
    vender(CODIGO_BOLILLO, 4, ctx); // 120 -> 116
    registrarEntradaCompra(3, 10, null, 'compra', u.id); // 126
    ajustarInventario(3, 100, 'conteo fisico', u.id);
    const filas = getDb()
      .prepare('SELECT tipo_movimiento, cantidad, stock_resultante, conteo FROM historial_inventario WHERE producto_id = 3 ORDER BY creado_en, id')
      .all() as { tipo_movimiento: string; cantidad: number; stock_resultante: number; conteo: number | null }[];
    const ajuste = filas.at(-1)!;
    assert.equal(ajuste.stock_resultante, 100);
    assert.equal(ajuste.conteo, 100);
    assert.equal(ajuste.cantidad, -26);
    assert.ok(filas.slice(0, -1).every((f) => f.conteo === null));
    // La existencia nunca bloquea una venta
    vender(CODIGO_BOLILLO, 150, ctx);
    assert.equal(sql('SELECT inventario_actual FROM productos WHERE id = 3').pluck().get(), -50);
  } finally {
    cerrarSesion();
    cerrarYBorrar(carpeta);
  }
});

test('moverAFamilia deja lapida (no DELETE) en la familia vacia y conserva id, codigos e historial', () => {
  const { carpeta } = entorno();
  try {
    const u = entrar();
    const venta = vender(CODIGO_PAN_BLANCO, 1, turno(1, u.id));
    const antes = obtenerProducto(4);
    const familiasAntes = sql('SELECT COUNT(*) FROM productos_familia').pluck().get();
    const r = moverAFamilia({ productoId: 4, familiaDestinoId: 3, presentacionCantidad: null, presentacionUnidad: null, presentacionTextoLibre: 'Grande', sabor: null });
    assert.equal(r.familiaOrigenEliminada, true);
    assert.equal(sql('SELECT COUNT(*) FROM productos_familia').pluck().get(), familiasAntes, 'ninguna fila se borro');
    assert.equal(sql('SELECT eliminado FROM productos_familia WHERE id = 4').pluck().get(), 1);
    const despues = obtenerProducto(4);
    assert.equal(despues.id, 4);
    assert.equal(despues.familiaId, 3);
    assert.deepEqual(despues.codigos.map((c) => c.id), antes.codigos.map((c) => c.id));
    assert.equal(despues.precioVentaCentavos, antes.precioVentaCentavos);
    assert.equal(sql('SELECT producto_id FROM ticket_detalles WHERE ticket_id = ?').pluck().get(venta.ticketId), 4);
  } finally {
    cerrarSesion();
    cerrarYBorrar(carpeta);
  }
});

test('eliminar variante/familia sin historial = lapida; el codigo y la variante pueden volver a darse de alta', () => {
  const { carpeta } = entorno();
  try {
    entrar();
    const extra = { presentacionCantidad: 10, presentacionUnidad: 'g', sabor: 'Menta', inventarioInicial: 0 };
    const p = guardarProducto(productoNuevo('Chicle', '7502222222222', extra), 1);
    const filasAntes = sql('SELECT COUNT(*) FROM productos').pluck().get();
    const e = eliminarVariante(p.id);
    assert.equal(e.resultado, 'eliminado');
    assert.equal(sql('SELECT COUNT(*) FROM productos').pluck().get(), filasAntes, 'la fila sigue (lapida)');
    assert.deepEqual(sql('SELECT eliminado, activo FROM productos WHERE id = ?').get(p.id), { eliminado: 1, activo: 0 });
    assert.equal(sql('SELECT eliminado FROM productos_familia WHERE id = ?').pluck().get(p.familiaId), 1);
    assert.deepEqual(sql('SELECT eliminado, es_principal FROM producto_codigos WHERE producto_id = ?').get(p.id), { eliminado: 1, es_principal: 0 });
    assert.equal(buscarProductos('7502222222222').length, 0);

    // Mismo codigo y misma variante otra vez
    const otra = guardarProducto(productoNuevo('Chicle', '7502222222222', extra), 1);
    assert.notEqual(otra.id, p.id);
    assert.equal(buscarProductos('7502222222222')[0].productoId, otra.id);
    assert.equal(sql("SELECT COUNT(*) FROM producto_codigos WHERE codigo_barras = '7502222222222'").pluck().get(), 2);

    // Un codigo vigente sigue siendo unico
    assert.throws(() => guardarProducto(productoNuevo('Otro', '7502222222222', { inventarioInicial: 0 }), 1));

    // Quitar un codigo al editar deja lapida y libera el codigo
    const dos = guardarProducto(
      inputDesde(otra, { codigos: [...otra.codigos, { codigoBarras: '7503333333333', descripcionPresentacion: 'Caja', factorConversion: 10, precioVentaCentavos: null, esPrincipal: false }] }),
      1,
    );
    const sinCaja = guardarProducto(inputDesde(dos, { codigos: dos.codigos.filter((c) => c.codigoBarras !== '7503333333333') }), 1);
    assert.equal(sinCaja.codigos.length, 1);
    assert.equal(sql("SELECT eliminado FROM producto_codigos WHERE codigo_barras = '7503333333333'").pluck().get(), 1);

    // Familia completa
    const f = guardarProducto(productoNuevo('Dulce', '7504444444444', { inventarioInicial: 0 }), 1);
    assert.equal(eliminarFamilia(f.familiaId).resultado, 'eliminado');
    assert.equal(sql('SELECT eliminado FROM productos_familia WHERE id = ?').pluck().get(f.familiaId), 1);
    assert.equal(sql('SELECT COUNT(*) FROM productos WHERE familia_id = ? AND eliminado = 1').pluck().get(f.familiaId), 1);
  } finally {
    cerrarSesion();
    cerrarYBorrar(carpeta);
  }
});

test('eliminar marca y proveedor = lapida con el nombre liberado; con productos solo se desactivan', () => {
  const { carpeta } = entorno();
  try {
    entrar();
    const m = guardarCatalogo('marca', { nombre: 'Temporal' });
    eliminarCatalogo('marca', m.id);
    assert.deepEqual(sql('SELECT eliminado, activo FROM marcas WHERE id = ?').get(m.id), { eliminado: 1, activo: 0 });
    assert.ok(!listarCatalogo('marca').some((x) => x.id === m.id));
    const otra = guardarCatalogo('marca', { nombre: 'Temporal' });
    assert.notEqual(otra.id, m.id);

    const prov = guardarCatalogo('proveedor', { nombre: 'Prov', telefono: '', direccion: '' });
    eliminarCatalogo('proveedor', prov.id);
    assert.notEqual(guardarCatalogo('proveedor', { nombre: 'Prov', telefono: '', direccion: '' }).id, prov.id);

    const conProductos = listarCatalogo('marca').find((x) => x.productosVinculados > 0);
    assert.ok(conProductos, 'el demo trae marcas con productos');
    assert.throws(() => eliminarCatalogo('marca', conProductos.id));
    assert.equal(activarCatalogo('marca', conProductos.id, false).activo, false);
  } finally {
    cerrarSesion();
    cerrarYBorrar(carpeta);
  }
});

test('devolver un ticket que aun no esta en esta caja avisa que no se ha sincronizado', () => {
  const { carpeta } = entorno();
  try {
    const u = entrar();
    const ctx = turno(1, u.id);
    assert.throws(
      () => registrarDevolucion({ ticketId: 2 ** 41 + 7, metodo: 'efectivo', motivo: '', lineas: [{ lineaId: 1, cantidad: 1 }] }, ctx),
      /todavía no se sincroniza/,
    );
    const venta = vender(CODIGO_REFRESCO, 2, ctx);
    const r = registrarDevolucion({ ticketId: venta.ticketId, metodo: 'efectivo', motivo: 'sobra', lineas: [{ lineaId: venta.lineaId, cantidad: 1 }] }, ctx);
    assert.ok(r.reembolsoCentavos > 0);
  } finally {
    cerrarSesion();
    cerrarYBorrar(carpeta);
  }
});

test('cambiarPassword (en transaccion) valida y encola al usuario', () => {
  const { carpeta } = entorno();
  try {
    const u = entrar();
    limpiarCola();
    assert.throws(() => cambiarPassword(u.id, 'mala', 'nueva12345'));
    assert.deepEqual(pendientes(), {});
    cambiarPassword(u.id, 'admin123', 'nueva12345');
    assert.deepEqual(pendientes(), { usuarios: 1 });
    assert.doesNotThrow(() => autenticar('admin', 'nueva12345'));
  } finally {
    cerrarSesion();
    cerrarYBorrar(carpeta);
  }
});

// ---------------------------------------------------------------------
// terminal.json, sync.json, epoca
// ---------------------------------------------------------------------
test('terminal.json: validacion de campos; el formato no tiene rol', () => {
  const ok = validarDatosTerminal({ terminal_id: 0, caja_id: 1, serie: 'A' });
  assert.deepEqual([ok.terminal_id, ok.caja_id, ok.serie, ok.entorno], [0, 1, 'A', 'produccion']);
  assert.equal(validarDatosTerminal({ terminal_id: 1000, caja_id: 3, serie: 'W1', entorno: 'staging' }).entorno, 'staging');
  for (const mal of [
    null, [], { caja_id: 1, serie: 'A' }, { terminal_id: -1, caja_id: 1, serie: 'A' }, { terminal_id: 8192, caja_id: 1, serie: 'A' },
    { terminal_id: 1.5, caja_id: 1, serie: 'A' }, { terminal_id: 0, caja_id: 0, serie: 'A' }, { terminal_id: 0, caja_id: 1, serie: 'a' },
    { terminal_id: 0, caja_id: 1, serie: 'ABCD' }, { terminal_id: 0, caja_id: 1, serie: 'A', entorno: 'otro' },
  ]) {
    assert.throws(() => validarDatosTerminal(mal), Error, JSON.stringify(mal));
  }
  assert.equal('rol' in validarDatosTerminal({ terminal_id: 0, caja_id: 1, serie: 'A', rol: 'secundaria' }), false);
});

test('identidad: primera PC se inicializa 0/A; sin identidad valida no se abre sesion ni se adivina la caja', () => {
  const { carpeta, userData } = entorno();
  try {
    sql('UPDATE cajas SET activo = 0 WHERE id = 2').run(); // una sola caja activa: es la de esta PC
    fs.rmSync(rutaTerminal(userData));
    assert.equal(cargarIdentidadTerminal(userData).error, null);
    const guardado = JSON.parse(fs.readFileSync(rutaTerminal(userData), 'utf8'));
    assert.deepEqual([guardado.terminal_id, guardado.caja_id, guardado.serie], [0, 1, 'A']);
    assert.deepEqual(identidadActual(), { terminalId: 0, cajaId: 1, serie: 'A' });
    entrar();
    cerrarSesion();

    // Archivo corrupto: no se sobreescribe ni se cae a la primera caja
    fs.writeFileSync(rutaTerminal(userData), '{ no es json');
    assert.ok(cargarIdentidadTerminal(userData).error);
    assert.equal(fs.readFileSync(rutaTerminal(userData), 'utf8'), '{ no es json');
    assert.equal(identidadActual(), null);
    assert.throws(() => entrar(), /terminal/i);

    // Caja inexistente
    fs.writeFileSync(rutaTerminal(userData), JSON.stringify({ terminal_id: 1, caja_id: 99, serie: 'B' }));
    assert.ok(cargarIdentidadTerminal(userData).error);
    // Caja inactiva
    fs.writeFileSync(rutaTerminal(userData), JSON.stringify({ terminal_id: 1, caja_id: 2, serie: 'B' }));
    assert.ok(cargarIdentidadTerminal(userData).error);
    assert.throws(() => entrar(), /terminal/i);

    // Varias cajas activas y sin archivo: no se adivina
    sql('UPDATE cajas SET activo = 1 WHERE id = 2').run();
    fs.rmSync(rutaTerminal(userData));
    assert.ok(cargarIdentidadTerminal(userData).error);
    assert.equal(fs.existsSync(rutaTerminal(userData)), false);
  } finally {
    cerrarSesion();
    cerrarYBorrar(carpeta);
  }
});

test('sync.json: rechaza service_role/secret, http y campos mal formados; el codigo no lleva URLs ni llaves', () => {
  const llave = 'x'.repeat(40);
  const ok = validarConfigSync({ habilitado: true, entorno: 'staging', url: 'https://abc.supabase.co/', publishable_key: llave, correo: 'caja0@ejemplo.mx' });
  assert.deepEqual(ok, { habilitado: true, entorno: 'staging', url: 'https://abc.supabase.co', publishable_key: llave, correo: 'caja0@ejemplo.mx' });
  assert.equal(validarConfigSync({}).habilitado, false); // por omision: nada configurado, nada habilitado
  assert.equal(validarConfigSync({}).url, '');
  const base = { habilitado: true, url: 'https://abc.supabase.co', publishable_key: llave, correo: 'a@b.mx' };
  assert.throws(() => validarConfigSync({ ...base, publishable_key: 'sb_secret_' + 'a'.repeat(30) }), /servicio|service_role|secret/);
  assert.throws(() => validarConfigSync({ ...base, service_role: llave }), /service_role|secret/);
  const jwtServicio = ['e30', Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url'), 'firma'].join('.');
  assert.throws(() => validarConfigSync({ ...base, publishable_key: jwtServicio }), /service_role/);
  assert.throws(() => validarConfigSync({ ...base, url: 'http://abc.supabase.co' }), /https/);
  assert.throws(() => validarConfigSync({ ...base, publishable_key: 'corta' }));
  assert.throws(() => validarConfigSync({ ...base, entorno: 'otro' }));
  assert.throws(() => validarConfigSync({ ...base, correo: '' }));
  assert.throws(() => validarConfigSync([]));
  const fuente = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main', 'configSync.ts'), 'utf8');
  assert.equal(/eyJ[A-Za-z0-9_-]{20,}/.test(fuente.replace(/\/\/.*$/gm, '')) || /https:\/\/[a-z0-9]{15,}\.supabase\.co/.test(fuente), false);
});

test('restaurar: rotarEpocaEnArchivo cambia la epoca y apaga `aplicando`; una base vieja sin sync_estado se respeta', () => {
  const carpeta = carpetaTemporal();
  try {
    const ruta = path.join(carpeta, 'candidato.db');
    abrir(ruta);
    const antes = getDb().prepare('SELECT epoca FROM sync_estado').pluck().get() as string;
    getDb().prepare('UPDATE sync_estado SET aplicando = 1').run();
    closeDatabase();
    const nueva = rotarEpocaEnArchivo(ruta);
    assert.match(nueva ?? '', /^[0-9a-f]{16}$/);
    assert.notEqual(nueva, antes);
    const leido = new Database(ruta, { readonly: true });
    const fila = leido.prepare('SELECT epoca, aplicando FROM sync_estado').get() as { epoca: string; aplicando: number };
    leido.close();
    assert.deepEqual(fila, { epoca: nueva, aplicando: 0 });

    const vieja = path.join(carpeta, 'vieja.db');
    const d = new Database(vieja);
    d.exec('CREATE TABLE usuarios (id INTEGER)');
    d.close();
    assert.equal(rotarEpocaEnArchivo(vieja), null);
  } finally {
    cerrarYBorrar(carpeta);
  }
});

test('la identidad de la terminal no vive dentro de pos.db', () => {
  const { carpeta } = entorno();
  try {
    assert.equal(getDb().prepare("SELECT COUNT(*) FROM ajustes WHERE clave LIKE '%terminal%' OR clave LIKE '%serie%'").pluck().get(), 0);
  } finally {
    cerrarYBorrar(carpeta);
  }
});
