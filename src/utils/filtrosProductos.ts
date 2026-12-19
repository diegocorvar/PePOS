// Constantes y reglas compartidas por los filtros de producto de F3 (Productos) y F4 (Inventario).
import type { FiltrosFamilias, OrdenFamilias, TipoVenta } from '../types/pos';

export const FILTROS_INICIALES: FiltrosFamilias = {
  texto: '',
  marcaId: null,
  departamentoId: null,
  proveedorId: null,
  unidadId: null,
  tipoVenta: null,
  orden: 'nombre',
  descendente: false,
  mostrarInactivos: false,
  bajoStock: false,
};

/** F4 desde el indicador «Bajo stock»: solo esos, la existencia mas baja primero */
export const FILTROS_BAJO_STOCK: FiltrosFamilias = { ...FILTROS_INICIALES, bajoStock: true, orden: 'existencia', descendente: false };

export const ORDENES: { clave: OrdenFamilias; etiqueta: string }[] = [
  { clave: 'nombre', etiqueta: 'Nombre (A–Z)' },
  { clave: 'marca', etiqueta: 'Marca' },
  { clave: 'departamento', etiqueta: 'Departamento' },
  { clave: 'proveedor', etiqueta: 'Proveedor' },
  { clave: 'precio', etiqueta: 'Precio' },
  { clave: 'unidad', etiqueta: 'Unidad' },
  { clave: 'tipoVenta', etiqueta: 'Tipo de venta' },
  { clave: 'existencia', etiqueta: 'Existencia' },
];

export const TIPOS_VENTA: { clave: TipoVenta; etiqueta: string }[] = [
  { clave: 'unidad', etiqueta: 'Unidad' },
  { clave: 'granel', etiqueta: 'Granel' },
  { clave: 'paquete', etiqueta: 'Paquete' },
];

/** Busqueda o filtros activos (el orden por si solo no cuenta) */
export function hayFiltrosActivos(f: FiltrosFamilias): boolean {
  return (
    f.texto.trim() !== '' ||
    f.marcaId !== null ||
    f.departamentoId !== null ||
    f.proveedorId !== null ||
    f.unidadId !== null ||
    f.tipoVenta !== null ||
    f.mostrarInactivos ||
    f.bajoStock === true
  );
}

/** El «n» de «Filtros (n)»: filtros del panel distintos de su valor inicial. La busqueda y el orden no cuentan. */
export function contarFiltros(f: FiltrosFamilias): number {
  return [
    f.marcaId !== null,
    f.departamentoId !== null,
    f.proveedorId !== null,
    f.unidadId !== null,
    f.tipoVenta !== null,
    f.mostrarInactivos,
    f.bajoStock === true,
  ].filter(Boolean).length;
}

/** Quita busqueda y filtros pero conserva el criterio de orden elegido */
export function sinFiltros(f: FiltrosFamilias): FiltrosFamilias {
  return { ...FILTROS_INICIALES, orden: f.orden, descendente: f.descendente };
}
