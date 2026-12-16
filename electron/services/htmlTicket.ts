// Documento -> pagina HTML para el modo "Grafico Windows" (webContents.print).
import type { AjustesImpresora } from '../../src/types/pos';
import { anchoImprimibleMm } from '../../src/utils/papel';
import type { LineaDocumento } from './documento';

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escapar = (t: string) => t.replace(/[&<>"]/g, (c) => ESCAPES[c]);

export function aHtml(
  lineas: LineaDocumento[],
  a: Pick<AjustesImpresora, 'anchoPapel' | 'tamanoFuente' | 'fuente' | 'negritas'>,
): string {
  const cuerpo = lineas
    .map((l) => {
      const clases = [l.negrita ? 'n' : '', l.grande ? 'g' : ''].filter(Boolean).join(' ');
      // La linea vacia conserva su alto con un espacio
      return `<div${clases ? ` class="${clases}"` : ''}>${escapar(l.texto) || ' '}</div>`;
    })
    .join('');
  return `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;padding:0;background:#fff;color:#000}
body{width:${anchoImprimibleMm(a.anchoPapel)}mm;font-family:'${a.fuente}',Consolas,monospace;font-size:${a.tamanoFuente}pt;line-height:1.2;${a.negritas ? 'font-weight:bold;' : ''}padding-bottom:6mm}
div{white-space:pre}.n{font-weight:bold}.g{font-size:200%}
</style><body>${cuerpo}</body>`;
}
