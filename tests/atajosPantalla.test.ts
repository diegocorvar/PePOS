// Ctrl+E (buscador): nombre de la tecla, foco y bloqueo por modales.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crearPila, nombreAtajo, type TeclaBasica } from '../src/utils/pilaAtajos';
import { validarAtajo } from '../src/utils/atajoCajon';
import { elegirBuscador, enfocarBuscador } from '../src/utils/buscadorPantalla';

const tecla = (key: string, mods: Partial<TeclaBasica> = {}): TeclaBasica => ({
  key,
  ctrlKey: true,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...mods,
});

test('Ctrl+E se reconoce; con AltGr, Alt, Shift o Windows no', () => {
  assert.equal(nombreAtajo(tecla('e')), 'Ctrl+E');
  assert.equal(nombreAtajo(tecla('E')), 'Ctrl+E', 'con Bloq Mayus');
  for (const mods of [{ altKey: true }, { shiftKey: true }, { metaKey: true }]) {
    assert.equal(nombreAtajo(tecla('e', mods)), null);
  }
  // Sin Ctrl son texto: no son atajos
  assert.equal(nombreAtajo(tecla('e', { ctrlKey: false })), null);
});

test('el cajon no puede tomar las teclas nuevas', () => {
  for (const combo of ['Ctrl+E']) assert.equal(validarAtajo(combo).ok, false, combo);
});

test('Ctrl+E enfoca y selecciona lo que ya habia; sin buscador no hace nada', () => {
  const pasos: string[] = [];
  assert.equal(enfocarBuscador({ focus: () => pasos.push('foco'), select: () => pasos.push('seleccion') }), true);
  assert.deepEqual(pasos, ['foco', 'seleccion']);
  assert.equal(enfocarBuscador(null), false);
});

test('Ctrl+E con varios buscadores: el de la columna con el foco, o el primero visible', () => {
  const campos = [
    { n: 'catalogo', visible: false, foco: false }, // Catalogo oculto tras otra sub-pestana
    { n: 'marcas', visible: true, foco: false },
    { n: 'deptos', visible: true, foco: false },
  ];
  const elegir = () => elegirBuscador(campos, (c) => c.visible, (c) => c.foco)?.n ?? null;
  assert.equal(elegir(), 'marcas');
  campos[2].foco = true;
  assert.equal(elegir(), 'deptos');
  assert.equal(elegirBuscador([], () => true, () => false), null, 'Graficas no tiene buscador');
});

test('con un modal abierto Ctrl+E no llega a la pantalla', () => {
  let veces = 0;
  const pila = crearPila();
  pila.registrar({ current: { 'Ctrl+E': () => void veces++ } }, 1, false);
  const cerrarModal = pila.registrar({ current: {} }, 2, true);
  assert.equal(pila.despachar('Ctrl+E', null), 'bloqueado');
  cerrarModal();
  assert.equal(pila.despachar('Ctrl+E', null), 'manejado');
  assert.equal(veces, 1);
});
