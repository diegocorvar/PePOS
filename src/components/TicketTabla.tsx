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

/**
 * Indicador discreto de existencia (no bloquea la venta): rojo si ya no hay, ambar si el ticket pide mas
 * de lo registrado. `pedida` = unidades base de ese producto en todo el ticket.
 */
function avisoExistencia(l: LineaTicket, pedida: number): { clase: string; titulo?: string } {
  if (l.existencia === null || (l.existencia > 0 && pedida <= l.existencia)) return { clase: ' tenue' };
  const queda = formatoCantidad(Math.round((l.existencia - pedida) * 1e6) / 1e6 || 0, l.tipoVenta === 'granel');
  return l.existencia <= 0
    ? { clase: ' error-texto', titulo: `Sin existencia registrada (quedará en ${queda})` }
    : { clase: ' aviso-texto', titulo: `Supera la existencia registrada (quedará en ${queda})` };
}

/** Misma disposicion de columnas que Eleventa: Codigo | Descripcion | Precio | Cant. | Importe | Existencia. */
function TicketTabla({ lineas, seleccion, onSeleccionar }: Props) {
  const filaSel = useRef<HTMLTableRowElement>(null);

  useEffect(() => {
    filaSel.current?.scrollIntoView({ block: 'nearest' });
  }, [seleccion, lineas.length]);

  const pedidas = new Map<number, number>();
  for (const l of lineas) pedidas.set(l.productoId, (pedidas.get(l.productoId) ?? 0) + l.cantidad);

  return (
    <div className="tabla-ticket scroll">
      <table className="tabla tabla-fija">
        <colgroup>
          <col className="col-codigo" />
          <col />
          <col className="col-precio" />
          <col className="col-cantidad" />
          <col className="col-total" />
          <col className="col-existencia" />
        </colgroup>
        <thead>
          <tr>
            <th>Código de Barras</th>
            <th>Descripción del Producto</th>
            <th className="num">Precio Venta</th>
            <th className="num">Cant.</th>
            <th className="num col-importe">Importe</th>
            <th className="num">Existencia</th>
          </tr>
        </thead>
        <tbody>
          {lineas.map((l, i) => {
            const aviso = avisoExistencia(l, pedidas.get(l.productoId) ?? l.cantidad);
            return (
            <tr
              key={l.id}
              ref={i === seleccion ? filaSel : undefined}
              className={i === seleccion ? 'sel' : undefined}
              onMouseDown={() => onSeleccionar(i)}
            >
              <td className="tenue codigo">{l.codigo ?? '—'}</td>
              <td className="descripcion" title={l.descripcion}>
                {l.descripcion}
                {l.presentacion && <span className="insignia">{l.presentacion}</span>}
                {l.tipoPrecio === 'promocion' && <span className="insignia promo">PROMO</span>}
                {l.tipoPrecio === 'mayoreo' && <span className="insignia mayoreo">MAYOREO</span>}
              </td>
              <td className="num">{formatoMoneda(precioMostrado(l))}</td>
              <td className="num">{cantidadTexto(l)}</td>
              <td className="num col-importe">{formatoMoneda(l.importeCentavos)}</td>
              <td className={`num${aviso.clase}`} title={aviso.titulo}>
                {l.existencia === null ? '—' : formatoCantidad(l.existencia, l.tipoVenta === 'granel')}
              </td>
            </tr>
            );
          })}
          {lineas.length === 0 && (
            <tr className="fila-vacia">
              <td />
              <td className="vacio" colSpan={4}>
                Escanea un código de barras, o presiona <kbd>F10</kbd> para buscar un producto.
              </td>
              <td className="col-importe" />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export default memo(TicketTabla);
