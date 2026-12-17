import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CONTADOR_MAXIMO,
  TAMANO_RANGO,
  TERMINAL_MAXIMA,
  construirId,
  contadorDeId,
  esSerieValida,
  esTerminalValida,
  rangoDeTerminal,
  terminalDeId,
} from '../src/utils/idsGlobales';

test('terminal 0 conserva los ids que ya existian', () => {
  assert.equal(construirId(0, 1), 1);
  assert.equal(construirId(0, 96978), 96978);
  assert.equal(terminalDeId(96978), 0);
  assert.equal(contadorDeId(96978), 96978);
  assert.equal(terminalDeId(235057), 0);
});

test('terminal 1: id = 2^40 + n y se extrae sin desbordar 32 bits', () => {
  const id = construirId(1, 5);
  assert.equal(id, 1099511627781);
  assert.equal(terminalDeId(id), 1);
  assert.equal(contadorDeId(id), 5);
  // El operador >> de JavaScript truncaria a 32 bits: justo lo que este helper evita
  assert.notEqual(id >> 40, 1);
});

test('terminal 1000 (la web movil)', () => {
  const id = construirId(1000, 123456);
  assert.equal(id, 1000 * 2 ** 40 + 123456);
  assert.ok(Number.isSafeInteger(id));
  assert.equal(terminalDeId(id), 1000);
  assert.equal(contadorDeId(id), 123456);
  assert.equal(terminalDeId(construirId(1000, CONTADOR_MAXIMO)), 1000);
});

test('limites: la terminal mas alta cabe en un Number sin perder precision', () => {
  const ultimo = construirId(TERMINAL_MAXIMA, CONTADOR_MAXIMO);
  assert.equal(ultimo, Number.MAX_SAFE_INTEGER);
  assert.equal(terminalDeId(ultimo), TERMINAL_MAXIMA);
  assert.equal(contadorDeId(ultimo), CONTADOR_MAXIMO);
  assert.throws(() => construirId(TERMINAL_MAXIMA + 1, 1), RangeError);
  assert.throws(() => construirId(-1, 1), RangeError);
  assert.throws(() => construirId(1.5, 1), RangeError);
  assert.throws(() => construirId(0, 0), RangeError);
  assert.throws(() => construirId(0, TAMANO_RANGO), RangeError);
});

test('ids negativos reservados al sistema no pertenecen a una terminal', () => {
  assert.equal(terminalDeId(-1), -1);
  assert.equal(esTerminalValida(terminalDeId(-1)), false);
});

test('rangos de terminales contiguos y disjuntos', () => {
  const r0 = rangoDeTerminal(0);
  const r1 = rangoDeTerminal(1);
  assert.equal(r0.desde, 0);
  assert.equal(r0.hasta, r1.desde);
  assert.equal(r1.hasta - r1.desde, TAMANO_RANGO);
  assert.ok(construirId(0, CONTADOR_MAXIMO) < r1.desde);
});

test('serie de folios', () => {
  for (const ok of ['A', 'B', 'W1', 'ABC']) assert.ok(esSerieValida(ok), ok);
  for (const mal of ['', 'a', '1', 'ABCD', 'A-', 'A B', null, 5]) assert.equal(esSerieValida(mal), false, String(mal));
});
