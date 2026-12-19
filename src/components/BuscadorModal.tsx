import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import FiltroCatalogo from './FiltroCatalogo';
import Icono from './Icono';
import Modal from './Modal';
import type { Catalogos, FiltrosFamilias, ProductoBusqueda, ProductoListado } from '../types/pos';
import { FILTROS_INICIALES, TIPOS_VENTA, hayFiltrosActivos, sinFiltros } from '../utils/filtrosProductos';
import { esPorPeso } from '../utils/cantidades';
import { formatoCantidad, formatoMoneda } from '../utils/format';
import { mensajeError } from '../utils/ui';

interface Props {
  textoInicial?: string;
  /** Titulo y verbo de Enter en el pie (por defecto los de F10 en caja) */
  titulo?: string;
  verbo?: string;
  onElegir: (producto: ProductoBusqueda) => void;
  onCerrar: () => void;
}

interface Respuesta {
  /** Consulta que produjo estas filas: si ya no es la actual, Enter no agrega nada */
  clave: string;
  filas: ProductoListado[];
  coinciden: number;
}

const SIN_RESPUESTA: Respuesta = { clave: '', filas: [], coinciden: 0 };

function aBusqueda(p: ProductoListado): ProductoBusqueda {
  return {
    productoId: p.id,
    nombreCompleto: p.nombreCompleto,
    tipoVenta: p.tipoVenta,
    unidadClave: p.unidadClave,
    precioVentaCentavos: p.precioVentaCentavos,
    stock: p.inventarioActual,
    codigoPrincipal: p.codigoPrincipal,
    esAccesoRapido: false,
  };
}

/** Enter sobre un boton o una lista desplegable hace lo suyo, no elige un producto */
const esControl = (e: KeyboardEvent | null) => e?.target instanceof HTMLButtonElement || e?.target instanceof HTMLSelectElement;

/**
 * F10: busqueda por texto y/o filtros sobre los productos activos. ↑/↓/Enter van por el bus de atajos (no por
 * el input), asi responden tenga quien tenga el foco, y un buscador de filtro abierto encima los bloquea solo.
 */
export default function BuscadorModal({ textoInicial = '', titulo = 'Buscar producto', verbo = 'agregar', onElegir, onCerrar }: Props) {
  const [filtros, setFiltros] = useState<FiltrosFamilias>(() => ({ ...FILTROS_INICIALES, texto: textoInicial }));
  const [catalogos, setCatalogos] = useState<Catalogos | null>(null);
  const [respuesta, setRespuesta] = useState<Respuesta>(SIN_RESPUESTA);
  const [sel, setSel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const entrada = useRef<HTMLInputElement>(null);
  const filaSel = useRef<HTMLTableRowElement>(null);
  const consulta = useRef(0);

  const conConsulta = hayFiltrosActivos(filtros);
  const conFiltros = hayFiltrosActivos({ ...filtros, texto: '' });
  const clave = JSON.stringify(filtros);
  const vigente = respuesta.clave === clave;
  const filas = conConsulta ? respuesta.filas : [];
  const elegida = Math.min(sel, filas.length - 1);

  const enfocar = () => entrada.current?.focus();
  const fijar = <K extends keyof FiltrosFamilias>(campo: K, valor: FiltrosFamilias[K]) => {
    setFiltros((f) => ({ ...f, [campo]: valor }));
    enfocar();
  };

  useEffect(() => {
    window.posAPI.productos
      .catalogos()
      .then(setCatalogos)
      .catch((e) => setError(mensajeError(e)));
  }, []);

  // Debounce corto: evita una consulta por tecla en CPU lenta
  useEffect(() => {
    const id = ++consulta.current;
    if (!hayFiltrosActivos(filtros)) {
      setRespuesta(SIN_RESPUESTA);
      return;
    }
    const t = window.setTimeout(() => {
      window.posAPI.productos
        .listar(filtros)
        .then((r) => {
          if (id !== consulta.current) return;
          setRespuesta({ clave: JSON.stringify(filtros), filas: r.productos, coinciden: r.coinciden });
          setSel(0);
          setError(null);
        })
        .catch((e) => {
          if (id === consulta.current) setError(mensajeError(e));
        });
    }, 140);
    return () => window.clearTimeout(t);
  }, [filtros]);

  useEffect(() => {
    filaSel.current?.scrollIntoView({ block: 'nearest' });
  }, [elegida, respuesta]);

  const mover = (delta: number) => (e: KeyboardEvent | null) => {
    if (e?.target instanceof HTMLSelectElement) return false;
    setSel(Math.max(0, Math.min(elegida + delta, filas.length - 1)));
  };

  const atajos = {
    ArrowDown: mover(1),
    ArrowUp: mover(-1),
    Enter: (e: KeyboardEvent | null) => {
      if (esControl(e)) return false;
      if (e?.repeat || !vigente || !filas[elegida]) return;
      onElegir(aBusqueda(filas[elegida]));
    },
  };

  const opcionesUnidad = catalogos?.unidades.map((u) => ({ id: u.id, nombre: `${u.clave} · ${u.nombre}` })) ?? [];

  const pie = (
    <>
      <div className="pie-izquierda buscador-estado">
        {conConsulta && vigente && (
          <span>
            {filas.length < respuesta.coinciden
              ? `Mostrando ${filas.length} de ${respuesta.coinciden} coincidencias`
              : `${respuesta.coinciden} ${respuesta.coinciden === 1 ? 'coincidencia' : 'coincidencias'}`}
          </span>
        )}
        {conFiltros && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              setFiltros((f) => ({ ...sinFiltros(f), texto: f.texto }));
              enfocar();
            }}
          >
            <Icono de={X} />
            Limpiar filtros
          </button>
        )}
      </div>
      <span className="tenue">
        <kbd>↑</kbd>
        <kbd>↓</kbd> elegir · <kbd>Enter</kbd> {verbo} · <kbd>Esc</kbd> cerrar
      </span>
    </>
  );

  return (
    <Modal titulo={titulo} clase="buscador" onCerrar={onCerrar} atajos={atajos} pie={pie}>
      <input
        ref={entrada}
        autoFocus
        aria-label="Buscar producto"
        placeholder="Marca, descripción, presentación o código…"
        maxLength={100}
        value={filtros.texto}
        onChange={(e) => setFiltros((f) => ({ ...f, texto: e.target.value }))}
        onBlur={() => {
          // Un clic en zona muerta del modal no debe dejar el teclado sin destino (con un sub-modal encima no se toca)
          window.setTimeout(() => {
            if (document.activeElement === document.body && document.querySelectorAll('.modal-fondo').length === 1) enfocar();
          }, 0);
        }}
      />
      <div className="buscador-filtros">
        <FiltroCatalogo
          etiqueta="Departamento"
          vacio="todos"
          textoTodas="Todos los departamentos"
          opciones={catalogos?.departamentos ?? []}
          valorId={filtros.departamentoId}
          onCambiar={(id) => fijar('departamentoId', id)}
          onCerrado={enfocar}
        />
        <FiltroCatalogo
          etiqueta="Marca"
          vacio="todas"
          textoTodas="Todas las marcas"
          opciones={catalogos?.marcas ?? []}
          valorId={filtros.marcaId}
          onCambiar={(id) => fijar('marcaId', id)}
          onCerrado={enfocar}
        />
        <FiltroCatalogo
          etiqueta="Proveedor"
          vacio="todos"
          textoTodas="Todos los proveedores"
          opciones={catalogos?.proveedores ?? []}
          valorId={filtros.proveedorId}
          onCambiar={(id) => fijar('proveedorId', id)}
          onCerrado={enfocar}
        />
        <div className="segmentado" role="group" aria-label="Tipo de venta">
          {[{ clave: null, etiqueta: 'Todos' }, ...TIPOS_VENTA].map((t) => (
            <button
              key={t.etiqueta}
              type="button"
              className={`btn${filtros.tipoVenta === t.clave ? ' activa' : ''}`}
              aria-pressed={filtros.tipoVenta === t.clave}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => fijar('tipoVenta', t.clave)}
            >
              {t.etiqueta}
            </button>
          ))}
        </div>
        <FiltroCatalogo
          etiqueta="Unidad"
          vacio="todas"
          textoTodas="Todas las unidades"
          opciones={opcionesUnidad}
          valorId={filtros.unidadId}
          onCambiar={(id) => fijar('unidadId', id)}
          onCerrado={enfocar}
        />
      </div>
      {error && <div className="mensaje error">{error}</div>}
      <div className="lista-opciones scroll">
        {filas.length === 0 ? (
          <div className="vacio">
            {!conConsulta ? 'Escribe o elige un filtro para buscar' : vigente ? 'Sin resultados' : 'Buscando…'}
          </div>
        ) : (
          <table className="tabla">
            <thead>
              <tr>
                <th>Producto</th>
                <th>Código</th>
                <th className="num">Precio</th>
                <th className="num">Existencia</th>
              </tr>
            </thead>
            <tbody>
              {filas.map((p, i) => (
                <tr
                  key={p.id}
                  ref={i === elegida ? filaSel : undefined}
                  className={i === elegida ? 'sel' : undefined}
                  aria-selected={i === elegida}
                  onMouseDown={(e) => {
                    e.preventDefault(); // el foco se queda en el buscador
                    setSel(i);
                  }}
                  onDoubleClick={() => onElegir(aBusqueda(p))}
                >
                  <td>
                    {p.nombreCompleto}
                    {p.tipoVenta !== 'unidad' && <span className="insignia">{p.tipoVenta}</span>}
                  </td>
                  <td className="tenue">{p.codigoPrincipal ?? ''}</td>
                  <td className="num">
                    {formatoMoneda(p.precioVentaCentavos)}
                    {p.tipoVenta === 'granel' ? `/${p.unidadClave}` : ''}
                  </td>
                  {p.tipoVenta === 'paquete' || !p.controlaInventario ? (
                    <td className="num tenue">—</td>
                  ) : (
                    <td
                      className={`num${p.inventarioActual <= 0 ? ' error-texto' : ''}`}
                      title={p.inventarioActual <= 0 ? 'Sin existencia registrada; se puede vender' : undefined}
                    >
                      {formatoCantidad(p.inventarioActual, esPorPeso(p.tipoVenta, p.unidadClave))}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Modal>
  );
}
