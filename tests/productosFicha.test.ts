// Ficha de producto (F3) e inventario (F4): precio desde un % de ganancia, bajo stock y varios proveedores por variante.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getDb } from '../electron/db/connection';
import { contarBajoStock, guardarProducto, listarInventario, obtenerProducto } from '../electron/db/repositories/productos';
import { guardarCatalogo } from '../electron/db/repositories/catalogos';
import { leerEventos } from '../electron/main/sync/agregados';
import { aplicarPagina, cursorLocal } from '../electron/main/sync/aplicarPull';
import type { ProductoDetalle, ProductoGuardarInput, ProveedorAsignado } from '../src/types/pos';
import { porcentajeATexto, textoAPorcentaje } from '../src/utils/format';
import { calcularGanancia } from '../src/utils/ganancia';
import {
  errorPorcentaje,
  porcentajeDesdePrecio,
  precioDesdePorcentaje,
  precioNeto,
  tasaIncluidaBp,
} from '../src/utils/precioPorcentaje';
import { FILTROS_BAJO_STOCK, FILTROS_INICIALES, hayFiltrosActivos, sinFiltros } from '../src/utils/filtrosProductos';
import { claseExistencia } from '../src/utils/existencia';
import { filtrarProveedores, hacerPrincipal, quitarProveedor, type ProveedorEnFicha } from '../src/utils/proveedoresFicha';
import { baseNueva, cerrarYBorrar, comoTerminal, TERMINAL_A } from './ayudas';

// ---------------------------------------------------------------- precio <-> %

test('% sobre costo (convencion de Eleventa): costo × (1 + %), y de regreso', () => {
  assert.equal(precioDesdePorcentaje(1000, 30, 'costo'), 1300);
  assert.equal(porcentajeDesdePrecio(1000, 1300, 'costo'), 30);
  assert.equal(precioDesdePorcentaje(1000, 0, 'costo'), 1000);
  // Vender abajo del costo da un % negativo (se muestra, no se bloquea)
  assert.equal(porcentajeDesdePrecio(1000, 800, 'costo'), -20);
});

test('% margen: costo ÷ (1 − %), con el margen menor a 100', () => {
  assert.equal(precioDesdePorcentaje(1000, 20, 'margen'), 1250);
  assert.equal(porcentajeDesdePrecio(1000, 1250, 'margen'), 20);
  assert.equal(porcentajeDesdePrecio(1000, 1250, 'costo'), 25);
  assert.equal(precioDesdePorcentaje(1000, 100, 'margen'), null);
  assert.equal(precioDesdePorcentaje(1000, 150, 'margen'), null);
  assert.match(errorPorcentaje(100, 'margen') ?? '', /menor a 100/);
  assert.equal(errorPorcentaje(99.99, 'margen'), null);
  assert.equal(precioDesdePorcentaje(1000, 99.99, 'margen'), 10000000);
  // Sobre costo si admite mas de 100 %
  assert.equal(precioDesdePorcentaje(1000, 150, 'costo'), 2500);
  assert.equal(errorPorcentaje(-1, 'costo') !== null, true);
});

test('IVA incluido en el precio: el % se calcula sobre el precio neto', () => {
  const tasa = tasaIncluidaBp([2], [
    { id: 1, tasaBp: 0, incluidoEnPrecio: true },
    { id: 2, tasaBp: 1600, incluidoEnPrecio: true },
    { id: 3, tasaBp: 800, incluidoEnPrecio: false },
  ]);
  assert.equal(tasa, 1600);
  // Un impuesto que se cobra encima no esta dentro del precio
  assert.equal(tasaIncluidaBp([3], [{ id: 3, tasaBp: 800, incluidoEnPrecio: false }]), 0);
  // costo $10.00 + 30 % = $13.00 neto → $15.08 con IVA
  assert.equal(precioDesdePorcentaje(1000, 30, 'costo', 1600), 1508);
  assert.equal(precioNeto(1508, 1600), 1300);
  assert.equal(porcentajeATexto(porcentajeDesdePrecio(1000, 1508, 'costo', 1600)!), '30');
  assert.equal(porcentajeATexto(porcentajeDesdePrecio(1000, 1508, 'margen', 1600)!), '23.08');
  const g = calcularGanancia(1000, 1508, 1600)!;
  assert.equal(g.texto, '+$3.00');
  assert.equal(g.porcentaje, '30.0%');
  assert.equal(g.margen, '23.1%');
  // Sin impuestos la ganancia de siempre
  assert.equal(calcularGanancia(1000, 1300)!.porcentaje, '30.0%');
});

test('sin costo (0 o vacio) no hay %: ni se calcula el precio ni se muestra', () => {
  assert.equal(precioDesdePorcentaje(0, 30, 'costo'), null);
  assert.equal(precioDesdePorcentaje(null, 30, 'costo'), null);
  assert.equal(porcentajeDesdePrecio(0, 1300, 'costo'), null);
  assert.equal(porcentajeDesdePrecio(1000, null, 'costo'), null);
  assert.equal(porcentajeDesdePrecio(1000, 0, 'margen'), null);
  assert.equal(precioDesdePorcentaje(1000, null, 'costo'), null);
});

test('redondeo al centavo y texto del %: escribir el % que ya da el precio no cambia el precio', () => {
  // $3.33 + 33.33 % = 443.9889 centavos → $4.44
  assert.equal(precioDesdePorcentaje(333, 33.33, 'costo'), 444);
  assert.equal(porcentajeATexto(porcentajeDesdePrecio(333, 444, 'costo')!), '33.33');
  // El % mostrado, vuelto a escribir, da el mismo precio: el formulario no queda «sin guardar»
  for (const [costo, venta] of [
    [1350, 1800],
    [150, 250],
    [11000, 16000],
    [333, 444],
    [2700, 3199],
  ]) {
    const mostrado = porcentajeATexto(porcentajeDesdePrecio(costo, venta, 'costo')!);
    assert.equal(precioDesdePorcentaje(costo, textoAPorcentaje(mostrado), 'costo'), venta, `${costo} → ${venta}`);
  }
  assert.equal(porcentajeATexto(-0.001), '0');
  assert.equal(porcentajeATexto(30), '30');
  assert.equal(textoAPorcentaje('33,5'), 33.5);
  assert.equal(textoAPorcentaje('40%'), 40);
  assert.equal(textoAPorcentaje('12.345'), null);
  assert.equal(textoAPorcentaje('-5'), null);
  assert.equal(textoAPorcentaje(''), null);
});

test('Cancelar cambios: el % vuelve a leerse de costo y venta guardados', () => {
  const guardado = { costo: 1350, venta: 1800 };
  const original = porcentajeATexto(porcentajeDesdePrecio(guardado.costo, guardado.venta, 'costo')!);
  const editado = precioDesdePorcentaje(guardado.costo, 50, 'costo');
  assert.equal(editado, 2025);
  // Al cancelar la ficha vuelve a lo guardado; el % no es un dato propio, se deriva otra vez
  assert.equal(porcentajeATexto(porcentajeDesdePrecio(guardado.costo, guardado.venta, 'costo')!), original);
  assert.equal(original, '33.33');
});

// ---------------------------------------------------------------- bajo stock

function conBase(fn: () => void): void {
  const { carpeta } = baseNueva(true);
  comoTerminal(TERMINAL_A);
  try {
    fn();
  } finally {
    cerrarYBorrar(carpeta);
  }
}

test('bajo stock: activos que controlan inventario, minimo > 0 y existencia en el minimo o abajo; la mas baja primero', () =>
  conBase(() => {
    const db = getDb();
    db.exec('UPDATE productos SET inventario_minimo = 0, inventario_actual = 10');
    assert.equal(contarBajoStock(), 0);
    const fijar = (id: number, minimo: number, existencia: number) =>
      db.prepare('UPDATE productos SET inventario_minimo = ?, inventario_actual = ? WHERE id = ?').run(minimo, existencia, id);
    fijar(1, 5, 3); // si
    fijar(3, 20, 20); // si: igual al minimo
    fijar(4, 3, 4); // no: arriba del minimo
    fijar(5, 0, -4); // no: minimo 0 = sin alerta, aunque este en negativo
    fijar(6, 12, -2); // si, y primero
    fijar(7, 10, 0);
    db.prepare('UPDATE productos SET activo = 0 WHERE id = 7').run(); // no: deshabilitado
    fijar(9, 5, 1);
    db.prepare('UPDATE productos_familia SET controla_inventario = 0 WHERE id = 9').run(); // no: sin control de inventario
    fijar(2, 5, 0);
    db.prepare('UPDATE productos SET eliminado = 1 WHERE id = 2').run(); // no: eliminado
    fijar(10, 5, 0); // no: paquete (aunque se marcara que controla)
    db.prepare('UPDATE productos_familia SET controla_inventario = 1 WHERE id = 10').run();

    assert.equal(contarBajoStock(), 3);
    const r = listarInventario(FILTROS_BAJO_STOCK);
    assert.deepEqual(r.productos.map((p) => p.id), [6, 1, 3]);
    assert.equal(r.coinciden, 3);
    // Con otro filtro encima tambien se respeta
    assert.deepEqual(listarInventario({ ...FILTROS_BAJO_STOCK, texto: 'bolillo' }).productos.map((p) => p.id), [3]);
    // Sin el filtro la lista es la completa
    assert.ok(listarInventario(FILTROS_INICIALES).productos.length > 3);
  }));

test('filtro de bajo stock: cuenta como filtro activo y «Limpiar» lo quita', () => {
  assert.equal(hayFiltrosActivos(FILTROS_INICIALES), false);
  assert.equal(hayFiltrosActivos(FILTROS_BAJO_STOCK), true);
  assert.equal(FILTROS_BAJO_STOCK.orden, 'existencia');
  assert.equal(FILTROS_BAJO_STOCK.descendente, false);
  assert.equal(sinFiltros(FILTROS_BAJO_STOCK).bajoStock, false);
});

test('resaltado en listas: ambar con el mismo criterio del contador; la existencia negativa siempre en rojo', () => {
  assert.equal(claseExistencia(3, 5), ' aviso-texto');
  assert.equal(claseExistencia(5, 5), ' aviso-texto');
  assert.equal(claseExistencia(6, 5), '');
  assert.equal(claseExistencia(0, 0), ''); // minimo 0 = sin alerta
  assert.equal(claseExistencia(-2, 0), ' error-texto');
  assert.equal(claseExistencia(-2, 5), ' error-texto');
});

// ---------------------------------------------------------------- proveedores

function entrada(d: ProductoDetalle, cambios: Partial<ProductoGuardarInput> = {}): ProductoGuardarInput {
  return {
    id: d.id,
    familiaId: d.familiaId,
    nombre: d.nombre,
    marcaId: d.marcaId,
    departamentoId: d.departamentoId,
    tipoVenta: d.tipoVenta,
    unidadMedidaId: d.unidadMedidaId,
    controlaInventario: d.controlaInventario,
    presentacionCantidad: d.presentacionCantidad,
    presentacionUnidad: d.presentacionUnidad,
    presentacion: d.presentacionCantidad === null ? d.presentacion : null,
    sabor: d.sabor,
    precioCostoCentavos: d.precioCostoCentavos,
    precioVentaCentavos: d.precioVentaCentavos,
    precioMayoreoCentavos: d.precioMayoreoCentavos,
    cantidadMayoreo: d.cantidadMayoreo,
    inventarioMinimo: d.inventarioMinimo,
    esAccesoRapido: d.esAccesoRapido,
    activo: d.activo,
    impuestoIds: d.impuestoIds,
    codigos: d.codigos.map((c) => ({ ...c })),
    ...cambios,
  };
}

const REFRESCO = 5;
const asignar = (proveedores: ProveedorAsignado[] | undefined, id = REFRESCO) =>
  guardarProducto(entrada(obtenerProducto(id), { proveedores }), 1);
const vinculos = (id = REFRESCO) =>
  obtenerProducto(id).proveedores.map((p) => `${p.nombre}${p.esPrincipal ? '*' : ''}:${p.ultimoCostoCentavos}`);

test('proveedores: se asignan varios, uno principal, con el costo de la ficha como ultimo costo', () =>
  conBase(() => {
    const coca = guardarCatalogo('proveedor', { nombre: 'Coca-Cola FEMSA', telefono: '55 1234 5678' }).id;
    const bodega = guardarCatalogo('proveedor', { nombre: 'Bodega Central' }).id;
    asignar([
      { proveedorId: coca, esPrincipal: false },
      { proveedorId: bodega, esPrincipal: true },
    ]);
    assert.deepEqual(vinculos(), ['Bodega Central*:1350', 'Coca-Cola FEMSA:1350']);
    assert.equal(obtenerProducto(REFRESCO).proveedores.find((p) => p.proveedorId === coca)?.telefono, '55 1234 5678');
    // Sin principal pedido, el primero lo es
    asignar([{ proveedorId: coca, esPrincipal: false }], 4);
    assert.deepEqual(vinculos(4), ['Coca-Cola FEMSA*:4300']);
    // La ficha sube con sus proveedores
    const l = leerEventos(getDb(), 'productos', REFRESCO, 'ficha');
    assert.equal(l.tipo, 'eventos');
    const ficha = l.tipo === 'eventos' ? l.eventos.find((e) => e.alcance === 'ficha') : undefined;
    assert.equal((ficha?.hijos?.proveedores as unknown[]).length, 2);
  }));

test('proveedores: solo se escribe la diferencia; quitar, cambiar principal y conservar ultimo costo', () =>
  conBase(() => {
    const db = getDb();
    const a = guardarCatalogo('proveedor', { nombre: 'Proveedor A' }).id;
    const b = guardarCatalogo('proveedor', { nombre: 'Proveedor B' }).id;
    const c = guardarCatalogo('proveedor', { nombre: 'Proveedor C' }).id;
    asignar([
      { proveedorId: a, esPrincipal: false },
      { proveedorId: b, esPrincipal: true },
    ]);
    db.prepare('UPDATE producto_proveedores SET ultimo_costo_centavos = 999, codigo_sku_proveedor = ? WHERE proveedor_id = ?').run('SKU-A', a);

    // Guardar la misma lista no encola la ficha
    db.exec('DELETE FROM sync_pendiente');
    asignar([
      { proveedorId: b, esPrincipal: true },
      { proveedorId: a, esPrincipal: false },
    ]);
    assert.equal(db.prepare("SELECT COUNT(*) FROM sync_pendiente WHERE tabla = 'productos'").pluck().get(), 0);

    // Sin el campo no se tocan
    asignar(undefined);
    assert.deepEqual(vinculos(), ['Proveedor B*:1350', 'Proveedor A:999']);

    asignar([
      { proveedorId: a, esPrincipal: true },
      { proveedorId: c, esPrincipal: false },
    ]);
    assert.deepEqual(vinculos(), ['Proveedor A*:999', 'Proveedor C:1350']);
    assert.equal(db.prepare('SELECT codigo_sku_proveedor FROM producto_proveedores WHERE proveedor_id = ?').pluck().get(a), 'SKU-A');
    assert.equal(db.prepare("SELECT alcance FROM sync_pendiente WHERE tabla = 'productos' AND fila_id = ?").pluck().get(REFRESCO), 'ficha');

    // Un proveedor que no existe: error y nada cambia
    assert.throws(() => asignar([{ proveedorId: 987654, esPrincipal: true }]), /ya no existe/);
    assert.deepEqual(vinculos(), ['Proveedor A*:999', 'Proveedor C:1350']);

    asignar([]);
    assert.deepEqual(vinculos(), []);
  }));

test('proveedores: un vinculado que se desactivo sigue en la ficha y se puede conservar o quitar', () =>
  conBase(() => {
    const a = guardarCatalogo('proveedor', { nombre: 'Proveedor viejo' }).id;
    asignar([{ proveedorId: a, esPrincipal: true }]);
    getDb().prepare('UPDATE proveedores SET activo = 0 WHERE id = ?').run(a);
    asignar([{ proveedorId: a, esPrincipal: true }]);
    assert.deepEqual(vinculos(), ['Proveedor viejo*:1350']);
    asignar([]);
    assert.deepEqual(vinculos(), []);
  }));

test('bajada: otra caja quita al proveedor principal y nombra a otro, o solo cambia el principal, sin conflicto', () =>
  conBase(() => {
    const db = getDb();
    const a = guardarCatalogo('proveedor', { nombre: 'Proveedor A' }).id;
    const b = guardarCatalogo('proveedor', { nombre: 'Proveedor B' }).id;
    asignar([
      { proveedorId: a, esPrincipal: true },
      { proveedorId: b, esPrincipal: false },
    ]);
    db.exec('DELETE FROM sync_pendiente');
    const llega = (proveedores: { proveedor_id: number; es_principal: number }[]) => {
      const fila = db.prepare('SELECT * FROM productos WHERE id = ?').get(REFRESCO) as Record<string, unknown>;
      const seq = cursorLocal(db) + 1;
      return aplicarPagina(
        db,
        {
          ultimo_seq: seq,
          cambios: [
            {
              servidor_seq: seq, tabla: 'productos', id: REFRESCO, origen_terminal: 1, modificado_servidor: false, fila,
              hijos: { proveedores: proveedores.map((p) => ({ producto_id: REFRESCO, codigo_sku_proveedor: null, ultimo_costo_centavos: 1350, ...p })) },
            },
          ],
        },
        { terminalId: 0 },
      ).conflictos;
    };
    // Solo cambia el principal (los dos siguen)
    assert.equal(llega([{ proveedor_id: a, es_principal: 0 }, { proveedor_id: b, es_principal: 1 }]), 0);
    assert.deepEqual(vinculos(), ['Proveedor B*:1350', 'Proveedor A:1350']);
    // Se quita el principal y el otro pasa a serlo
    assert.equal(llega([{ proveedor_id: a, es_principal: 1 }]), 0);
    assert.deepEqual(vinculos(), ['Proveedor A*:1350']);
    assert.equal(db.prepare('SELECT COUNT(*) FROM sync_conflictos').pluck().get(), 0);
  }));

test('modal de proveedores: busqueda por nombre (sin acentos) o telefono; quitar y principal', () => {
  const lista: ProveedorEnFicha[] = [
    { proveedorId: 1, nombre: 'Lácteos del Norte', telefono: '(81) 8333-1020', esPrincipal: true },
    { proveedorId: 2, nombre: 'Bimbo', telefono: null, esPrincipal: false },
    { proveedorId: 3, nombre: 'Abarrotes Norte', telefono: '55-4000-1000', esPrincipal: false },
  ];
  assert.deepEqual(filtrarProveedores(lista, 'lacteos').map((p) => p.proveedorId), [1]);
  assert.deepEqual(filtrarProveedores(lista, 'norte').map((p) => p.proveedorId), [1, 3]);
  assert.deepEqual(filtrarProveedores(lista, '8333').map((p) => p.proveedorId), [1]);
  assert.deepEqual(filtrarProveedores(lista, '1020').map((p) => p.proveedorId), [1]);
  assert.deepEqual(filtrarProveedores(lista, '  ').length, 3);
  assert.deepEqual(filtrarProveedores(lista, '55').map((p) => p.proveedorId), []); // 2 digitos no buscan por telefono

  const sinPrincipal = quitarProveedor(lista, 1);
  assert.deepEqual(sinPrincipal.map((p) => [p.proveedorId, p.esPrincipal]), [
    [2, true],
    [3, false],
  ]);
  assert.deepEqual(hacerPrincipal(lista, 3).map((p) => [p.proveedorId, p.esPrincipal]), [
    [3, true],
    [1, false],
    [2, false],
  ]);
});
