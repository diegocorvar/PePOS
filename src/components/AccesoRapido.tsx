import { memo, useEffect, useState } from 'react';
import type { ProductoBusqueda } from '../types/pos';
import { formatoMoneda } from '../utils/format';

interface Props {
  onElegir: (producto: ProductoBusqueda) => void;
}

/** Cuadricula de productos con es_acceso_rapido = 1 (pan, tortilla, huevo...). */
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
    <div className="scroll" style={{ flex: 1 }}>
      <h3 style={{ marginBottom: 8 }}>Acceso rápido</h3>
      <div className="rapidos">
        {productos.map((p) => (
          <button
            key={p.productoId}
            className="rapido"
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault() /* conserva el foco en el escaner */}
            onClick={() => onElegir(p)}
          >
            <span className="nombre">{p.nombreCompleto}</span>
            <span className="precio">
              {formatoMoneda(p.precioVentaCentavos)}
              {p.tipoVenta === 'granel' ? ` / ${p.unidadClave}` : ''}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

export default memo(AccesoRapido);
