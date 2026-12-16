// Preferencias de apertura del cajon (BD) con validacion de lo que manda el renderer.
// La apertura fisica sigue siendo abrirCajon() de impresion.ts.
import { obtenerConfig } from './config';
import { escribirAjustesCajon, leerAjustesCajon, MODOS_APERTURA } from '../db/repositories/ajustes';
import { ErrorNegocio } from '../db/repositories/comun';
import { validarAtajo } from '../../src/utils/atajoCajon';
import type { AjustesCajon, AperturaCajon } from '../../src/types/pos';

export function ajustesCajon(): AjustesCajon {
  // Sin modo guardado se respeta la casilla anterior de config.json ("abrir en pagos con efectivo")
  return leerAjustesCajon(obtenerConfig().impresora.abrirCajonConEfectivo ? 'al_cobrar' : 'manual');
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
  escribirAjustesCajon({ aperturaAuto, soloEfectivo: entrada.soloEfectivo !== false, atajo });
  return ajustesCajon();
}
