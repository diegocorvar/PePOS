// Bloque 3: promociones por cantidad en F3 > Promociones. La tabla ya existia (v6 / Supabase 0001); aqui se prueban
// el CRUD, la validacion de rangos y traslapes, la baja logica con reutilizacion del lugar (UNIQUE producto+desde),
// lo que sube a la cola de sincronizacion, el calculo en F1 (piezas contra kilos) y la bajada sin choques.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getDb } from '../electron/db/connection';
import { guardarProducto } from '../electron/db/repositories/productos';
import {
  eliminarPromocion,
  guardarPromocion,
  listarPromociones,
  productoParaPromocion,
} from '../electron/db/repositories/promociones';
import { agregarProducto, establecerCantidad, obtenerTicket, alternarMayoreo } from '../electron/db/repositories/tickets';
import { abrirTurno } from '../electron/db/repositories/turnos';
import { aplicarPagina, cursorLocal } from '../electron/main/sync/aplicarPull';
import { errorCantidad, promocionBajoCosto, rangosSeTraslapan, validarPromocion } from '../src/utils/promociones';
import type { ProductoGuardarInput, PromocionInput, ResultadoAgregar } from '../src/types/pos';
import { baseNueva, cerrarYBorrar, comoTerminal, TERMINAL_A } from './ayudas';

const PZA = 1;
const KG = 2;

function alta(nombre: string, codigo: string, cambios: Partial<ProductoGuardarInput> = {}): ProductoGuardarInput {
  return {
    nombre,
    marcaId: null,
    departamentoId: null,
    tipoVenta: 'unidad',
    unidadMedidaId: PZA,
    controlaInventario: true,
    presentacionCantidad: null,
    presentacionUnidad: null,
    presentacion: null,
    sabor: null,
    precioCostoCentavos: 1200,
    precioVentaCentavos: 2000,
    precioMayoreoCentavos: 0,
    cantidadMayoreo: 0,
    inventarioMinimo: 0,
    esAccesoRapido: false,
    activo: true,
    impuestoIds: [],
    codigos: [{ codigoBarras: codigo, descripcionPresentacion: null, factorConversion: 1, precioVentaCentavos: null, esPrincipal: true }],
    inventarioInicial: 0,
    ...cambios,
  };
}

function preparar() {
  const { carpeta } = baseNueva();
  comoTerminal(TERMINAL_A);
  const ctx = { turnoId: abrirTurno(1, 1, 0).id, usuarioId: 1 };
  const refresco = guardarProducto(alta('Refresco prueba', '7501000000017', { precioMayoreoCentavos: 1800, cantidadMayoreo: 6 }), 1);
  const queso = guardarProducto(
    alta('Queso prueba', '7501000000024', { tipoVenta: 'granel', unidadMedidaId: KG, precioCostoCentavos: 9000, precioVentaCentavos: 14000 }),
    1,
  );
  return { carpeta, ctx, refresco, queso };
}

function promo(productoId: number, cambios: Partial<PromocionInput> = {}): PromocionInput {
  return { nombre: 'Promo', productoId, desde: 3, hasta: null, precioCentavos: 1700, ...cambios };
}

function agregado(r: ResultadoAgregar) {
  if (r.tipo !== 'agregado') throw new Error(`no se agrego: ${r.tipo}`);
  return r;
}

const linea = (ticketId: number) => obtenerTicket(ticketId).lineas[0];

test('validacion pura: enteros en piezas, 3 decimales en KG, rangos y traslapes', () => {
  assert.equal(errorCantidad(3, false), null);
  assert.match(errorCantidad(2.5, false)!, /entero/);
  assert.equal(errorCantidad(0.125, true), null);
  assert.match(errorCantidad(0.1255, true)!, /3 decimales/);
  assert.match(errorCantidad(0, true)!, /mayor que cero/);
  // inclusivos: 1–3 y 3–5 comparten el 3; «en adelante» choca con todo lo que empiece despues
  assert.equal(rangosSeTraslapan({ desde: 1, hasta: 3 }, { desde: 3, hasta: 5 }), true);
  assert.equal(rangosSeTraslapan({ desde: 1, hasta: 2 }, { desde: 3, hasta: 5 }), false);
  assert.equal(rangosSeTraslapan({ desde: 10, hasta: null }, { desde: 50, hasta: 60 }), true);
  assert.equal(rangosSeTraslapan({ desde: 1, hasta: 1.999 }, { desde: 2, hasta: null }), false);
  const base = { nombre: 'X', desde: 3, hasta: 5, precioCentavos: 100 };
  assert.equal(validarPromocion({ ...base, hasta: 2 }, false, [])?.campo, 'hasta');
  assert.equal(validarPromocion({ ...base, nombre: ' ' }, false, [])?.campo, 'nombre');
  assert.equal(validarPromocion({ ...base, precioCentavos: 0 }, false, [])?.campo, 'precio');
  assert.match(validarPromocion(base, false, [{ id: 9, desde: 5, hasta: null }])!.mensaje, /traslapa/);
  // La que se edita no choca consigo misma
  assert.equal(validarPromocion({ ...base, id: 9 }, false, [{ id: 9, desde: 3, hasta: 5 }]), null);
  assert.equal(promocionBajoCosto(1100, 1200), true);
  assert.equal(promocionBajoCosto(1200, 1200), false);
  assert.equal(promocionBajoCosto(1, 0), false);
});

test('CRUD: alta, lista, edicion sin cambios no ensucia la cola, traslapes y baja logica', () => {
  const { carpeta, refresco } = preparar();
  try {
    const db = getDb();
    const p = guardarPromocion(promo(refresco.id, { nombre: '  3 o más   refrescos ', hasta: 5 }));
    assert.equal(p.nombre, '3 o más refrescos');
    assert.equal(p.producto, 'Refresco prueba');
    assert.equal(p.codigoPrincipal, '7501000000017');
    assert.deepEqual([p.desde, p.hasta, p.precioCentavos, p.porPeso], [3, 5, 1700, false]);
    assert.deepEqual(listarPromociones().map((x) => x.id), [p.id]);
    // id global de la terminal y en la cola como ficha del producto
    const cola = () => db.prepare("SELECT alcance FROM sync_pendiente WHERE tabla = 'productos' AND fila_id = ?").pluck().get(refresco.id);
    assert.equal(cola(), 'ficha');

    db.prepare('DELETE FROM sync_pendiente').run();
    guardarPromocion({ ...promo(refresco.id, { nombre: '3 o más refrescos', hasta: 5 }), id: p.id });
    assert.equal(cola(), undefined, 'guardar sin cambios no debe encolar nada');

    assert.throws(() => guardarPromocion(promo(refresco.id, { desde: 5, hasta: 8 })), /traslapa/);
    assert.throws(() => guardarPromocion(promo(refresco.id, { desde: 1, hasta: null })), /traslapa/);
    assert.throws(() => guardarPromocion(promo(refresco.id, { desde: 6.5 })), /entero/);
    assert.throws(() => guardarPromocion(promo(refresco.id, { desde: 7, hasta: 6 })), /menor/);
    const otra = guardarPromocion(promo(refresco.id, { nombre: 'Caja', desde: 6, hasta: null, precioCentavos: 1500 }));
    assert.equal(productoParaPromocion(refresco.id)!.promociones.length, 2);

    const editada = guardarPromocion({ ...promo(refresco.id, { nombre: 'Tres', desde: 2, hasta: 4, precioCentavos: 1750 }), id: p.id });
    assert.equal(editada.id, p.id);
    assert.deepEqual([editada.desde, editada.hasta, editada.precioCentavos], [2, 4, 1750]);

    eliminarPromocion(otra.id);
    assert.deepEqual(listarPromociones().map((x) => x.id), [p.id]);
    assert.equal(db.prepare('SELECT activa FROM promociones_cantidad WHERE id = ?').pluck().get(otra.id), 0, 'baja logica');
    assert.throws(() => eliminarPromocion(otra.id), /ya no existe/);
    assert.throws(() => guardarPromocion({ ...promo(refresco.id), id: otra.id }), /ya no existe/);

    // Un alta en el mismo «desde» de la inactiva reutiliza su fila (UNIQUE producto+desde)
    const reuso = guardarPromocion(promo(refresco.id, { nombre: 'Media caja', desde: 6, hasta: null, precioCentavos: 1600 }));
    assert.equal(reuso.id, otra.id);
    assert.equal(db.prepare('SELECT COUNT(*) FROM promociones_cantidad WHERE producto_id = ?').pluck().get(refresco.id), 2);

    // Mover el «desde» de una activa al lugar de una inactiva: la activa se retira y la inactiva toma los datos
    eliminarPromocion(reuso.id);
    const movida = guardarPromocion({ ...promo(refresco.id, { nombre: 'Movida', desde: 6, hasta: null, precioCentavos: 1650 }), id: p.id });
    assert.equal(movida.id, reuso.id);
    assert.deepEqual(listarPromociones().map((x) => [x.nombre, x.desde, x.precioCentavos]), [['Movida', 6, 1650]]);
  } finally {
    cerrarYBorrar(carpeta);
  }
});

test('cambiar de producto retira la promocion del anterior; producto eliminado o inexistente se rechaza', () => {
  const { carpeta, refresco, queso } = preparar();
  try {
    const p = guardarPromocion(promo(refresco.id));
    const q = guardarPromocion({ ...promo(queso.id, { desde: 0.5, hasta: 1.999, precioCentavos: 12500 }), id: p.id });
    assert.notEqual(q.id, p.id);
    assert.equal(q.porPeso, true);
    assert.deepEqual(listarPromociones().map((x) => x.productoId), [queso.id]);
    assert.throws(() => guardarPromocion(promo(999_999)), /no existe/);
    assert.throws(() => guardarPromocion(promo(-1)), /no existe/);
  } finally {
    cerrarYBorrar(carpeta);
  }
});

test('F1 en piezas: la promocion manda dentro de su rango y sobre el mayoreo automatico', () => {
  const { carpeta, ctx, refresco } = preparar();
  try {
    const p = guardarPromocion(promo(refresco.id, { desde: 3, hasta: 5, precioCentavos: 1700 }));
    const r = agregado(agregarProducto(null, refresco.id, 2, ctx));
    const id = r.ticket.id;
    const l = () => linea(id);
    assert.deepEqual([l().tipoPrecio, l().precioUnitarioCentavos], ['normal', 2000]);
    establecerCantidad(l().id, 3, ctx);
    assert.deepEqual([l().tipoPrecio, l().precioUnitarioCentavos, l().importeCentavos], ['promocion', 1700, 5100]);
    assert.equal(getDb().prepare('SELECT promocion_id FROM ticket_detalles WHERE id = ?').pluck().get(l().id), p.id);
    establecerCantidad(l().id, 5, ctx);
    assert.equal(l().tipoPrecio, 'promocion');
    // 6 o mas: fuera del rango de la promocion, entra el mayoreo automatico (cantidad_mayoreo = 6)
    establecerCantidad(l().id, 6, ctx);
    assert.deepEqual([l().tipoPrecio, l().precioUnitarioCentavos], ['mayoreo', 1800]);
    // Una promocion «en adelante» desde 6 gana al mayoreo automatico en su rango
    guardarPromocion(promo(refresco.id, { nombre: 'Caja', desde: 6, hasta: null, precioCentavos: 1500 }));
    establecerCantidad(l().id, 7, ctx);
    assert.deepEqual([l().tipoPrecio, l().precioUnitarioCentavos], ['promocion', 1500]);
    // F11 (mayoreo manual) sustituye a la promocion en esa linea y le quita la referencia
    alternarMayoreo(l().id, ctx);
    assert.deepEqual([l().tipoPrecio, l().precioUnitarioCentavos], ['mayoreo', 1800]);
    assert.equal(getDb().prepare('SELECT promocion_id FROM ticket_detalles WHERE id = ?').pluck().get(l().id), null);
    // Eliminada, deja de aplicar al recalcular
    eliminarPromocion(p.id);
    const r2 = agregado(agregarProducto(null, refresco.id, 4, ctx));
    assert.equal(linea(r2.ticket.id).tipoPrecio, 'normal');
  } finally {
    cerrarYBorrar(carpeta);
  }
});

test('F1 por peso: rangos con decimales; el precio de promocion es por kilo', () => {
  const { carpeta, ctx, queso } = preparar();
  try {
    guardarPromocion(promo(queso.id, { nombre: 'Medio kilo', desde: 0.5, hasta: 0.999, precioCentavos: 13000 }));
    guardarPromocion(promo(queso.id, { nombre: 'Kilo', desde: 1, hasta: null, precioCentavos: 12000 }));
    assert.throws(() => guardarPromocion(promo(queso.id, { desde: 0.9, hasta: 0.95 })), /traslapa/);
    const r = agregado(agregarProducto(null, queso.id, 0.25, ctx));
    const id = r.ticket.id;
    const l = () => linea(id);
    assert.deepEqual([l().tipoPrecio, l().precioUnitarioCentavos], ['normal', 14000]);
    establecerCantidad(l().id, 0.5, ctx);
    assert.deepEqual([l().tipoPrecio, l().precioUnitarioCentavos, l().importeCentavos], ['promocion', 13000, 6500]);
    establecerCantidad(l().id, 0.999, ctx);
    assert.equal(l().precioUnitarioCentavos, 13000);
    establecerCantidad(l().id, 1.25, ctx);
    assert.deepEqual([l().precioUnitarioCentavos, l().importeCentavos], [12000, 15000]);
  } finally {
    cerrarYBorrar(carpeta);
  }
});

test('bajada: dos promociones que intercambiaron su «desde» se aplican sin choque UNIQUE', () => {
  const { carpeta, refresco } = preparar();
  try {
    const db = getDb();
    const a = guardarPromocion(promo(refresco.id, { nombre: 'A', desde: 3, hasta: 5 }));
    const b = guardarPromocion(promo(refresco.id, { nombre: 'B', desde: 6, hasta: null, precioCentavos: 1500 }));
    db.prepare('DELETE FROM sync_pendiente').run();
    // Ficha remota: A pasa a 6+, B a 3–5 (mismas ids, «desde» intercambiados)
    const ficha = db.prepare('SELECT * FROM productos WHERE id = ?').get(refresco.id) as Record<string, unknown>;
    const fila = (id: number, nombre: string, desde: number, hasta: number | null, precio: number) => ({
      id,
      nombre,
      producto_id: refresco.id,
      cantidad_desde: desde,
      cantidad_hasta: hasta,
      precio_unitario_centavos: precio,
      activa: 1,
    });
    const cursor = cursorLocal(db);
    const r = aplicarPagina(
      db,
      {
        ultimo_seq: cursor + 1,
        cambios: [
          {
            servidor_seq: cursor + 1,
            tabla: 'productos',
            id: refresco.id,
            origen_terminal: 1,
            modificado_servidor: false,
            fila: ficha,
            hijos: { promociones: [fila(a.id, 'A', 6, null, 1500), fila(b.id, 'B', 3, 5, 1700)] },
          },
        ],
      },
      { terminalId: 0 },
    );
    assert.equal(r.conflictos, 0);
    const filas = db.prepare('SELECT id, cantidad_desde FROM promociones_cantidad WHERE producto_id = ? ORDER BY id').all(refresco.id);
    assert.deepEqual(filas, [
      { id: a.id, cantidad_desde: 6 },
      { id: b.id, cantidad_desde: 3 },
    ]);
    assert.equal(db.prepare('SELECT COUNT(*) FROM sync_pendiente').pluck().get(), 0, 'lo bajado no vuelve a subir');
  } finally {
    cerrarYBorrar(carpeta);
  }
});
