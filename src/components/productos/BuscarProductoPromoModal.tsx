import { useEffect, useRef, useState } from 'react';
import Modal from '../Modal';
import type { ProductoBusqueda } from '../../types/pos';
import { formatoMoneda } from '../../utils/format';
import { mensajeError } from '../../utils/ui';

interface Props {
  textoInicial?: string;
  onElegir: (p: ProductoBusqueda) => void;
  onCerrar: () => void;
}

/**
 * Buscador ligero de producto para las promociones: texto o codigo (el lector escribe y manda Enter) sobre
 * `productos:buscar`, que pone primero la coincidencia exacta de codigo. ↑/↓/Enter por el bus del Modal y Esc cierra.
 * No escucha la sincronizacion: una recarga en segundo plano no mueve la seleccion mientras se elige.
 */
export default function BuscarProductoPromoModal({ textoInicial = '', onElegir, onCerrar }: Props) {
  const [texto, setTexto] = useState(textoInicial);
  const [resultado, setResultado] = useState<{ texto: string; filas: ProductoBusqueda[] }>({ texto: '', filas: [] });
  const [sel, setSel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const consulta = useRef(0);
  const entrada = useRef<HTMLInputElement>(null);
  const filaSel = useRef<HTMLTableRowElement>(null);

  const limpio = texto.trim();
  const vigente = resultado.texto === limpio;
  const filas = vigente ? resultado.filas : [];
  const elegida = Math.min(sel, filas.length - 1);

  const buscar = (t: string) => {
    const id = ++consulta.current;
    return window.posAPI.productos.buscar(t).then((r) => {
      if (id === consulta.current) {
        setResultado({ texto: t, filas: r });
        setSel(0);
        setError(null);
      }
      return r;
    });
  };

  // Debounce corto: una consulta por pausa, no por tecla (CPU lenta)
  useEffect(() => {
    if (limpio === '') {
      ++consulta.current;
      setResultado({ texto: '', filas: [] });
      return;
    }
    const t = window.setTimeout(() => {
      buscar(limpio).catch((e) => setError(mensajeError(e)));
    }, 140);
    return () => window.clearTimeout(t);
  }, [limpio]);

  useEffect(() => {
    filaSel.current?.scrollIntoView({ block: 'nearest' });
  }, [elegida, resultado]);

  const mover = (delta: number) => () => {
    if (filas.length > 0) setSel(Math.max(0, Math.min(elegida + delta, filas.length - 1)));
  };

  const atajos = {
    ArrowDown: mover(1),
    ArrowUp: mover(-1),
    Enter: (e: KeyboardEvent | null) => {
      if (e?.repeat || limpio === '') return;
      if (vigente) {
        if (filas[elegida]) onElegir(filas[elegida]);
        return;
      }
      // El lector manda Enter antes de que venza la espera: se busca ya y se toma la primera (codigo exacto primero)
      buscar(limpio)
        .then((r) => r[0] && onElegir(r[0]))
        .catch((err) => setError(mensajeError(err)));
    },
  };

  return (
    <Modal
      titulo="Elegir producto"
      clase="buscador buscador-promo"
      onCerrar={onCerrar}
      atajos={atajos}
      pie={
        <span className="tenue">
          <kbd>↑</kbd>
          <kbd>↓</kbd> elegir · <kbd>Enter</kbd> usar · <kbd>Esc</kbd> cerrar
        </span>
      }
    >
      <input
        ref={entrada}
        autoFocus
        aria-label="Buscar producto"
        placeholder="Escanea el código o escribe marca, descripción o presentación…"
        maxLength={100}
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
      />
      {error && <div className="mensaje error">{error}</div>}
      <div className="lista-opciones scroll">
        {filas.length === 0 ? (
          <div className="vacio">{limpio === '' ? 'Escribe o escanea para buscar' : vigente ? 'Sin resultados' : 'Buscando…'}</div>
        ) : (
          <table className="tabla">
            <thead>
              <tr>
                <th>Producto</th>
                <th>Código</th>
                <th className="num">Precio</th>
              </tr>
            </thead>
            <tbody>
              {filas.map((p, i) => (
                <tr
                  key={p.productoId}
                  ref={i === elegida ? filaSel : undefined}
                  className={i === elegida ? 'sel' : undefined}
                  aria-selected={i === elegida}
                  onMouseDown={(e) => {
                    e.preventDefault(); // el foco se queda en el buscador
                    setSel(i);
                  }}
                  onDoubleClick={() => onElegir(p)}
                >
                  <td>{p.nombreCompleto}</td>
                  <td className="tenue">{p.codigoPrincipal ?? ''}</td>
                  <td className="num">
                    {formatoMoneda(p.precioVentaCentavos)}
                    {p.tipoVenta === 'granel' ? `/${p.unidadClave}` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Modal>
  );
}
