// El cajon al registrar entradas y salidas de efectivo. Sin hardware: conexion `archivo` y se cuentan los bytes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { baseNueva, cerrarYBorrar, comoTerminal, getDb, TERMINAL_A } from './ayudas';
import { abrirTurno, movimientosTurno } from '../electron/db/repositories/turnos';
import { escribirAjustesCajon, leerAjustesCajon } from '../electron/db/repositories/ajustes';
import { registrarMovimientoConCajon } from '../electron/main/cajonMovimiento';
import { avisoDeMovimiento } from '../src/utils/avisoMovimiento';
import type { AjustesCajon } from '../src/types/pos';

const PULSO = Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa]);

describe('cajón al registrar movimientos de caja', () => {
  let carpeta = '';
  let salida = '';
  let turnoId = 0;
  let proveedorId = 0;
  const avisos: string[] = [];
  const original = { info: console.info, error: console.error };

  const configurar = (cambios: Partial<AjustesCajon>) =>
    escribirAjustesCajon({
      ...leerAjustesCajon({ aperturaAuto: 'manual', modelo: 'epson1' }),
      modelo: 'epson1',
      secuencia: '',
      conexion: 'archivo',
      archivo: salida,
      ...cambios,
    });
  const bytes = () => (fs.existsSync(salida) ? fs.readFileSync(salida) : Buffer.alloc(0));
  const movimientos = () => movimientosTurno(turnoId);

  before(() => {
    ({ carpeta } = baseNueva());
    comoTerminal(TERMINAL_A);
    turnoId = abrirTurno(1, 1, 100_000).id;
    proveedorId = Number(getDb().prepare("INSERT INTO proveedores (id, nombre) VALUES (900, 'Proveedor de prueba')").run().lastInsertRowid);
    console.info = () => undefined;
    console.error = (...a: unknown[]) => void avisos.push(a.map(String).join(' '));
  });
  after(() => {
    Object.assign(console, original);
    cerrarYBorrar(carpeta);
  });
  beforeEach(() => {
    salida = path.join(carpeta, `cajon-${movimientos().length}-${avisos.length}-${Math.random()}.bin`);
    configurar({});
  });

  it('entradas, salidas y pagos a proveedor mandan un pulso cada uno', async () => {
    for (const tipo of ['entrada', 'salida', 'pago_proveedor'] as const) {
      const antes = bytes().length;
      const aviso = await registrarMovimientoConCajon(turnoId, 1, tipo, 500, 'prueba', tipo === 'pago_proveedor' ? proveedorId : null);
      assert.equal(aviso, null, tipo);
      assert.deepEqual(bytes().subarray(antes), PULSO, tipo);
    }
  });

  it('no depende del modo de apertura al vender', async () => {
    for (const aperturaAuto of ['manual', 'f12', 'al_cobrar'] as const) {
      configurar({ aperturaAuto, soloEfectivo: true });
      const antes = bytes().length;
      await registrarMovimientoConCajon(turnoId, 1, 'entrada', 100, 'cambio');
      assert.equal(bytes().length - antes, PULSO.length, aperturaAuto);
    }
  });

  it('un movimiento rechazado no abre el cajón', async () => {
    const antes = movimientos().length;
    await assert.rejects(registrarMovimientoConCajon(turnoId, 1, 'salida', 999_999_999, 'de más'), /excede el efectivo/);
    await assert.rejects(registrarMovimientoConCajon(turnoId, 1, 'entrada', 100, '  '), /concepto/);
    await assert.rejects(registrarMovimientoConCajon(turnoId, 1, 'entrada', 0, 'cero'), /Monto/);
    assert.equal(bytes().length, 0);
    assert.equal(movimientos().length, antes);
  });

  it('sin cajón configurado registra el movimiento sin pulso ni aviso', async () => {
    configurar({ modelo: 'ninguno' });
    const antes = movimientos().length;
    assert.equal(await registrarMovimientoConCajon(turnoId, 1, 'entrada', 100, 'sin cajón'), null);
    assert.equal(movimientos().length, antes + 1);
    assert.equal(bytes().length, 0);
  });

  const fallas: [string, Partial<AjustesCajon>, RegExp][] = [
    ['el destino no se puede escribir', { archivo: path.join(os.tmpdir(), 'pepos-no-existe', 'cajon.bin') }, /ENOENT/],
    ['falta el destino', { archivo: '' }, /ruta del archivo/],
    ['no hay impresora para el pulso', { conexion: 'usb', impresora: '' }, /No hay impresora configurada/],
    ['falta la secuencia propia', { modelo: 'personalizada' }, /secuencia/],
  ];
  for (const [caso, cambios, motivo] of fallas) {
    it(`si ${caso}, el movimiento queda registrado y vuelve el aviso`, async () => {
      configurar(cambios);
      const antes = movimientos().length;
      const registrados = avisos.length;
      const aviso = await registrarMovimientoConCajon(turnoId, 1, 'salida', 100, 'con falla');
      assert.match(aviso ?? '', motivo);
      assert.equal(movimientos().length, antes + 1);
      assert.equal(avisos.length, registrados + 1, 'queda en el registro');
    });
  }

  it('el mensaje distingue el movimiento registrado de la falla del cajón', () => {
    assert.deepEqual(avisoDeMovimiento('Entrada registrada', null), { tipo: 'info', texto: 'Entrada registrada' });
    assert.deepEqual(avisoDeMovimiento('Entrada registrada', 'sin papel'), {
      tipo: 'aviso',
      texto: 'Entrada registrada, pero no se abrió el cajón: sin papel',
    });
  });
});
