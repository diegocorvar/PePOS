import { useEffect, useRef, useState } from 'react';
import Modal from './Modal';
import type { ProductoBusqueda } from '../types/pos';
import { formatoCantidad, formatoMoneda } from '../utils/format';
import { mensajeError } from '../utils/ui';

interface Props {
  textoInicial?: string;
  /** Titulo y ayuda del modal (por defecto los de F10 en caja) */
  titulo?: string;
  ayuda?: string;
  onElegir: (producto: ProductoBusqueda) => void;
  onCerrar: () => void;
}

/** F2: busqueda instantanea sobre v_productos_busqueda (marca + descripcion + presentacion). */
export default function BuscadorModal({ textoInicial = '', titulo = 'Buscar producto', ayuda = '↑↓ elegir · Enter agregar · Esc cerrar', onElegir, onCerrar }: Props) {
  const [texto, setTexto] = useState(textoInicial);
  const [resultados, setResultados] = useState<ProductoBusqueda[]>([]);
  const [sel, setSel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const filaSel = useRef<HTMLTableRowElement>(null);
  const consulta = useRef(0);
  // Texto que produjo los resultados: con otro texto en el input, Enter no agrega nada
  const textoResultados = useRef('');

  // Debounce corto: evita una consulta por tecla en CPU lenta
  useEffect(() => {
    const id = ++consulta.current;
    const t = window.setTimeout(() => {
      if (texto.trim() === '') {
        setResultados([]);
        return;
      }
      window.posAPI.productos
        .buscar(texto)
        .then((r) => {
          if (id !== consulta.current) return;
          textoResultados.current = texto;
          setResultados(r);
          setSel(0);
          setError(null);
        })
        .catch((e) => setError(mensajeError(e)));
    }, 140);
    return () => window.clearTimeout(t);
  }, [texto]);

  useEffect(() => {
    filaSel.current?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  // Por el bus de atajos y no por el input: responden aunque el foco haya salido de el
  const atajos = {
    ArrowDown: () => setSel((s) => Math.max(0, Math.min(s + 1, resultados.length - 1))),
    ArrowUp: () => setSel((s) => Math.max(s - 1, 0)),
    Enter: (e: KeyboardEvent | null) => {
      if (e?.repeat || textoResultados.current !== texto || !resultados[sel]) return;
      onElegir(resultados[sel]);
    },
  };

  return (
    <Modal titulo={titulo} ayuda={ayuda} onCerrar={onCerrar} atajos={atajos}>
      <input
        autoFocus
        placeholder="Marca, descripción, presentación o código…"
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
      />
      {error && <div className="mensaje error">{error}</div>}
      <div className="lista-opciones scroll" style={{ height: '46vh' }}>
        {resultados.length === 0 ? (
          <div className="vacio">{texto.trim() ? 'Sin resultados' : 'Escribe para buscar'}</div>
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
              {resultados.map((p, i) => (
                <tr
                  key={p.productoId}
                  ref={i === sel ? filaSel : undefined}
                  className={i === sel ? 'sel' : undefined}
                  onMouseDown={(e) => {
                    e.preventDefault(); // el foco se queda en el buscador
                    setSel(i);
                  }}
                  onDoubleClick={() => onElegir(p)}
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
                  <td className={`num${p.stock <= 0 ? ' error-texto' : ''}`}>
                    {p.tipoVenta === 'paquete' ? '—' : formatoCantidad(p.stock)}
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
