// Bloque 5: ↑/↓ en la lista de F3. Orden visual, variantes plegadas saltadas, ↑ en la primera fila vuelve al buscador.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claveFila, destinoFlecha, filasVisibles } from '../src/utils/navegacionLista';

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
