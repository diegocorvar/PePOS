import { CANAL } from '../../canales';
import { entero, enteroONulo, manejar, objeto, texto } from './registro';
import { analiticaProductos, evolucionProducto } from '../../db/repositories/analitica';
import { requiereUsuario, tienePermiso } from '../session';
import type { GranularidadReporte } from '../../../src/types/pos';

/** Incluye costos y ganancia: mismo criterio que las graficas de Corte (corte de caja o reportes). */
function requiereAnalitica(): void {
  requiereUsuario();
  if (!tienePermiso('caja.corte') && !tienePermiso('reportes.ver')) throw new Error('No tienes permiso para ver el analisis de productos');
}

const GRANULARIDADES: GranularidadReporte[] = ['hora', 'dia', 'mes'];

export function registrarAnalitica(): void {
  manejar(CANAL.analiticaProductos, (filtro: unknown) => {
    requiereAnalitica();
    const f = objeto<Record<string, unknown>>(filtro, 'Filtro');
    return analiticaProductos({
      desde: texto(f.desde, 'Desde', 10),
      hasta: texto(f.hasta, 'Hasta', 10),
      departamentoId: enteroONulo(f.departamentoId ?? null, 'Departamento'),
    });
  });

  manejar(CANAL.analiticaEvolucion, (productoId: unknown, desde: unknown, hasta: unknown, granularidad: unknown) => {
    requiereAnalitica();
    const g = texto(granularidad, 'Granularidad', 10) as GranularidadReporte;
    if (!GRANULARIDADES.includes(g)) throw new Error('Granularidad invalida');
    return evolucionProducto(entero(productoId, 'Producto'), texto(desde, 'Desde', 10), texto(hasta, 'Hasta', 10), g);
  });
}
