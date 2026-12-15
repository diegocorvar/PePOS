import { memo, useEffect, useRef } from 'react';
import type { LineaTicket } from '../types/pos';
import { formatoCantidad, formatoMoneda } from '../utils/format';

interface Props {
  lineas: LineaTicket[];
  seleccion: number;
  onSeleccionar: (indice: number) => void;
}

function cantidadTexto(l: LineaTicket): string {
  if (l.tipoVenta === 'granel') return `${formatoCantidad(l.cantidad, true)} ${l.unidadClave}`;
  if (l.factor !== 1) return `${formatoCantidad(l.cantidad / l.factor)} × ${l.factor}`;
  return formatoCantidad(l.cantidad);
}

/** Precio por presentacion escaneada (ej. la caja completa), no por unidad base. */
function precioMostrado(l: LineaTicket): number {
  return l.factor !== 1 ? Math.round(l.importeCentavos / (l.cantidad / l.factor)) : l.precioUnitarioCentavos;
}

function TicketTabla({ lineas, seleccion, onSeleccionar }: Props) {
  const filaSel = useRef<HTMLTableRowElement>(null);

  useEffect(() => {
    filaSel.current?.scrollIntoView({ block: 'nearest' });
  }, [seleccion, lineas.length]);

  if (lineas.length === 0) {
    return (
      <div className="tabla-ticket">
        <div className="vacio">Escanea un código de barras o presiona F2 para buscar un producto.</div>
      </div>
    );
  }

  return (
    <div className="tabla-ticket scroll">
      <table className="tabla">
        <thead>
          <tr>
            <th style={{ width: 44 }}>#</th>
            <th>Descripción</th>
            <th className="num" style={{ width: 130 }}>Cantidad</th>
            <th className="num" style={{ width: 120 }}>Precio</th>
            <th className="num" style={{ width: 140 }}>Importe</th>
          </tr>
        </thead>
        <tbody>
          {lineas.map((l, i) => (
            <tr
              key={l.id}
              ref={i === seleccion ? filaSel : undefined}
              className={i === seleccion ? 'sel' : undefined}
              onMouseDown={() => onSeleccionar(i)}
            >
              <td className="tenue">{i + 1}</td>
              <td>
                {l.descripcion}
                {l.presentacion && <span className="insignia">{l.presentacion}</span>}
                {l.tipoPrecio === 'promocion' && <span className="insignia promo">Promoción</span>}
                {l.tipoPrecio === 'mayoreo' && <span className="insignia mayoreo">Mayoreo</span>}
              </td>
              <td className="num">{cantidadTexto(l)}</td>
              <td className="num">{formatoMoneda(precioMostrado(l))}</td>
              <td className="num">{formatoMoneda(l.importeCentavos)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default memo(TicketTabla);
