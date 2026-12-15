import { memo, useEffect, useState } from 'react';
import type { ProductoBusqueda } from '../types/pos';
import { formatoMoneda } from '../utils/format';

interface Props {
  onElegir: (producto: ProductoBusqueda) => void;
}

/** Tira de productos con es_acceso_rapido = 1 (pan, tortilla, huevo...). Una sola linea, sin ocupar alto extra. */
function AccesoRapido({ onElegir }: Props) {
  const [productos, setProductos] = useState<ProductoBusqueda[]>([]);

  useEffect(() => {
    let vigente = true;
    window.posAPI.productos
      .accesoRapido()
      .then((p) => vigente && setProductos(p))
      .catch(() => vigente && setProductos([]));
    return () => {
      vigente = false;
    };
  }, []);

  if (productos.length === 0) return null;

  return (
    <div className="rapidos-tira" aria-label="Acceso rápido">
      <span className="tenue rapidos-titulo">Acceso rápido</span>
      {productos.map((p) => (
        <button
          key={p.productoId}
          className="rapido"
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault() /* conserva el foco en el escaner */}
          onClick={() => onElegir(p)}
        >
          <span className="nombre">{p.nombreCompleto}</span>
          <span className="precio num">
            {formatoMoneda(p.precioVentaCentavos)}
            {p.tipoVenta === 'granel' ? `/${p.unidadClave}` : ''}
          </span>
        </button>
      ))}
    </div>
  );
}

export default memo(AccesoRapido);
