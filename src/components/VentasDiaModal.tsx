import { useEffect, useRef, useState } from 'react';
import Modal from './Modal';
import DevolucionModal, { ETIQUETA_METODO } from './ventas/DevolucionModal';
import type { LineaDevolvible, VentaDia } from '../types/pos';
import { formatoHora, formatoMoneda } from '../utils/format';
import { mensajeError } from '../utils/ui';

interface Props {
  puedeDevolver: boolean;
  onCerrar: () => void;
}

/** Ventas cobradas hoy: consulta, reimpresion y devoluciones (por linea y cantidad). */
export default function VentasDiaModal({ puedeDevolver, onCerrar }: Props) {
  const [ventas, setVentas] = useState<VentaDia[]>([]);
  const [sel, setSel] = useState(0);
  const [detalle, setDetalle] = useState<{ venta: VentaDia; lineas: LineaDevolvible[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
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
      <DevolucionModal
        ticketId={venta.ticketId}
        folio={venta.folio}
        cliente={venta.cliente}
        lineas={lineas}
        onCerrar={() => {
          setDetalle(null);
          setError(null);
        }}
        onRegistrada={(r, metodo) => {
          setDetalle(null);
          setInfo(`Devolución registrada: ${formatoMoneda(r.reembolsoCentavos)} (${ETIQUETA_METODO[metodo].toLowerCase()})`);
          setError(null);
          void cargar();
        }}
      />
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
