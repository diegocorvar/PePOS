import { ETIQUETA_METODO } from './DevolucionModal';
import type { DetalleVenta, LineaVenta, VentaDia } from '../../types/pos';
import { formatoCantidad, formatoFechaHora, formatoFolio, formatoMoneda } from '../../utils/format';

/** Insignia de estado, igual en la lista y en la ficha. null: venta sin novedades. */
export function insigniaVenta(v: Pick<VentaDia, 'estado' | 'devolucion'>): { clase: string; texto: string } | null {
  if (v.estado === 'cancelado') return { clase: 'cancelado', texto: 'Cancelado' };
  if (v.devolucion === 'total') return { clase: 'devuelto', texto: 'Devuelto' };
  if (v.devolucion === 'parcial') return { clase: 'parcial', texto: 'Dev. parcial' };
  return null;
}

/** Lo devuelto y lo que queda, en unidades base (una caja de 24 se devuelve por pieza). */
function textoDevuelto(l: LineaVenta): string {
  const unidad = l.factor !== 1 ? ` ${l.unidadClave.toLowerCase()}` : '';
  return `Devuelto: ${formatoCantidad(l.cantidadDevuelta, l.porPeso)}${unidad} · Restante: ${formatoCantidad(l.cantidadDisponible, l.porPeso)}${unidad}`;
}

/** Vista previa completa de una venta: lo que llevó, cómo pagó y lo que ya devolvió. */
export default function DetalleTicket({ detalle: d }: { detalle: DetalleVenta }) {
  const algo = d.lineas.some((l) => l.cantidadDevuelta > 0);
  const devolucion = algo && d.lineas.every((l) => l.cantidadDisponible <= 0) ? 'total' : algo ? 'parcial' : 'ninguna';
  const insignia = insigniaVenta({ estado: d.estado, devolucion }) ?? { clase: 'mayoreo', texto: 'Cobrado' };
  return (
    <article className="ticket-ficha">
      <header className="ficha-venta-cabecera">
        <h3>{d.folio === null ? 'Sin folio' : `Folio ${formatoFolio(d.serie, d.folio)}`}</h3>
        <span className={`insignia ${insignia.clase}`}>{insignia.texto}</span>
        <span className="ficha-venta-fecha">{formatoFechaHora(d.fecha)}</span>
      </header>
      <dl className="ficha-venta-datos">
        <div>
          <dt>Cajero:</dt>
          <dd>{d.cajero}</dd>
        </div>
        <div>
          <dt>Turno:</dt>
          <dd className="num">{d.turnoId}</dd>
        </div>
        {d.cliente && (
          <div>
            <dt>Cliente:</dt>
            <dd>{d.cliente}</dd>
          </div>
        )}
        {d.motivoCancelacion && (
          <div>
            <dt>Motivo de cancelación:</dt>
            <dd>{d.motivoCancelacion}</dd>
          </div>
        )}
      </dl>

      <table className="tabla">
        <thead>
          <tr>
            <th>Producto</th>
            <th className="num">Cant.</th>
            <th className="num">P. Unit.</th>
            <th className="num">Importe</th>
          </tr>
        </thead>
        <tbody>
          {d.lineas.map((l) => (
            <tr key={l.lineaId}>
              <td>
                {l.descripcion}
                <div className="sub">
                  {l.comun && <span className="insignia">Art. común</span>}
                  {l.tipoPrecio === 'mayoreo' && <span className="insignia mayoreo">Mayoreo</span>}
                  {l.tipoPrecio === 'promocion' && <span className="insignia promo">Promoción</span>}
                  {l.codigo}
                  {l.descuentoCentavos > 0 && ` · Desc. ${formatoMoneda(l.descuentoCentavos)}`}
                </div>
                {l.cantidadDevuelta > 0 && <span className="linea-devuelta">{textoDevuelto(l)}</span>}
              </td>
              <td className="num">
                {formatoCantidad(l.cantidad, l.porPeso)}
                {l.porPeso && ` ${l.unidadClave.toLowerCase()}`}
              </td>
              <td className="num">{formatoMoneda(l.precioCentavos)}</td>
              <td className="num">{formatoMoneda(l.importeCentavos)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="ticket-totales">
        <div>
          <span>Subtotal</span>
          <span>{formatoMoneda(d.subtotalCentavos)}</span>
        </div>
        {d.impuestos.map((i) => (
          <div key={i.nombre}>
            <span>{i.nombre}</span>
            <span>{formatoMoneda(i.montoCentavos)}</span>
          </div>
        ))}
        <div className="total">
          <span>Total</span>
          <span>{formatoMoneda(d.totalCentavos)}</span>
        </div>
        {d.descuentoCentavos > 0 && (
          <div className="menor">
            <span>Descuento ya incluido</span>
            <span>{formatoMoneda(d.descuentoCentavos)}</span>
          </div>
        )}
        {d.pagos.map((p) => (
          <div key={p.metodo}>
            <span>
              {ETIQUETA_METODO[p.metodo] ?? p.metodo}
              {p.referencia && <span className="tenue"> · {p.referencia}</span>}
            </span>
            <span>{formatoMoneda(p.montoCentavos)}</span>
          </div>
        ))}
        {d.pagos.map(
          (p) =>
            p.recibidoCentavos !== null && (
              <div key={`recibido-${p.metodo}`} className="menor">
                <span>Recibido</span>
                <span>{formatoMoneda(p.recibidoCentavos)}</span>
              </div>
            ),
        )}
        {d.pagos.some((p) => p.metodo === 'efectivo') && (
          <div>
            <span>Cambio</span>
            <span>{formatoMoneda(d.cambioCentavos)}</span>
          </div>
        )}
      </div>

      {d.devoluciones.length > 0 && (
        <section className="ticket-devoluciones">
          <h4>Devoluciones realizadas</h4>
          {d.devoluciones.map((dv) => (
            <div key={dv.id} className="devolucion">
              <div>
                <strong>
                  {formatoFechaHora(dv.fecha)} · {dv.usuario}
                </strong>
                <strong>−{formatoMoneda(dv.totalCentavos)}</strong>
              </div>
              <div className="menor">
                <span>
                  Reembolso: {ETIQUETA_METODO[dv.metodo]}
                  {dv.motivo && ` · Motivo: ${dv.motivo}`}
                </span>
              </div>
              <ul>
                {dv.lineas.map((l, i) => (
                  <li key={i}>
                    <span>
                      {formatoCantidad(l.cantidad, l.porPeso)} × {l.descripcion}
                    </span>
                    <span>{formatoMoneda(l.montoCentavos)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}
    </article>
  );
}
