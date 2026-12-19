// Bloque 2: el corte se guarda primero y despues se pregunta si se imprime. «No imprimir» tiene el foco inicial,
// Escape (o cualquier cancelacion) no imprime y un fallo de la impresora no revierte nada.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PREGUNTA_IMPRIMIR_CORTE, preguntarImprimirCorte, type PreguntaConfirmacion } from '../src/utils/corteImpresion';

test('la pregunta de impresion: texto, botones y foco inicial en «No imprimir»', () => {
  assert.equal(PREGUNTA_IMPRIMIR_CORTE.mensaje, 'Corte guardado. ¿Deseas imprimir el ticket de este corte?');
  assert.equal(PREGUNTA_IMPRIMIR_CORTE.cancelar, 'No imprimir');
  assert.equal(PREGUNTA_IMPRIMIR_CORTE.confirmar, 'Imprimir');
  assert.equal(PREGUNTA_IMPRIMIR_CORTE.focoEnCancelar, true);
  // No es destructivo: el boton Imprimir no se pinta de rojo
  assert.notEqual(PREGUNTA_IMPRIMIR_CORTE.peligro, true);
  assert.ok(Object.isFrozen(PREGUNTA_IMPRIMIR_CORTE));
});

test('«No imprimir» o Escape: no se manda nada a la impresora', async () => {
  let impresiones = 0;
  let vista: PreguntaConfirmacion | null = null;
  const r = await preguntarImprimirCorte(
    async (o) => {
      vista = o;
      return false; // Escape y «No imprimir» resuelven igual: cancelado
    },
    async () => {
      impresiones++;
    },
    String,
  );
  assert.deepEqual(r, { impreso: false, error: null });
  assert.equal(impresiones, 0);
  assert.equal(vista!.focoEnCancelar, true);
});

test('«Imprimir» manda el ticket una sola vez', async () => {
  let impresiones = 0;
  const r = await preguntarImprimirCorte(
    async () => true,
    async () => {
      impresiones++;
    },
    String,
  );
  assert.deepEqual(r, { impreso: true, error: null });
  assert.equal(impresiones, 1);
});

test('si la impresora falla el corte sigue guardado y se avisa', async () => {
  const r = await preguntarImprimirCorte(
    async () => true,
    async () => {
      throw new Error('No hay impresora configurada');
    },
    (e) => (e as Error).message,
  );
  assert.equal(r.impreso, false);
  assert.match(r.error ?? '', /quedó guardado.*No hay impresora configurada/);
});
