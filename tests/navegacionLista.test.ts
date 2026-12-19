// Bloque 5: ↑/↓ en la lista de F3. Orden visual, variantes plegadas saltadas, ↑ en la primera fila vuelve al buscador.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accionFlecha, claveFila, destinoFlecha, filasVisibles } from '../src/utils/navegacionLista';
import { PREGUNTA_DESCARTAR } from '../src/utils/edicionProducto';
import { crearPila } from '../src/utils/pilaAtajos';

const familias = [
  { familiaId: 1, variantes: [{ id: 10 }] }, // producto simple
  { familiaId: 2, variantes: [{ id: 20 }, { id: 21 }, { id: 22 }] }, // con variantes
  { familiaId: 3, variantes: [{ id: 30 }] },
  { familiaId: 4, variantes: [{ id: 40 }, { id: 41 }] },
];

test('filas visibles: simples como variante, base con variantes como familia y solo desplegada muestra las suyas', () => {
  assert.deepEqual(filasVisibles(familias, new Set()).map(claveFila), ['v:10', 'f:2', 'v:30', 'f:4']);
  assert.deepEqual(filasVisibles(familias, new Set([2])).map(claveFila), ['v:10', 'f:2', 'v:20', 'v:21', 'v:22', 'v:30', 'f:4']);
  assert.deepEqual(filasVisibles(familias, new Set([4, 99])).map(claveFila), ['v:10', 'f:2', 'v:30', 'f:4', 'v:40', 'v:41']);
  assert.deepEqual(filasVisibles([], new Set()), []);
});

test('destino de la flecha', () => {
  // Desde el buscador: ↓ a la primera fila; ↑ no hace nada; sin filas no hace nada
  assert.deepEqual(destinoFlecha(4, null, 1), { tipo: 'fila', indice: 0 });
  assert.deepEqual(destinoFlecha(4, null, -1), { tipo: 'ninguno' });
  assert.deepEqual(destinoFlecha(0, null, 1), { tipo: 'ninguno' });
  // En la lista
  assert.deepEqual(destinoFlecha(4, 0, 1), { tipo: 'fila', indice: 1 });
  assert.deepEqual(destinoFlecha(4, 2, -1), { tipo: 'fila', indice: 1 });
  assert.deepEqual(destinoFlecha(4, 0, -1), { tipo: 'buscador' });
  assert.deepEqual(destinoFlecha(4, 3, 1), { tipo: 'ninguno' }, 'en la ultima fila ↓ no se mueve');
  // Fila que ya no esta en la lista (recarga por sincronizacion)
  assert.deepEqual(destinoFlecha(4, -1, 1), { tipo: 'ninguno' });
});

test('recorrido completo de ida y vuelta, saltando las variantes plegadas', () => {
  const filas = filasVisibles(familias, new Set([2]));
  const visitadas: string[] = [];
  let actual: number | null = null;
  for (;;) {
    const d = destinoFlecha(filas.length, actual, 1);
    if (d.tipo !== 'fila') break;
    actual = d.indice;
    visitadas.push(claveFila(filas[actual]));
  }
  assert.deepEqual(visitadas, ['v:10', 'f:2', 'v:20', 'v:21', 'v:22', 'v:30', 'f:4']);
  let pasos = 0;
  for (;;) {
    const d = destinoFlecha(filas.length, actual, -1);
    pasos++;
    if (d.tipo === 'buscador') break;
    assert.equal(d.tipo, 'fila');
    if (d.tipo === 'fila') actual = d.indice;
  }
  assert.equal(pasos, filas.length, 'de la ultima fila al buscador en tantas flechas como filas');
});

// F4 (y F3): la decision completa de la flecha, con el foco, los filtros y los cambios sin guardar
const planas = [10, 20, 30].map((id) => ({ tipo: 'variante' as const, id }));
const flecha = (cambios: Partial<Parameters<typeof accionFlecha>[0]> = {}) =>
  accionFlecha({
    filas: planas,
    delta: 1,
    origen: { tipo: 'buscador' },
    panelFiltros: false,
    preguntando: false,
    abiertoId: null,
    sucio: false,
    ...cambios,
  });

test('F4: del buscador a la primera fila, entre filas y de regreso al buscador', () => {
  assert.deepEqual(flecha(), { tipo: 'fila', fila: planas[0], abrir: true, preguntar: false });
  assert.deepEqual(flecha({ origen: { tipo: 'fila', clave: 'v:10' }, abiertoId: 10 }), {
    tipo: 'fila',
    fila: planas[1],
    abrir: true,
    preguntar: false,
  });
  assert.deepEqual(flecha({ origen: { tipo: 'fila', clave: 'v:10' }, delta: -1 }), { tipo: 'buscador' });
  assert.deepEqual(flecha({ origen: { tipo: 'fila', clave: 'v:30' } }), { tipo: 'consumir' }, 'en la ultima no se mueve');
  assert.deepEqual(flecha({ delta: -1 }), { tipo: 'libre' }, '↑ en el buscador mueve el cursor del texto');
  assert.deepEqual(flecha({ filas: [] }), { tipo: 'libre' });
  // Volver a la fila del producto abierto no lo recarga (no borra lo capturado)
  assert.deepEqual(flecha({ abiertoId: 10, sucio: true }), { tipo: 'fila', fila: planas[0], abrir: false, preguntar: false });
});

test('F4: con cambios sin guardar pregunta antes de cambiar de producto, y no apila preguntas', () => {
  const desde = { origen: { tipo: 'fila' as const, clave: 'v:10' }, abiertoId: 10, sucio: true };
  assert.deepEqual(flecha(desde), { tipo: 'fila', fila: planas[1], abrir: true, preguntar: true });
  assert.deepEqual(flecha({ ...desde, preguntando: true }), { tipo: 'consumir' });
  assert.equal(PREGUNTA_DESCARTAR.cancelar, 'Seguir editando');
  assert.equal(PREGUNTA_DESCARTAR.peligro, true, 'el foco inicia en «Seguir editando»');
});

test('F4: las flechas se ignoran en los campos de la ficha, con filtros abiertos y con un modal', () => {
  assert.deepEqual(flecha({ origen: null }), { tipo: 'libre' }, 'foco en un input, textarea o select');
  assert.deepEqual(flecha({ panelFiltros: true }), { tipo: 'libre' });
  // Un modal o dialogo (bloqueante) corta el bus antes de llegar a la pagina
  const pila = crearPila();
  let movimientos = 0;
  pila.registrar({ current: { ArrowDown: () => void movimientos++ } }, 1, false);
  const cerrarModal = pila.registrar({ current: {} }, 2, true);
  assert.equal(pila.despachar('ArrowDown', null), 'bloqueado');
  cerrarModal();
  assert.equal(pila.despachar('ArrowDown', null), 'manejado');
  assert.equal(movimientos, 1);
});
