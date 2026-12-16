// =====================================================================
// Perfiles de apertura del cajon. Modulo puro: el renderer muestra los
// bytes de cada modelo y el proceso main envia exactamente esos.
// =====================================================================

/** ESC p m t1 t2: pulso en el pin 2 (m=0) o en el pin 5 (m=1) del conector RJ11 */
const PIN2 = '1B 70 00 19 FA';
const PIN5 = '1B 70 01 19 FA';

interface PerfilCajon {
  etiqueta: string;
  /** Hex separado por espacios; '' en los perfiles que no envian una secuencia fija */
  hex: string;
  nota: string;
}

export const MODELOS_CAJON = {
  ninguno: { etiqueta: '- Ninguno -', hex: '', nota: 'No se envía ninguna apertura.' },
  impresion: {
    etiqueta: 'Apertura a través de impresión',
    hex: '',
    nota: 'Imprime un trabajo mínimo para que el controlador de Windows abra el cajón. Activa esa opción en las preferencias del controlador.',
  },
  epson1: { etiqueta: 'Epson Cajón 1', hex: PIN2, nota: 'RJ11 pin 2. El más común en impresoras POS-58.' },
  epson2: { etiqueta: 'Epson Cajón 2', hex: PIN5, nota: 'RJ11 pin 5.' },
  epson_m2: { etiqueta: 'Epson Método 2', hex: '1B 70 00 32 C8', nota: 'Pin 2 con un pulso más largo.' },
  tmt88: { etiqueta: 'Epson TM-T88III', hex: PIN2, nota: 'Mismo protocolo ESC/POS, pin 2.' },
  tmu220: { etiqueta: 'Epson TM-U220', hex: PIN2, nota: 'Mismo protocolo ESC/POS, pin 2.' },
  star1: { etiqueta: 'Star 1', hex: '07', nota: 'Modo Star Line: BEL (dispositivo externo 1).' },
  star2: { etiqueta: 'Star 2', hex: '1A', nota: 'Modo Star Line: SUB (dispositivo externo 2).' },
  sp500: { etiqueta: 'Star SP500', hex: '07', nota: 'Modo Star Line: BEL.' },
  tsp600: { etiqueta: 'Star TSP600', hex: '07', nota: 'Modo Star Line: BEL.' },
  tsp600ii: { etiqueta: 'Star TSP600 II', hex: '07', nota: 'Modo Star Line: BEL.' },
  citizen: { etiqueta: 'Citizen (ESC/POS)', hex: PIN2, nota: 'Secuencia ESC/POS genérica, sin confirmar para este equipo.' },
  ithaca: { etiqueta: 'Ithaca (ESC/POS)', hex: PIN2, nota: 'Secuencia ESC/POS genérica, sin confirmar para este equipo.' },
  posline: { etiqueta: 'PosLine (ESC/POS)', hex: PIN2, nota: 'Secuencia ESC/POS genérica, sin confirmar para este equipo.' },
  personalizada: { etiqueta: 'Secuencia personalizada', hex: '', nota: 'Escribe los bytes que indica el manual del cajón.' },
} satisfies Record<string, PerfilCajon>;

export type ModeloCajon = keyof typeof MODELOS_CAJON;

export function esModeloCajon(valor: unknown): valor is ModeloCajon {
  return typeof valor === 'string' && Object.hasOwn(MODELOS_CAJON, valor);
}

export const MAXIMO_BYTES_SECUENCIA = 32;

/** "1B 70,00 19 FA" -> [27,112,0,25,250]; null si no son pares hexadecimales. */
export function bytesDeHex(texto: string): number[] | null {
  const partes = texto.trim().split(/[\s,]+/).filter(Boolean);
  if (partes.length === 0 || !partes.every((p) => /^(?:[0-9a-fA-F]{2})+$/.test(p))) return null;
  const bytes = (partes.join('').match(/../g) ?? []).map((par) => parseInt(par, 16));
  return bytes.length <= MAXIMO_BYTES_SECUENCIA ? bytes : null;
}

/** Secuencia que se enviara; null si el perfil no tiene (o la personalizada es invalida). */
export function bytesDeModelo(modelo: ModeloCajon, secuencia: string): number[] | null {
  return bytesDeHex(modelo === 'personalizada' ? secuencia : MODELOS_CAJON[modelo].hex);
}
