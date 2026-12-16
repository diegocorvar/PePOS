// Preferencias del cajon (BD) con validacion de lo que manda el renderer.
// La apertura fisica es abrirCajon() de impresion.ts.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { obtenerConfig } from './config';
import { escribirAjustesCajon, leerAjustesCajon, MODOS_APERTURA } from '../db/repositories/ajustes';
import { ErrorNegocio } from '../db/repositories/comun';
import { validarAtajo } from '../../src/utils/atajoCajon';
import { bytesDeHex, esModeloCajon, MAXIMO_BYTES_SECUENCIA } from '../../src/utils/cajonModelos';
import type { AjustesCajon, AperturaCajon, ConexionCajon } from '../../src/types/pos';

const CONEXIONES: readonly ConexionCajon[] = ['usb', 'serie', 'archivo'];

export function ajustesCajon(): AjustesCajon {
  const anterior = obtenerConfig().impresora;
  return leerAjustesCajon({
    // Sin modo guardado se respeta la casilla anterior de config.json ("abrir en pagos con efectivo")
    aperturaAuto: anterior.abrirCajonConEfectivo ? 'al_cobrar' : 'manual',
    // Quien ya tenia impresora abria el cajon con el pulso Epson del pin 2
    modelo: anterior.tipo === 'ninguna' ? 'ninguno' : 'epson1',
  });
}

export function guardarAjustesCajon(entrada: Record<string, unknown>): AjustesCajon {
  const aperturaAuto = entrada.aperturaAuto as AperturaCajon;
  if (!MODOS_APERTURA.includes(aperturaAuto)) throw new ErrorNegocio('Modo de apertura del cajón no válido');
  let atajo: string | null = null;
  if (entrada.atajo !== null) {
    const v = validarAtajo(typeof entrada.atajo === 'string' ? entrada.atajo.slice(0, 40) : '');
    if (!v.ok) throw new ErrorNegocio(v.motivo);
    atajo = v.combo;
  }
  const { modelo } = entrada;
  if (!esModeloCajon(modelo)) throw new ErrorNegocio('Modelo de cajón no válido');
  const conexion = entrada.conexion as ConexionCajon;
  if (!CONEXIONES.includes(conexion)) throw new ErrorNegocio('Tipo de conexión del cajón no válido');
  const texto = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max).trim() : '');
  const secuencia = texto(entrada.secuencia, 200).toUpperCase();
  if (secuencia && !bytesDeHex(secuencia)) {
    throw new ErrorNegocio(`Secuencia no válida: escribe pares hexadecimales (máximo ${MAXIMO_BYTES_SECUENCIA}), ej. 1B 70 00 19 FA`);
  }
  const puerto = texto(entrada.puerto, 10).toUpperCase();
  if (puerto && !/^COM[1-9]\d{0,2}$/.test(puerto)) throw new ErrorNegocio('El puerto serie se escribe como COM1, COM2…');
  escribirAjustesCajon({
    aperturaAuto,
    soloEfectivo: entrada.soloEfectivo !== false,
    atajo,
    modelo,
    secuencia,
    conexion,
    impresora: texto(entrada.impresora, 260),
    puerto: puerto || 'COM1',
    archivo: texto(entrada.archivo, 260),
  });
  return ajustesCajon();
}

/** Puertos serie que Windows tiene registrados (sin modulos nativos). */
export function listarPuertosSerie(): Promise<string[]> {
  const reg = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
  return new Promise((resolve) => {
    execFile(
      reg,
      ['query', 'HKLM\\HARDWARE\\DEVICEMAP\\SERIALCOMM'],
      { windowsHide: true, timeout: 4000 },
      // Sin puertos la clave no existe y reg.exe termina con error
      (error, salida) => resolve(error ? [] : [...salida.matchAll(/REG_SZ\s+(COM\d+)/g)].map((m) => m[1]).sort()),
    );
  });
}
