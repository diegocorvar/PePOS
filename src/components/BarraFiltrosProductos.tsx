import { useRef, useState, type RefObject } from 'react';
import { ArrowDown, ArrowUp, SlidersHorizontal, X } from 'lucide-react';
import FiltroCatalogo from './FiltroCatalogo';
import Icono from './Icono';
import type { Catalogos, FiltrosFamilias, OrdenFamilias, TipoVenta } from '../types/pos';
import { ORDENES, TIPOS_VENTA, contarFiltros } from '../utils/filtrosProductos';

interface Props {
  filtros: FiltrosFamilias;
  catalogos: Catalogos | null;
  onFijar: <K extends keyof FiltrosFamilias>(campo: K, valor: FiltrosFamilias[K]) => void;
  /** F4: casilla «Solo bajo stock» */
  conBajoStock?: boolean;
  onLimpiar: () => void;
  refPanel: RefObject<HTMLDivElement | null>;
}

/**
 * Estado del panel plegable de filtros. Al cerrarlo, si el foco estaba dentro (o se habia perdido), regresa al
 * buscador para que el lector de codigos siga teniendo donde escribir.
 */
export function usarPanelFiltros(refBusqueda: RefObject<HTMLInputElement | null>) {
  const [abierto, setAbierto] = useState(false);
  const refPanel = useRef<HTMLDivElement>(null);
  const cerrar = () => {
    const foco = document.activeElement;
    const recuperar = foco === document.body || refPanel.current?.contains(foco) || foco?.classList.contains('btn-filtros');
    setAbierto(false);
    if (recuperar) refBusqueda.current?.focus();
  };
  return { abierto, refPanel, cerrar, alternar: () => (abierto ? cerrar() : setAbierto(true)) };
}

/** «Filtros (n)»: despliega el panel; se resalta cuando hay filtros puestos. Con el raton no le quita el foco al buscador. */
export function BotonFiltros({ filtros, abierto, onAlternar }: { filtros: FiltrosFamilias; abierto: boolean; onAlternar: () => void }) {
  const n = contarFiltros(filtros);
  return (
    <button
      type="button"
      className={`btn fijo btn-filtros${n > 0 ? ' activos' : ''}`}
      aria-expanded={abierto}
      title={abierto ? 'Ocultar filtros (Esc)' : 'Mostrar filtros y orden'}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onAlternar}
    >
      <Icono de={SlidersHorizontal} />
      Filtros ({n})
    </button>
  );
}

/** <select> de filtro: el valor vacio es "todos" (null) */
const idONulo = (v: string): number | null => (v === '' ? null : Number(v));

/**
 * Filtros combinables y orden de las listas de producto (F3 y F4): Marca, Departamento y Proveedor con buscador
 * modal de solo consulta, Unidad, Tipo de venta y Ordenar por con boton de direccion.
 */
export default function BarraFiltrosProductos({ filtros, catalogos, onFijar, conBajoStock, onLimpiar, refPanel }: Props) {
  return (
    <div className="panel-filtros" ref={refPanel} role="group" aria-label="Filtros">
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
      {contarFiltros(filtros) > 0 && (
        <button type="button" className="btn limpiar-filtros" onClick={onLimpiar}>
          <Icono de={X} tam={15} />
          Limpiar filtros
        </button>
      )}
    </div>
  );
}

interface EstadoProps {
  mostrados: number;
  coinciden: number;
  total: number;
  onLimpiar: () => void;
  /** false cuando el panel abierto ya ofrece «Limpiar filtros» */
  conBoton?: boolean;
}

/** "Mostrando 12 de 40 productos" + boton Limpiar filtros (se muestra solo con filtros activos). */
export function EstadoFiltros({ mostrados, coinciden, total, onLimpiar, conBoton = true }: EstadoProps) {
  return (
    <div className="estado-filtros">
      <span>
        {mostrados < coinciden
          ? `Mostrando ${mostrados} de ${coinciden} coincidencias · ${total} productos`
          : `Mostrando ${coinciden} de ${total} productos`}
      </span>
      {conBoton && (
        <button className="btn" onClick={onLimpiar}>
          <Icono de={X} />
          Limpiar filtros
        </button>
      )}
    </div>
  );
}
