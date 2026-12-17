import { memo, useEffect, useState } from 'react';
import type { ProductoBusqueda } from '../types/pos';
import { formatoMoneda } from '../utils/format';

interface Props {
  onElegir: (producto: ProductoBusqueda) => void;
  /** Cambia cuando la nube trajo catalogo o existencias nuevos: la tira se vuelve a leer en segundo plano */
  version?: number;
}

const CLAVE_VISIBLE = 'pepos.accesoRapido.visible';

/** Recuerda si la tira estaba oculta (preferencia de pantalla, no de negocio). */
function leerVisible(): boolean {
  try {
    return localStorage.getItem(CLAVE_VISIBLE) !== '0';
  } catch {
    return true;
  }
}

/** Tira de productos con es_acceso_rapido = 1 (pan, tortilla, huevo...). Una sola linea; se puede ocultar para ganar alto en la tabla. */
function AccesoRapido({ onElegir, version = 0 }: Props) {
  const [productos, setProductos] = useState<ProductoBusqueda[]>([]);
  const [visible, setVisible] = useState(leerVisible);

  const alternar = () => {
    const nuevo = !visible;
    setVisible(nuevo);
    try {
      localStorage.setItem(CLAVE_VISIBLE, nuevo ? '1' : '0');
    } catch {
      /* sin almacenamiento: la preferencia dura solo esta sesion */
    }
  };

  useEffect(() => {
    let vigente = true;
    window.posAPI.productos
      .accesoRapido()
      .then((p) => vigente && setProductos(p))
      .catch(() => vigente && setProductos([]));
    return () => {
      vigente = false;
    };
  }, [version]);

  if (productos.length === 0) return null;

  return (
    <div className={`rapidos-tira${visible ? '' : ' oculta'}`} aria-label="Acceso rápido">
      <span className="tenue rapidos-titulo">Acceso rápido</span>
      <button
        className="rapidos-toggle"
        tabIndex={-1}
        aria-expanded={visible}
        onMouseDown={(e) => e.preventDefault() /* conserva el foco en el escaner */}
        onClick={alternar}
      >
        {visible ? 'Ocultar' : 'Mostrar'}
      </button>
      {visible && productos.map((p) => (
        <button
          key={p.productoId}
          className="rapido"
          title={p.nombreCompleto}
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
