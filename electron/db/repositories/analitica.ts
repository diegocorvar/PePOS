// Analitica de productos (F3 > "Graficas y analisis"). Todo sale de tickets cerrados y de v_detalle_totales;
// nada se guarda precalculado. Ingresos = total de la linea (igual que "Ventas totales" de Corte); la ganancia
// es la de la vista (sin impuestos incluidos y descontando el costo vigente al vender). El articulo comun
// (producto interno sin catalogo) no entra en los rankings.
import { sql } from '../connection';
import { CODIGO_ARTICULO_COMUN, ErrorNegocio, redondear6 } from './comun';
import { CLAVE } from './reportes';
import { fechaFiltro } from './turnos';
import { esPorPeso } from '../../../src/utils/cantidades';
import type {
  AnaliticaProductos,
  EvolucionProducto,
  FilaAnalitica,
  FiltroAnalitica,
  GranularidadReporte,
  PuntoProducto,
} from '../../../src/types/pos';

const TOP = 10;

interface FilaSql {
  producto_id: number;
  nombre: string;
  tipo_venta: string;
  unidad_clave: string;
  existencia: number | null;
  unidades: number;
  ingresos: number;
  ganancia: number;
}

/** Ventas por variante en el intervalo: se reutiliza como CTE en el ranking y en el rezago. */
const CTE_VENTAS = `
  WITH ventas AS (
    SELECT d.producto_id, SUM(d.cantidad) AS unidades, SUM(vt.total_centavos) AS ingresos, SUM(vt.ganancia_centavos) AS ganancia
    FROM ticket_detalles d
    JOIN tickets t ON t.id = d.ticket_id
    JOIN v_detalle_totales vt ON vt.ticket_detalle_id = d.id
    WHERE t.estado = 'cerrado' AND date(t.cerrado_en) BETWEEN ? AND ?
    GROUP BY d.producto_id
  )`;

/** NULL para combos y productos sin control de inventario: su saldo no significa nada. */
const EXISTENCIA = `CASE WHEN f.controla_inventario = 1 AND f.tipo_venta <> 'paquete' THEN p.inventario_actual END AS existencia`;
const UNIDAD = `(SELECT u.clave FROM unidades_medida u WHERE u.id = f.unidad_medida_id) AS unidad_clave`;
const COLUMNAS = `v.producto_id, v.nombre_completo AS nombre, f.tipo_venta, ${UNIDAD}, ${EXISTENCIA}`;

function aFila(f: FilaSql): FilaAnalitica {
  return {
    productoId: f.producto_id,
    nombre: f.nombre,
    unidades: redondear6(f.unidades),
    ingresosCentavos: f.ingresos,
    gananciaCentavos: f.ganancia,
    existencia: f.existencia,
    porPeso: esPorPeso(f.tipo_venta, f.unidad_clave),
  };
}

function intervalo(desde: string, hasta: string): { d: string; h: string } {
  const d = fechaFiltro(desde, 'Desde');
  const h = fechaFiltro(hasta, 'Hasta');
  if (!d || !h) throw new ErrorNegocio('Indica el intervalo');
  if (d > h) throw new ErrorNegocio('"Desde" no puede ser posterior a "Hasta"');
  return { d, h };
}

export function analiticaProductos(filtro: FiltroAnalitica): AnaliticaProductos {
  const { d, h } = intervalo(filtro.desde, filtro.hasta);
  const dep = filtro.departamentoId;

  const vendidos = (
    sql(
      `${CTE_VENTAS}
       SELECT ${COLUMNAS}, s.unidades, s.ingresos, s.ganancia
       FROM ventas s
       JOIN productos p ON p.id = s.producto_id
       JOIN productos_familia f ON f.id = p.familia_id
       JOIN v_productos_busqueda v ON v.producto_id = p.id
       WHERE p.id NOT IN (SELECT producto_id FROM producto_codigos WHERE codigo_barras = ?)
         AND (? IS NULL OR f.departamento_id = ?)`,
    ).all(d, h, CODIGO_ARTICULO_COMUN, dep, dep) as FilaSql[]
  ).map(aFila);

  const totales = { unidades: 0, ingresosCentavos: 0, gananciaCentavos: 0, productosVendidos: vendidos.length };
  for (const f of vendidos) {
    totales.unidades += f.unidades;
    totales.ingresosCentavos += f.ingresosCentavos;
    totales.gananciaCentavos += f.gananciaCentavos;
  }
  totales.unidades = redondear6(totales.unidades);

  const porNombre = (a: FilaAnalitica, b: FilaAnalitica) => (a.nombre < b.nombre ? -1 : a.nombre > b.nombre ? 1 : 0);
  const masVendidos = [...vendidos]
    .sort((a, b) => b.unidades - a.unidades || b.gananciaCentavos - a.gananciaCentavos || porNombre(a, b))
    .slice(0, TOP);
  const masRentables = [...vendidos]
    .sort((a, b) => b.gananciaCentavos - a.gananciaCentavos || b.unidades - a.unidades || porNombre(a, b))
    .slice(0, TOP);

  // Rezago: menor rotacion entre los productos activos; a igual venta (p. ej. 0) primero el que mas existencia tiene
  const rezago = (
    sql(
      `${CTE_VENTAS}
       SELECT ${COLUMNAS}, COALESCE(s.unidades, 0) AS unidades, COALESCE(s.ingresos, 0) AS ingresos, COALESCE(s.ganancia, 0) AS ganancia
       FROM productos p
       JOIN productos_familia f ON f.id = p.familia_id
       JOIN v_productos_busqueda v ON v.producto_id = p.id
       LEFT JOIN ventas s ON s.producto_id = p.id
       WHERE p.activo = 1 AND f.activo = 1 AND (? IS NULL OR f.departamento_id = ?)
       ORDER BY unidades ASC, p.inventario_actual DESC, v.nombre_completo COLLATE NOCASE
       LIMIT ${TOP}`,
    ).all(d, h, dep, dep) as FilaSql[]
  ).map(aFila);

  return { totales, masVendidos, masRentables, rezago };
}

export function evolucionProducto(productoId: number, desde: string, hasta: string, granularidad: GranularidadReporte): EvolucionProducto {
  const { d, h } = intervalo(desde, hasta);
  const clave = CLAVE[granularidad];
  if (!clave) throw new ErrorNegocio('Granularidad invalida');

  const info = sql(
    `SELECT v.nombre_completo AS nombre, f.tipo_venta, ${UNIDAD}, ${EXISTENCIA}
     FROM productos p JOIN productos_familia f ON f.id = p.familia_id JOIN v_productos_busqueda v ON v.producto_id = p.id
     WHERE p.id = ?`,
  ).get(productoId) as { nombre: string; tipo_venta: string; unidad_clave: string; existencia: number | null } | undefined;
  if (!info) throw new ErrorNegocio('Producto no encontrado');

  const filas = sql(
    `SELECT ${clave('t.cerrado_en')} AS k, SUM(d.cantidad) AS unidades, SUM(vt.total_centavos) AS ingresos, SUM(vt.ganancia_centavos) AS ganancia
     FROM ticket_detalles d
     JOIN tickets t ON t.id = d.ticket_id
     JOIN v_detalle_totales vt ON vt.ticket_detalle_id = d.id
     WHERE d.producto_id = ? AND t.estado = 'cerrado' AND date(t.cerrado_en) BETWEEN ? AND ?
     GROUP BY k ORDER BY k`,
  ).all(productoId, d, h) as { k: string; unidades: number; ingresos: number; ganancia: number }[];

  const puntos: PuntoProducto[] = filas.map((f) => ({
    clave: f.k,
    unidades: redondear6(f.unidades),
    ingresosCentavos: f.ingresos,
    gananciaCentavos: f.ganancia,
  }));
  return { productoId, nombre: info.nombre, existencia: info.existencia, porPeso: esPorPeso(info.tipo_venta, info.unidad_clave), granularidad, puntos };
}
