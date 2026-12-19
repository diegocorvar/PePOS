// Mover un codigo de barras de un producto a otro: la nube y las demas cajas deben aplicar siempre la BAJA antes que
// el ALTA (los codigos vigentes son unicos en SQLite y en Postgres).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getDb } from '../electron/db/connection';
import { ajustarInventario, corregirCodigoSinCeros, duenosDeCodigos, guardarProducto, obtenerProducto } from '../electron/db/repositories/productos';
import { aplicarResultados, armarLote, contarPendientes, type ResultadoEvento } from '../electron/main/sync/armarLote';
import { leerEventos } from '../electron/main/sync/agregados';
import { aplicarPagina, cursorLocal, type CambioPull } from '../electron/main/sync/aplicarPull';
import type { ProductoDetalle, ProductoGuardarInput } from '../src/types/pos';
import { baseNueva, cerrarYBorrar, comoTerminal, TERMINAL_A } from './ayudas';
import { Pg } from './ayudasPg';

const X = '7501999000017';
/** El que toma el codigo tiene un id MENOR que el que lo suelta: el orden por id subiria primero el alta */
const TOMA = 5;
const SUELTA = 8;

/** La ficha tal como la mandaria la pantalla sin cambios */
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

const codigo = (codigoBarras: string, esPrincipal = false) => ({ codigoBarras, descripcionPresentacion: 'Pieza', factorConversion: 1, precioVentaCentavos: null, esPrincipal });
const conCodigo = (id: number, c: string): void => {
  const d = obtenerProducto(id);
  guardarProducto(entrada(d, { codigos: [...d.codigos, codigo(c, d.codigos.length === 0)] }), 1);
};
const sinCodigo = (id: number, c: string): void => {
  const d = obtenerProducto(id);
  guardarProducto(entrada(d, { codigos: d.codigos.filter((x) => x.codigoBarras !== c) }), 1);
};

/** Envia la cola como la enviaria la terminal 0, lote por lote */
async function subirTodo(pg: Pg): Promise<ResultadoEvento[]> {
  const todos: ResultadoEvento[] = [];
  for (let i = 0; i < 10; i++) {
    const lote = armarLote(getDb());
    if (lote.items.length === 0) return todos;
    const r = await pg.rpc('t0', 'sync_push', { p_lote: { eventos: lote.eventos } });
    assert.equal(r.error, null);
    const resultados = (r.datos as { resultados: ResultadoEvento[] }).resultados;
    todos.push(...resultados);
    aplicarResultados(getDb(), lote, resultados);
  }
  throw new Error('la cola no se vacia');
}

/** Base demo en la terminal A con sus productos ya publicados en la nube y la cola vacia */
async function conNube(ids: number[]): Promise<{ pg: Pg; carpeta: string }> {
  const { carpeta } = baseNueva(true);
  comoTerminal(TERMINAL_A);
  const pg = await Pg.crear();
  for (const id of ids) {
    const l = leerEventos(getDb(), 'productos', id, 'ficha');
    if (l.tipo === 'eventos') await pg.rpc('servicio', 'sync_push', { p_lote: { terminal_origen: 0, eventos: l.eventos } });
  }
  getDb().exec('DELETE FROM sync_pendiente');
  return { pg, carpeta };
}

const duenoEnNube = (pg: Pg, c: string) => pg.filas<{ producto_id: number }>('select producto_id from producto_codigos where codigo_barras = $1 and not eliminado', [c]);

test('subida: la baja de un codigo llega a la nube antes que su alta aunque el producto que lo toma tenga un id menor', async () => {
  const { pg, carpeta } = await conNube([TOMA, SUELTA]);
  try {
    conCodigo(SUELTA, X);
    await subirTodo(pg);
    assert.deepEqual((await duenoEnNube(pg, X)).map((f) => Number(f.producto_id)), [SUELTA]);

    sinCodigo(SUELTA, X);
    conCodigo(TOMA, X);
    const r = await subirTodo(pg);
    assert.ok(r.every((x) => x.resultado === 'ok'), JSON.stringify(r));
    assert.equal(contarPendientes(getDb()), 0);
    assert.deepEqual((await duenoEnNube(pg, X)).map((f) => Number(f.producto_id)), [TOMA]);
    assert.equal(await pg.uno<number>("select count(*)::int from sync_conflictos where tipo = 'codigo_barras_duplicado'"), 0);
  } finally {
    await pg.cerrar();
    cerrarYBorrar(carpeta);
  }
});

/** Cambio de pull con la ficha y los codigos indicados, como lo entregaria la nube */
function cambioProducto(id: number, seq: number, codigos: Record<string, unknown>[]): CambioPull {
  const fila = getDb().prepare('SELECT * FROM productos WHERE id = ?').get(id) as Record<string, unknown>;
  return { servidor_seq: seq, tabla: 'productos', id, origen_terminal: 1, modificado_servidor: false, fila, hijos: { codigos: codigos.map((c) => ({ producto_id: id, ...c })) } };
}

test('bajada: el alta de un codigo puede llegar antes que su baja sin chocar con UNIQUE ni perder el producto', () => {
  const { carpeta } = baseNueva(true);
  comoTerminal(TERMINAL_A);
  try {
    conCodigo(SUELTA, X);
    getDb().exec('DELETE FROM sync_pendiente');
    const actual = getDb().prepare('SELECT * FROM producto_codigos WHERE codigo_barras = ?').get(X) as Record<string, unknown>;
    const nuevo = { ...actual, id: 900_001, producto_id: TOMA, es_principal: 0 };
    const propios = getDb().prepare('SELECT * FROM producto_codigos WHERE producto_id = ?').all(TOMA) as Record<string, unknown>[];
    const cursor = cursorLocal(getDb());

    // El que toma llega con un seq menor (p. ej. el que solto se volvio a editar despues)
    const resumen = aplicarPagina(
      getDb(),
      { ultimo_seq: cursor + 2, cambios: [cambioProducto(TOMA, cursor + 1, [...propios, nuevo]), cambioProducto(SUELTA, cursor + 2, [{ ...actual, eliminado: 1, es_principal: 0 }])] },
      { terminalId: 0 },
    );
    assert.equal(resumen.conflictos, 0);
    assert.equal(resumen.aplicados, 2);
    assert.equal(getDb().prepare('SELECT producto_id FROM producto_codigos WHERE codigo_barras = ? AND eliminado = 0').pluck().get(X), TOMA);
  } finally {
    cerrarYBorrar(carpeta);
  }
});

// ---------------------------------------------------------------------
// Tomar el codigo de un producto deshabilitado
// ---------------------------------------------------------------------
const deshabilitar = (id: number): void => {
  guardarProducto(entrada(obtenerProducto(id), { activo: false }), 1);
};
const duenoLocal = (c: string) => getDb().prepare('SELECT producto_id FROM producto_codigos WHERE codigo_barras = ? AND eliminado = 0').pluck().all(c) as number[];
const tomar = (id: number, c: string, de: number[]): void => {
  const d = obtenerProducto(id);
  guardarProducto(entrada(d, { codigos: [...d.codigos, codigo(c, d.codigos.length === 0)], desvincularDe: de }), 1);
};

function conBase(fn: () => void): void {
  const { carpeta } = baseNueva(true);
  comoTerminal(TERMINAL_A);
  try {
    fn();
  } finally {
    cerrarYBorrar(carpeta);
  }
}

test('dueno deshabilitado: sin confirmacion no se toca; confirmado, lo pierde conservando historial y datos', () =>
  conBase(() => {
    conCodigo(SUELTA, X);
    ajustarInventario(SUELTA, 4, 'conteo', 1);
    deshabilitar(SUELTA);
    const antes = obtenerProducto(SUELTA);
    const kardex = () => getDb().prepare('SELECT COUNT(*) FROM historial_inventario WHERE producto_id = ?').pluck().get(SUELTA);
    const movimientos = kardex();

    assert.deepEqual(duenosDeCodigos([X], TOMA), [
      { codigo: X, productoId: SUELTA, familiaId: antes.familiaId, nombreCompleto: antes.nombreCompleto, activo: false },
    ]);
    assert.deepEqual(duenosDeCodigos([X], SUELTA), [], 'el propio producto no cuenta');
    assert.throws(() => conCodigo(TOMA, X), /deshabilitado/);
    assert.deepEqual(duenoLocal(X), [SUELTA]);

    getDb().exec('DELETE FROM sync_pendiente');
    tomar(TOMA, X, [SUELTA]);
    assert.deepEqual(duenoLocal(X), [TOMA]);
    const despues = obtenerProducto(SUELTA);
    assert.equal(despues.activo, false);
    assert.equal(despues.precioVentaCentavos, antes.precioVentaCentavos);
    assert.equal(kardex(), movimientos);
    // La fila vieja queda como lapida: los tickets vendidos con ella siguen apuntando a su codigo
    assert.equal(getDb().prepare('SELECT eliminado FROM producto_codigos WHERE producto_id = ? AND codigo_barras = ?').pluck().get(SUELTA, X), 1);
    // Si le quedan codigos, uno de ellos pasa a ser el principal
    if (despues.codigos.length > 0) assert.equal(despues.codigos.filter((c) => c.esPrincipal).length, 1);

    // La cola sube primero a quien solto el codigo
    const orden: number[] = [];
    for (let lote = armarLote(getDb()); lote.items.length > 0 && orden.length < 10; lote = armarLote(getDb())) {
      orden.push(...lote.items.filter((i) => i.tabla === 'productos').map((i) => i.filaId));
      aplicarResultados(getDb(), lote, lote.eventos.map((_, indice) => ({ indice, resultado: 'ok' })) as ResultadoEvento[]);
    }
    assert.ok(orden.indexOf(SUELTA) >= 0 && orden.indexOf(SUELTA) < orden.indexOf(TOMA), `orden de subida: ${orden.join(', ')}`);
  }));

test('dueno con un solo codigo: se queda sin codigos y sigue siendo valido', () =>
  conBase(() => {
    guardarProducto(entrada(obtenerProducto(SUELTA), { codigos: [codigo(X, true)], activo: false }), 1);
    tomar(TOMA, X, [SUELTA]);
    assert.deepEqual(obtenerProducto(SUELTA).codigos, []);
    assert.doesNotThrow(() => deshabilitar(SUELTA));
  }));

test('dueno activo: no se puede desvincular ni con confirmacion, y nada cambia', () =>
  conBase(() => {
    conCodigo(SUELTA, X);
    assert.equal(duenosDeCodigos([X], TOMA)[0].activo, true);
    assert.throws(() => tomar(TOMA, X, [SUELTA]), /activo/);
    assert.deepEqual(duenoLocal(X), [SUELTA]);
  }));

test('la baja y el alta son una sola transaccion: si el guardado falla, el codigo se queda donde estaba', () =>
  conBase(() => {
    conCodigo(SUELTA, X);
    deshabilitar(SUELTA);
    const d = obtenerProducto(TOMA);
    // Variante nueva con la misma presentacion y sabor: falla DESPUES de haber retirado el codigo
    assert.throws(
      () => guardarProducto(entrada(d, { id: undefined, codigos: [codigo(X, true)], desvincularDe: [SUELTA] }), 1),
      /ya tiene la variante/,
    );
    assert.deepEqual(duenoLocal(X), [SUELTA]);
  }));

test('el codigo del articulo comun no se expone ni se puede tomar', () =>
  conBase(() => {
    assert.deepEqual(duenosDeCodigos(['__ARTICULO_COMUN__'], TOMA), []);
    assert.throws(() => tomar(TOMA, '__ARTICULO_COMUN__', [-1]), /reservado/);
  }));

test('cambiar el numero de un codigo es baja + alta: la venta historica conserva el numero anterior', () =>
  conBase(() => {
    conCodigo(SUELTA, X);
    const d = obtenerProducto(SUELTA);
    const viejo = d.codigos.find((c) => c.codigoBarras === X)!;
    guardarProducto(entrada(d, { codigos: d.codigos.map((c) => (c.id === viejo.id ? { ...c, codigoBarras: '7501999000024' } : c)) }), 1);
    assert.equal(getDb().prepare('SELECT codigo_barras FROM producto_codigos WHERE id = ? AND eliminado = 1').pluck().get(viejo.id), X);
    assert.deepEqual(duenoLocal('7501999000024'), [SUELTA]);
  }));

test('subida: tomar el codigo de un deshabilitado converge en la nube sin conflicto de duplicado', async () => {
  const { pg, carpeta } = await conNube([TOMA, SUELTA]);
  try {
    conCodigo(SUELTA, X);
    deshabilitar(SUELTA);
    await subirTodo(pg);
    tomar(TOMA, X, [SUELTA]);
    const r = await subirTodo(pg);
    assert.ok(r.every((x) => x.resultado === 'ok'), JSON.stringify(r));
    assert.deepEqual((await duenoEnNube(pg, X)).map((f) => Number(f.producto_id)), [TOMA]);
    assert.equal(await pg.uno<number>("select count(*)::int from sync_conflictos where tipo = 'codigo_barras_duplicado'"), 0);
  } finally {
    await pg.cerrar();
    cerrarYBorrar(carpeta);
  }
});

test('subida: dos productos que intercambian codigos (ciclo) convergen sin perder ninguno', async () => {
  const { pg, carpeta } = await conNube([TOMA, SUELTA]);
  const Y = '7501999000031';
  try {
    conCodigo(SUELTA, X);
    conCodigo(TOMA, Y);
    await subirTodo(pg);
    sinCodigo(SUELTA, X);
    sinCodigo(TOMA, Y);
    conCodigo(TOMA, X);
    conCodigo(SUELTA, Y);
    const r = await subirTodo(pg);
    assert.ok(r.every((x) => x.resultado === 'ok'), JSON.stringify(r));
    assert.equal(contarPendientes(getDb()), 0);
    assert.deepEqual((await duenoEnNube(pg, X)).map((f) => Number(f.producto_id)), [TOMA]);
    assert.deepEqual((await duenoEnNube(pg, Y)).map((f) => Number(f.producto_id)), [SUELTA]);
    assert.equal(await pg.uno<number>("select count(*)::int from sync_conflictos where tipo = 'codigo_barras_duplicado'"), 0);
  } finally {
    await pg.cerrar();
    cerrarYBorrar(carpeta);
  }
});

test('si la baja esta en pausa por un error, el alta que depende de ella no se envia', () =>
  conBase(() => {
    getDb().exec('DELETE FROM sync_pendiente');
    conCodigo(SUELTA, X);
    sinCodigo(SUELTA, X);
    conCodigo(TOMA, X);
    const lote = armarLote(getDb(), { pausadas: new Set([`productos:${SUELTA}`]) });
    assert.deepEqual(lote.items.filter((i) => i.tabla === 'productos').map((i) => i.filaId), []);
  }));

test('bajada: el principal puede pasar de un codigo a otro del mismo producto', () =>
  conBase(() => {
    const Y = '7501999000031';
    guardarProducto(entrada(obtenerProducto(SUELTA), { codigos: [codigo(X, true), codigo(Y)] }), 1);
    getDb().exec('DELETE FROM sync_pendiente');
    const filas = getDb().prepare('SELECT * FROM producto_codigos WHERE producto_id = ? AND eliminado = 0 ORDER BY id').all(SUELTA) as Record<string, unknown>[];
    // El codigo que gana el principal llega primero en la lista
    const nuevas = [{ ...filas[1], es_principal: 1 }, { ...filas[0], es_principal: 0 }];
    const cursor = cursorLocal(getDb());
    const resumen = aplicarPagina(getDb(), { ultimo_seq: cursor + 1, cambios: [cambioProducto(SUELTA, cursor + 1, nuevas)] }, { terminalId: 0 });
    assert.equal(resumen.conflictos, 0);
    assert.equal(getDb().prepare('SELECT codigo_barras FROM producto_codigos WHERE producto_id = ? AND es_principal = 1 AND eliminado = 0').pluck().get(SUELTA), Y);
  }));

// ---------------------------------------------------------------- ceros a la izquierda

const CORTO = '1234567';
const COMPLETO = '001234567';

test('ceros: corregir la forma truncada deja lapida y fila nueva con la misma presentacion, factor, precio y principal', () =>
  conBase(() => {
    const d = obtenerProducto(SUELTA);
    guardarProducto(
      entrada(d, {
        codigos: [{ codigoBarras: CORTO, descripcionPresentacion: 'Caja 12', factorConversion: 12, precioVentaCentavos: 150000, esPrincipal: true }],
      }),
      1,
    );
    const viejo = obtenerProducto(SUELTA).codigos[0];
    const r = corregirCodigoSinCeros({ productoId: SUELTA, codigoAnterior: CORTO, codigoNuevo: COMPLETO });
    assert.deepEqual(r, { correccion: 'reemplazar', codigo: COMPLETO });

    const lapida = getDb().prepare('SELECT codigo_barras, eliminado, es_principal FROM producto_codigos WHERE id = ?').get(viejo.id);
    assert.deepEqual(lapida, { codigo_barras: CORTO, eliminado: 1, es_principal: 0 });
    const ahora = obtenerProducto(SUELTA).codigos;
    assert.equal(ahora.length, 1);
    assert.notEqual(ahora[0].id, viejo.id);
    assert.deepEqual(
      { ...ahora[0], id: 0 },
      { ...viejo, id: 0, codigoBarras: COMPLETO },
    );
    // La forma corta queda libre para otro producto
    assert.deepEqual(duenoLocal(CORTO), []);
    conCodigo(TOMA, CORTO);
    assert.deepEqual(duenoLocal(CORTO), [TOMA]);
  }));

test('ceros: si lo registrado es la forma completa, se agrega la escaneada sin tocar la existente', () =>
  conBase(() => {
    guardarProducto(entrada(obtenerProducto(SUELTA), { codigos: [codigo(COMPLETO, true)] }), 1);
    const r = corregirCodigoSinCeros({ productoId: SUELTA, codigoAnterior: COMPLETO, codigoNuevo: CORTO });
    assert.equal(r.correccion, 'agregar');
    const ahora = obtenerProducto(SUELTA).codigos.map((c) => [c.codigoBarras, c.esPrincipal]);
    assert.deepEqual(ahora, [
      [COMPLETO, true],
      [CORTO, false],
    ]);
  }));

test('subida: corregir ceros y dar la forma corta a otro producto converge sin duplicado en la nube', async () => {
  const { pg, carpeta } = await conNube([TOMA, SUELTA]);
  try {
    conCodigo(SUELTA, CORTO);
    await subirTodo(pg);
    corregirCodigoSinCeros({ productoId: SUELTA, codigoAnterior: CORTO, codigoNuevo: COMPLETO });
    conCodigo(TOMA, CORTO);
    const r = await subirTodo(pg);
    assert.ok(r.every((x) => x.resultado === 'ok'), JSON.stringify(r));
    assert.equal(contarPendientes(getDb()), 0);
    assert.deepEqual((await duenoEnNube(pg, CORTO)).map((f) => Number(f.producto_id)), [TOMA]);
    assert.deepEqual((await duenoEnNube(pg, COMPLETO)).map((f) => Number(f.producto_id)), [SUELTA]);
    assert.equal(await pg.uno<number>("select count(*)::int from sync_conflictos where tipo = 'codigo_barras_duplicado'"), 0);
  } finally {
    await pg.cerrar();
    cerrarYBorrar(carpeta);
  }
});
