// Ctrl+E (buscador) y Ctrl+1..N (sub-pestanas): nombres de tecla, orden de las pestanas, bloqueo por modales y
// cambios sin guardar.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crearPila, nombreAtajo, type TeclaBasica } from '../src/utils/pilaAtajos';
import { validarAtajo } from '../src/utils/atajoCajon';
import { elegirBuscador, enfocarBuscador } from '../src/utils/buscadorPantalla';
import { accionCambioPestana, mapaPestanas, pestanasCorte, pestanasProductos, tituloPestana } from '../src/utils/subpestanas';

const tecla = (key: string, mods: Partial<TeclaBasica> = {}): TeclaBasica => ({
  key,
  ctrlKey: true,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...mods,
});

test('Ctrl+E y Ctrl+1..9 se reconocen; con AltGr, Alt, Shift o Windows no', () => {
  assert.equal(nombreAtajo(tecla('e')), 'Ctrl+E');
  assert.equal(nombreAtajo(tecla('E')), 'Ctrl+E', 'con Bloq Mayus');
  assert.equal(nombreAtajo(tecla('1')), 'Ctrl+1');
  assert.equal(nombreAtajo(tecla('9')), 'Ctrl+9');
  assert.equal(nombreAtajo(tecla('0')), null);
  for (const mods of [{ altKey: true }, { shiftKey: true }, { metaKey: true }]) {
    assert.equal(nombreAtajo(tecla('e', mods)), null);
    assert.equal(nombreAtajo(tecla('2', mods)), null);
  }
  // Sin Ctrl son texto: no son atajos
  assert.equal(nombreAtajo(tecla('e', { ctrlKey: false })), null);
  assert.equal(nombreAtajo(tecla('1', { ctrlKey: false })), null);
});

test('el cajon no puede tomar las teclas nuevas', () => {
  for (const combo of ['Ctrl+E', 'Ctrl+1', 'Ctrl+4']) assert.equal(validarAtajo(combo).ok, false, combo);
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

test('orden de las sub-pestanas, de izquierda a derecha, segun permisos', () => {
  assert.deepEqual(
    pestanasProductos(true).map((p, i) => tituloPestana(p.etiqueta, i)),
    ['Catálogo (Ctrl+1)', 'Promociones (Ctrl+2)', 'Marcas, Deptos. y Proveedores (Ctrl+3)', 'Gráficas y análisis (Ctrl+4)'],
  );
  assert.deepEqual(pestanasProductos(false).map((p) => p.id), ['catalogo', 'promociones', 'catalogos']);
  assert.deepEqual(
    pestanasCorte(true).map((p, i) => tituloPestana(p.etiqueta, i)),
    ['Turno actual (Ctrl+1)', 'Historial de cortes (Ctrl+2)', 'Proveedores y pagos (Ctrl+3)', 'Gráficas (Ctrl+4)'],
  );
  assert.deepEqual(pestanasCorte(false).map((p) => p.id), ['turno']);
});

test('Ctrl+N lleva a la pestana de esa posicion; fuera de rango o con un modal no pasa nada', () => {
  const idas: string[] = [];
  const pila = crearPila();
  const quitarPagina = pila.registrar({ current: mapaPestanas(pestanasProductos(false), (id) => idas.push(id)) }, 1, false);
  assert.equal(pila.despachar('Ctrl+2', null), 'manejado');
  assert.equal(pila.despachar('Ctrl+4', null), 'libre', 'sin graficas no hay cuarta pestana');
  assert.equal(pila.despachar('Ctrl+9', null), 'libre');
  const cerrarModal = pila.registrar({ current: {} }, 2, true); // p. ej. «¿Deseas imprimir el ticket?»
  assert.equal(pila.despachar('Ctrl+1', null), 'bloqueado');
  assert.equal(pila.despachar('Ctrl+E', null), 'bloqueado');
  cerrarModal();
  assert.equal(pila.despachar('Ctrl+1', null), 'manejado');
  assert.deepEqual(idas, ['promociones', 'catalogo']);
  // Al salir de la pantalla se quita el registro
  quitarPagina();
  assert.equal(pila.despachar('Ctrl+1', null), 'libre');
});

test('cambiar de sub-pestana con una captura sin guardar pregunta antes', () => {
  assert.equal(accionCambioPestana('promociones', 'catalogo', true), 'preguntar');
  assert.equal(accionCambioPestana('promociones', 'catalogo', false), 'cambiar');
  assert.equal(accionCambioPestana('promociones', 'promociones', true), 'nada', 'la pestana actual no pregunta');
});
