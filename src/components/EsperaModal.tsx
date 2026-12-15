import { useEffect, useState, type KeyboardEvent } from 'react';
import Modal from './Modal';
import type { TicketEnEspera } from '../types/pos';
import { formatoHora, formatoMoneda } from '../utils/format';
import { mensajeError } from '../utils/ui';

interface Props {
  /** Id del ticket actual (null si no hay venta en curso) */
  ticketActualId: number | null;
  puedeCancelar: boolean;
  /** Pasa a otro ticket abierto; el actual (si tiene productos) queda en espera */
  onCambiar: (destinoId: number) => Promise<void>;
  onCancelarTicket: (ticketId: number) => Promise<void>;
  onCerrar: () => void;
}

/** F5 "Cambiar": elegir entre los tickets abiertos en espera. */
export default function EsperaModal({ ticketActualId, puedeCancelar, onCambiar, onCancelarTicket, onCerrar }: Props) {
  const [lista, setLista] = useState<TicketEnEspera[]>([]);
  const [sel, setSel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const otros = lista.filter((t) => t.id !== ticketActualId);

  const cargar = () =>
    window.posAPI.tickets
      .enEspera()
      .then((l) => {
        setLista(l);
        setSel(0);
      })
      .catch((e) => setError(mensajeError(e)));

  useEffect(() => {
    void cargar();
  }, []);

  const ejecutar = async (destino: number) => {
    if (ocupado) return;
    setOcupado(true);
    try {
      await onCambiar(destino);
    } catch (e) {
      setError(mensajeError(e));
      setOcupado(false);
    }
  };

  const cancelar = async (t: TicketEnEspera) => {
    if (!window.confirm(`¿Cancelar el ticket "${t.alias ?? `#${t.id}`}" por ${formatoMoneda(t.totalCentavos)}?`)) return;
    try {
      await onCancelarTicket(t.id);
      await cargar();
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  const alTeclear = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSel((s) => Math.min(s + 1, otros.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSel((s) => Math.max(s - 1, 0));
    } else if (e.key === 'Enter' && otros[sel]) {
      e.preventDefault();
      void ejecutar(otros[sel].id);
    } else if (e.key === 'Delete' && otros[sel] && puedeCancelar) {
      e.preventDefault();
      void cancelar(otros[sel]);
    }
  };

  return (
    <Modal
      titulo="Cambiar de ticket"
      ayuda={`↑↓ elegir · Enter abrir${puedeCancelar ? ' · Supr cancelar' : ''} · Esc cerrar`}
      onCerrar={onCerrar}
      pie={
        <button className="btn" onClick={onCerrar}>
          Cerrar
        </button>
      }
    >
      {error && <div className="mensaje error">{error}</div>}
      <div
        className="lista-opciones scroll"
        style={{ minHeight: 160, outline: 'none' }}
        tabIndex={0}
        ref={(el) => el?.focus({ preventScroll: true })}
        onKeyDown={alTeclear}
      >
        {otros.length === 0 ? (
          <div className="vacio">No hay otros tickets en espera. Usa F6 para dejar este ticket pendiente.</div>
        ) : (
          <table className="tabla">
            <thead>
              <tr>
                <th>Ticket</th>
                <th>Hora</th>
                <th className="num">Líneas</th>
                <th className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {otros.map((t, i) => (
                <tr
                  key={t.id}
                  className={i === sel ? 'sel' : undefined}
                  onMouseDown={() => setSel(i)}
                  onDoubleClick={() => void ejecutar(t.id)}
                >
                  <td>{t.alias ?? `Ticket ${t.id}`}</td>
                  <td>{formatoHora(t.creadoEn)}</td>
                  <td className="num">{t.lineas}</td>
                  <td className="num">{formatoMoneda(t.totalCentavos)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Modal>
  );
}
