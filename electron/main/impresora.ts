// Preferencias de la impresora de tickets (BD), validacion de lo que manda el
// renderer y deteccion de las impresoras instaladas en Windows.
import { obtenerConfig } from './config';
import { ventanaPrincipal } from './ventanaPrincipal';
import { escribirAjustesImpresora, leerAjustesImpresora } from '../db/repositories/ajustes';
import { ErrorNegocio } from '../db/repositories/comun';
import { FUENTES_TICKET, MAXIMO_COLUMNAS, MINIMO_COLUMNAS } from '../../src/utils/papel';
import type { AjustesImpresora, ImpresoraDetectada, ModoImpresion, TipoImpresora } from '../../src/types/pos';

const TIPOS: readonly TipoImpresora[] = ['ninguna', 'windows', 'red', 'archivo'];
const MODOS: readonly ModoImpresion[] = ['raw', 'grafico'];
const ESPERA_LISTADO_MS = 8000;

/** Sin nada guardado se hereda la impresora que estaba en config.json. */
function porDefecto(): AjustesImpresora {
  const anterior = obtenerConfig().impresora;
  return {
    tipo: anterior.tipo,
    destino: anterior.destino,
    anchoPapel: anterior.anchoPapel,
    columnas: anterior.anchoPapel === 80 ? 48 : 35,
    tamanoFuente: 8,
    modo: 'raw',
    fuente: FUENTES_TICKET[0],
    fuenteNormalTotales: false,
    negritas: false,
    cortarPapel: anterior.cortarPapel,
  };
}

const acotar = (v: unknown, min: number, max: number, def: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : def;

/** Completa con `base` lo que falte o no sea valido. */
function normalizar(entrada: Record<string, unknown>, base: AjustesImpresora): AjustesImpresora {
  const fuente = entrada.fuente as AjustesImpresora['fuente'];
  return {
    tipo: TIPOS.includes(entrada.tipo as TipoImpresora) ? (entrada.tipo as TipoImpresora) : base.tipo,
    destino: typeof entrada.destino === 'string' ? entrada.destino.slice(0, 260).trim() : base.destino,
    anchoPapel: entrada.anchoPapel === 80 ? 80 : entrada.anchoPapel === 58 ? 58 : base.anchoPapel,
    columnas: acotar(entrada.columnas, MINIMO_COLUMNAS, MAXIMO_COLUMNAS, base.columnas),
    tamanoFuente: acotar(entrada.tamanoFuente, 6, 14, base.tamanoFuente),
    modo: MODOS.includes(entrada.modo as ModoImpresion) ? (entrada.modo as ModoImpresion) : base.modo,
    fuente: FUENTES_TICKET.includes(fuente) ? fuente : base.fuente,
    fuenteNormalTotales: typeof entrada.fuenteNormalTotales === 'boolean' ? entrada.fuenteNormalTotales : base.fuenteNormalTotales,
    negritas: typeof entrada.negritas === 'boolean' ? entrada.negritas : base.negritas,
    cortarPapel: typeof entrada.cortarPapel === 'boolean' ? entrada.cortarPapel : base.cortarPapel,
  };
}

export function ajustesImpresora(): AjustesImpresora {
  return normalizar(leerAjustesImpresora(), porDefecto());
}

export function guardarAjustesImpresora(entrada: Record<string, unknown>): AjustesImpresora {
  if (!TIPOS.includes(entrada.tipo as TipoImpresora)) throw new ErrorNegocio('Tipo de conexión de impresora no válido');
  escribirAjustesImpresora(normalizar(entrada, ajustesImpresora()));
  return ajustesImpresora();
}

/** Impresoras instaladas en Windows (API de Electron: sin wmic ni modulos nativos). */
export async function listarImpresoras(): Promise<ImpresoraDetectada[]> {
  const wc = ventanaPrincipal()?.webContents;
  if (!wc) return [];
  let reloj: NodeJS.Timeout | undefined;
  const limite = new Promise<never>((_, reject) => {
    reloj = setTimeout(() => reject(new Error('Windows no respondió al buscar impresoras')), ESPERA_LISTADO_MS);
  });
  try {
    const lista = await Promise.race([wc.getPrintersAsync(), limite]);
    return lista.map((p) => ({
      name: p.name,
      displayName: p.displayName || p.name,
      description: p.description ?? '',
      // Electron 33 ya no tipa `status`: se toma si el sistema lo entrega
      status: Number((p as { status?: number }).status ?? 0),
      isDefault: Boolean((p as { isDefault?: boolean }).isDefault),
    }));
  } finally {
    clearTimeout(reloj);
  }
}
