// Utilidades de interfaz sin dependencias.
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

let audio: AudioContext | null = null;

/** Pitido corto (Web Audio, sin archivos). Error: grave y largo; ok: agudo y breve. */
export function pitido(tipo: 'error' | 'ok' = 'error'): void {
  try {
    audio ??= new AudioContext();
    const osc = audio.createOscillator();
    const gan = audio.createGain();
    osc.frequency.value = tipo === 'error' ? 220 : 1200;
    gan.gain.value = 0.12;
    osc.connect(gan).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + (tipo === 'error' ? 0.28 : 0.06));
  } catch {
    // sin audio disponible: se ignora
  }
}

/**
 * Con configuracion regional de Espana la tecla decimal del teclado numerico
 * escribe ','. En campos numericos se convierte a '.' en el momento.
 */
export function corregirDecimalNumpad(e: ReactKeyboardEvent<HTMLInputElement>, alCambiar: (valor: string) => void): void {
  if (e.code === 'NumpadDecimal' && e.key !== '.') {
    e.preventDefault();
    const input = e.currentTarget;
    input.setRangeText('.', input.selectionStart ?? input.value.length, input.selectionEnd ?? input.value.length, 'end');
    alCambiar(input.value);
  }
}

/** Minusculas y sin acentos, para filtrar listas en memoria ("Panaderia" ~ "panadería"). */
export function normalizarBusqueda(texto: string): string {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function mensajeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
