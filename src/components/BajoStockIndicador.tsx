import { useCallback, useEffect, useRef, useState } from 'react';
import { PackageMinus } from 'lucide-react';
import Icono from './Icono';
import { usarDatosSync } from '../utils/datosSync';

interface Props {
  onAbrir: () => void;
}

/**
 * «Bajo stock: N» en la barra superior. Sin sondeo: se cuenta al abrir, cuando main avisa que algo pudo mover
 * existencias o minimos en esta PC (venta, cancelacion, devolucion, ajuste, ficha) y cuando la nube baja existencias o
 * catalogo. Nunca toma el foco (el lector sigue escribiendo en Ventas).
 */
export default function BajoStockIndicador({ onAbrir }: Props) {
  const [total, setTotal] = useState<number | null>(null);
  const turno = useRef(0);

  const contar = useCallback(() => {
    const id = ++turno.current;
    window.posAPI.productos
      .contarBajoStock()
      .then((n) => id === turno.current && setTotal(n))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    contar();
    return window.posAPI.productos.suscribirCambios(contar);
  }, [contar]);
  usarDatosSync(['existencias', 'catalogo'], contar);

  if (total === null) return null;
  const hay = total > 0;
  const texto = `${total} ${total === 1 ? 'producto' : 'productos'} en su mínimo o por debajo`;
  return (
    <button
      className={`btn btn-barra btn-bajo-stock${hay ? ' hay' : ''}`}
      tabIndex={-1}
      title={`${texto} · clic para verlos en Inventario`}
      aria-label={`Bajo stock: ${texto}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onAbrir}
    >
      <Icono de={PackageMinus} />
      <span className="texto-bajo-stock">Bajo stock:</span>
      <strong>{total}</strong>
    </button>
  );
}
