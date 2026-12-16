// Preferencias de la tienda guardadas en SQLite (tabla ajustes): van incluidas en los respaldos.
import { sql, transaccion } from '../connection';
import type { AjustesCajon, AperturaCajon } from '../../../src/types/pos';

export const MODOS_APERTURA: readonly AperturaCajon[] = ['manual', 'f12', 'al_cobrar'];

function leer(clave: string): string | undefined {
  return sql('SELECT valor FROM ajustes WHERE clave = ?').pluck().get(clave) as string | undefined;
}

function escribir(clave: string, valor: string): void {
  sql('INSERT INTO ajustes (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor').run(
    clave,
    valor,
  );
}

/** `aperturaPorDefecto` aplica mientras la tienda no haya guardado un modo. */
export function leerAjustesCajon(aperturaPorDefecto: AperturaCajon): AjustesCajon {
  const apertura = leer('cajon_apertura_auto') as AperturaCajon | undefined;
  return {
    aperturaAuto: apertura && MODOS_APERTURA.includes(apertura) ? apertura : aperturaPorDefecto,
    soloEfectivo: leer('cajon_solo_efectivo') !== '0',
    atajo: leer('cajon_atajo') || null,
  };
}

export function escribirAjustesCajon(a: AjustesCajon): void {
  transaccion(() => {
    escribir('cajon_apertura_auto', a.aperturaAuto);
    escribir('cajon_solo_efectivo', a.soloEfectivo ? '1' : '0');
    escribir('cajon_atajo', a.atajo ?? '');
  });
}
