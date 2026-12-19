import { ArrowDown, ArrowUp, X } from 'lucide-react';
import FiltroCatalogo from './FiltroCatalogo';
import Icono from './Icono';
import type { Catalogos, FiltrosFamilias, OrdenFamilias, TipoVenta } from '../types/pos';
import { ORDENES, TIPOS_VENTA } from '../utils/filtrosProductos';

interface Props {
  filtros: FiltrosFamilias;
  catalogos: Catalogos | null;
  onFijar: <K extends keyof FiltrosFamilias>(campo: K, valor: FiltrosFamilias[K]) => void;
  /** F4: casilla «Solo bajo stock» */
  conBajoStock?: boolean;
}

/** <select> de filtro: el valor vacio es "todos" (null) */
const idONulo = (v: string): number | null => (v === '' ? null : Number(v));

/**
 * Filtros combinables y orden de las listas de producto (F3 y F4): Marca, Departamento y Proveedor con buscador
 * modal de solo consulta, Unidad, Tipo de venta y Ordenar por con boton de direccion.
 */
export default function BarraFiltrosProductos({ filtros, catalogos, onFijar, conBajoStock }: Props) {
  return (
    <div className="filtros-lista">
      <FiltroCatalogo
        etiqueta="Marca"
        vacio="todas"
        textoTodas="Todas las marcas"
        opciones={catalogos?.marcas ?? []}
        valorId={filtros.marcaId}
        onCambiar={(id) => onFijar('marcaId', id)}
      />
      <FiltroCatalogo
        etiqueta="Departamento"
        vacio="todos"
        textoTodas="Todos los departamentos"
        opciones={catalogos?.departamentos ?? []}
        valorId={filtros.departamentoId}
        onCambiar={(id) => onFijar('departamentoId', id)}
      />
      <FiltroCatalogo
        etiqueta="Proveedor"
        vacio="todos"
        textoTodas="Todos los proveedores"
        opciones={catalogos?.proveedores ?? []}
        valorId={filtros.proveedorId}
        onCambiar={(id) => onFijar('proveedorId', id)}
      />
      <select
        aria-label="Unidad"
        title="Filtrar por unidad de medida"
        className={filtros.unidadId !== null ? 'activo' : undefined}
        value={filtros.unidadId ?? ''}
        onChange={(e) => onFijar('unidadId', idONulo(e.target.value))}
      >
        <option value="">Unidad: todas</option>
        {catalogos?.unidades.map((u) => (
          <option key={u.id} value={u.id}>
            Unidad: {u.clave} · {u.nombre}
          </option>
        ))}
      </select>
      <select
        aria-label="Tipo de venta"
        title="Filtrar por tipo de venta"
        className={filtros.tipoVenta !== null ? 'activo' : undefined}
        value={filtros.tipoVenta ?? ''}
        onChange={(e) => onFijar('tipoVenta', (e.target.value || null) as TipoVenta | null)}
      >
        <option value="">Tipo de venta: todos</option>
        {TIPOS_VENTA.map((t) => (
          <option key={t.clave} value={t.clave}>
            Tipo de venta: {t.etiqueta}
          </option>
        ))}
      </select>
      <div className="grupo-orden">
        <select
          aria-label="Ordenar por"
          title="Ordenar por"
          value={filtros.orden}
          onChange={(e) => onFijar('orden', e.target.value as OrdenFamilias)}
        >
          {ORDENES.map((o) => (
            <option key={o.clave} value={o.clave}>
              Ordenar: {o.etiqueta}
            </option>
          ))}
        </select>
        <button
          className="btn"
          title={filtros.descendente ? 'Descendente (clic para ascendente)' : 'Ascendente (clic para descendente)'}
          aria-label={filtros.descendente ? 'Orden descendente' : 'Orden ascendente'}
          onClick={() => onFijar('descendente', !filtros.descendente)}
        >
          <Icono de={filtros.descendente ? ArrowDown : ArrowUp} tono="acento" />
        </button>
      </div>
      <label className="check filtro-inactivos" title="Incluye los productos desactivados (no se venden en caja)">
        <input
          type="checkbox"
          checked={filtros.mostrarInactivos}
          onChange={(e) => onFijar('mostrarInactivos', e.target.checked)}
        />
        Mostrar inactivos
      </label>
      {conBajoStock && (
        <label
          className={`check filtro-inactivos filtro-bajo-stock${filtros.bajoStock ? ' activo' : ''}`}
          title="Controla inventario, tiene mínimo capturado y su existencia está en el mínimo o por debajo"
        >
          <input type="checkbox" checked={filtros.bajoStock === true} onChange={(e) => onFijar('bajoStock', e.target.checked)} />
          Solo bajo stock
        </label>
      )}
    </div>
  );
}

interface EstadoProps {
  mostrados: number;
  coinciden: number;
  total: number;
  onLimpiar: () => void;
}

/** "Mostrando 12 de 40 productos" + boton Limpiar filtros (se muestra solo con filtros activos). */
export function EstadoFiltros({ mostrados, coinciden, total, onLimpiar }: EstadoProps) {
  return (
    <div className="estado-filtros">
      <span>
        {mostrados < coinciden
          ? `Mostrando ${mostrados} de ${coinciden} coincidencias · ${total} productos`
          : `Mostrando ${coinciden} de ${total} productos`}
      </span>
      <button className="btn" onClick={onLimpiar}>
        <Icono de={X} />
        Limpiar filtros
      </button>
    </div>
  );
}
