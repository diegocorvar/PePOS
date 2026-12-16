// Documento -> bytes ESC/POS para impresoras termicas de 58 mm / 80 mm.
import type { AjustesImpresora } from '../../src/types/pos';
import { columnasFuenteA } from '../../src/utils/papel';
import type { LineaDocumento } from './documento';

const ESC = 0x1b;
const GS = 0x1d;

// Mapa Unicode -> CP850 (pagina de codigos 2 en impresoras compatibles Epson)
const CP850: Record<string, number> = {
  'á': 0xa0, 'é': 0x82, 'í': 0xa1, 'ó': 0xa2, 'ú': 0xa3, 'ñ': 0xa4, 'Ñ': 0xa5, 'ü': 0x81, 'Ü': 0x9a,
  'Á': 0xb5, 'É': 0x90, 'Í': 0xd6, 'Ó': 0xe0, 'Ú': 0xe9, '¿': 0xa8, '¡': 0xad, '°': 0xf8, '·': 0xfa,
};

function codificar(texto: string): number[] {
  const bytes: number[] = [];
  for (const ch of texto) {
    const code = ch.charCodeAt(0);
    if (code >= 0x20 && code < 0x7f) bytes.push(code);
    else if (CP850[ch] !== undefined) bytes.push(CP850[ch]);
    else {
      const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
      const c = base.charCodeAt(0);
      bytes.push(base.length > 0 && c >= 0x20 && c < 0x7f ? c : 0x3f);
    }
  }
  return bytes;
}

export function aEscPos(
  lineas: LineaDocumento[],
  a: Pick<AjustesImpresora, 'anchoPapel' | 'columnas' | 'negritas' | 'cortarPapel'>,
): Buffer {
  // Inicializar, pagina de codigos CP850 y fuente: la B (mas angosta) si las columnas no caben con la A
  const bytes = [ESC, 0x40, ESC, 0x74, 2, ESC, 0x4d, a.columnas > columnasFuenteA(a.anchoPapel) ? 1 : 0];
  for (const l of lineas) {
    bytes.push(ESC, 0x45, a.negritas || l.negrita ? 1 : 0, GS, 0x21, l.grande ? 0x11 : 0x00);
    bytes.push(...codificar(l.texto), 0x0a);
  }
  bytes.push(ESC, 0x45, 0, GS, 0x21, 0x00, ESC, 0x64, 4); // avance para cortar a mano
  if (a.cortarPapel) bytes.push(GS, 0x56, 0x42, 0x00); // corte parcial con avance
  return Buffer.from(bytes);
}
