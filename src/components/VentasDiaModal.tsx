import { useEffect, useRef, useState } from 'react';
import Modal from './Modal';
import CampoNumero from './CampoNumero';
import type { LineaDevolvible, MetodoReembolso, VentaDia } from '../types/pos';
import { formatoCantidad, formatoHora, formatoMoneda, textoACantidad } from '../utils/format';
import { mensajeError } from '../utils/ui';

interface Props {
  puedeDevolver: boolean;
  onCerrar: () => void;
}

const ETIQUETA_METODO: Record<string, string> = {
  efectivo: 'Efectivo',
  tarjeta: 'Tarjeta',
  transferencia: 'Transferencia',
  credito: 'Crédito',
  vales: 'Vales',
};

/** Ventas cobradas hoy: consulta, reimpresion y devoluciones (por linea y cantidad). */
export default function VentasDiaModal({ puedeDevolver, onCerrar }: Props) {
  const [ventas, setVentas] = useState<VentaDia[]>([]);
  const [sel, setSel] = useState(0);
  const [detalle, setDetalle] = useState<{ venta: VentaDia; lineas: LineaDevolvible[] } | null>(null);
  const [cantidades, setCantidades] = useState<Record<number, string>>({});
  const [metodo, setMetodo] = useState<MetodoReembolso>('efectivo');
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const filaSel = useRef<HTMLTableRowElement>(null);

  const cargar = () =>
    window.posAPI.tickets
      .ventasDelDia()
      .then((v) => {
        setVentas(v);
        setSel((s) => Math.min(s, Math.max(0, v.length - 1)));
      })
      .catch((e) => setError(mensajeError(e)));

  useEffect(() => {
    void cargar();
  }, []);

  useEffect(() => {
    filaSel.current?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const abrirDetalle = async (venta: VentaDia) => {
    if (!puedeDevolver) return;
    try {
      const lineas = await window.posAPI.tickets.lineasDevolvibles(venta.ticketId);
      setDetalle({ venta, lineas });
      setCantidades({});
      setMetodo('efectivo');
      setMotivo('');
      setError(null);
      setInfo(null);
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  const reimprimir = async (venta: VentaDia) => {
    setError(null);
    try {
      await window.posAPI.tickets.reimprimir(venta.ticketId);
      setInfo(`Ticket ${venta.folio} reimpreso`);
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  const devolver = async () => {
    if (!detalle || ocupado) return;
    const lineas = detalle.lineas
      .map((l) => ({ lineaId: l.lineaId, cantidad: textoACantidad(cantidades[l.lineaId] ?? '') ?? 0 }))
      .filter((l) => l.cantidad > 0);
    if (lineas.length === 0) return setError('Indica la cantidad a devolver en al menos una línea');
    setOcupado(true);
    try {
      const r = await window.posAPI.tickets.devolver({ ticketId: detalle.venta.ticketId, metodo, motivo, lineas });
      setDetalle(null);
      setInfo(`Devolución registrada: ${formatoMoneda(r.reembolsoCentavos)} (${ETIQUETA_METODO[metodo].toLowerCase()})`);
      setError(null);
      await cargar();
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };

  const reembolsoEstimado = detalle
    ? detalle.lineas.reduce((s, l) => {
        const c = textoACantidad(cantidades[l.lineaId] ?? '') ?? 0;
        return s + (c > 0 ? Math.round((l.importeCentavos * Math.min(c, l.cantidadDisponible)) / l.cantidadVendida) : 0);
      }, 0)
    : 0;

  const alTeclearLista = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSel((s) => Math.min(s + 1, ventas.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSel((s) => Math.max(s - 1, 0));
    } else if (e.key === 'Enter' && ventas[sel]) {
      e.preventDefault();
      void abrirDetalle(ventas[sel]);
    } else if ((e.key === 'r' || e.key === 'R') && ventas[sel]) {
      e.preventDefault();
      void reimprimir(ventas[sel]);
    }
  };

  if (detalle) {
    const { venta, lineas } = detalle;
    return (
      <Modal
        titulo={`Devolución · Ticket ${venta.folio}`}
        ayuda="Captura cuánto devuelve de cada línea · Enter confirmar · Esc regresar"
        onCerrar={() => {
          setDetalle(null);
          setError(null);
        }}
        pie={
          <>
            <button className="btn" onClick={() => setDetalle(null)}>
              Regresar
            </button>
            <button className="btn btn-peligro" disabled={ocupado || reembolsoEstimado <= 0} onClick={() => void devolver()}>
              Devolver {formatoMoneda(reembolsoEstimado)}
            </button>
          </>
        }
      >
        <div className="lista-opciones scroll" style={{ maxHeight: '34vh' }}>
          <table className="tabla">
            <thead>
              <tr>
                <th>Producto</th>
                <th className="num">Vendido</th>
                <th className="num">Disponible</th>
                <th className="num" style={{ width: 120 }}>
                  Devolver
                </th>
              </tr>
            </thead>
            <tbody>
              {lineas.map((l, i) => (
                <tr key={l.lineaId}>
                  <td>{l.descripcion}</td>
                  <td className="num">{formatoCantidad(l.cantidadVendida, l.tipoVenta === 'granel')}</td>
                  <td className="num">{formatoCantidad(l.cantidadDisponible, l.tipoVenta === 'granel')}</td>
                  <td>
                    <CampoNumero
                      autoFocus={i === 0}
                      disabled={l.cantidadDisponible <= 0}
                      className="num"
                      placeholder="0"
                      valor={cantidades[l.lineaId] ?? ''}
                      onValor={(v) => {
                        setCantidades((c) => ({ ...c, [l.lineaId]: v }));
                        setError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void devolver();
                        }
                      }}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="fila">
          <button
            className="btn fijo"
            onClick={() =>
              setCantidades(
                Object.fromEntries(lineas.filter((l) => l.cantidadDisponible > 0).map((l) => [l.lineaId, String(l.cantidadDisponible)])),
              )
            }
          >
            Devolver todo
          </button>
          <select value={metodo} onChange={(e) => setMetodo(e.target.value as MetodoReembolso)}>
            <option value="efectivo">Reembolso en efectivo</option>
            <option value="tarjeta">Reembolso a tarjeta</option>
            <option value="transferencia">Reembolso por transferencia</option>
            {venta.cliente && <option value="credito">Abonar a crédito de {venta.cliente}</option>}
          </select>
        </div>
        <input maxLength={200} placeholder="Motivo (opcional)" value={motivo} onChange={(e) => setMotivo(e.target.value)} />
        {error && <div className="mensaje error">{error}</div>}
      </Modal>
    );
  }

  return (
    <Modal
      titulo="Ventas del día"
      ayuda={`↑↓ elegir · ${puedeDevolver ? 'Enter devolución · ' : ''}R reimprimir · Esc cerrar`}
      onCerrar={onCerrar}
      pie={
        <>
          <button className="btn" disabled={!ventas[sel]} onClick={() => ventas[sel] && void reimprimir(ventas[sel])}>
            <kbd>R</kbd>Reimprimir
          </button>
          {puedeDevolver && (
            <button className="btn btn-peligro" disabled={!ventas[sel]} onClick={() => ventas[sel] && void abrirDetalle(ventas[sel])}>
              <kbd>Enter</kbd>Devolución
            </button>
          )}
          <button className="btn" onClick={onCerrar}>
            Cerrar
          </button>
        </>
      }
    >
      {info && <div className="mensaje info">{info}</div>}
      {error && <div className="mensaje error">{error}</div>}
      <div
        className="lista-opciones scroll"
        style={{ height: '46vh', outline: 'none' }}
        tabIndex={0}
        autoFocus
        ref={(el) => el?.focus({ preventScroll: true })}
        onKeyDown={alTeclearLista}
      >
        {ventas.length === 0 ? (
          <div className="vacio">Todavía no hay ventas hoy</div>
        ) : (
          <table className="tabla">
            <thead>
              <tr>
                <th>Folio</th>
                <th>Hora</th>
                <th>Pago</th>
                <th>Cliente</th>
                <th className="num">Total</th>
                <th className="num">Devuelto</th>
              </tr>
            </thead>
            <tbody>
              {ventas.map((v, i) => (
                <tr
                  key={v.ticketId}
                  ref={i === sel ? filaSel : undefined}
                  className={i === sel ? 'sel' : undefined}
                  onMouseDown={() => setSel(i)}
                  onDoubleClick={() => void abrirDetalle(v)}
                >
                  <td className="num">{v.folio}</td>
                  <td>{formatoHora(v.cerradoEn)}</td>
                  <td>{v.metodos.map((m) => ETIQUETA_METODO[m] ?? m).join(' + ')}</td>
                  <td className="tenue">{v.cliente ?? ''}</td>
                  <td className="num">{formatoMoneda(v.totalCentavos)}</td>
                  <td className={`num${v.devueltoCentavos > 0 ? ' aviso-texto' : ' tenue'}`}>
                    {v.devueltoCentavos > 0 ? formatoMoneda(v.devueltoCentavos) : '—'}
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
