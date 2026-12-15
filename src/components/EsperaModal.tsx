import { useEffect, useState, type KeyboardEvent } from 'react';
import Modal from './Modal';
import type { TicketEnEspera } from '../types/pos';
import { formatoHora, formatoMoneda } from '../utils/format';
import { mensajeError } from '../utils/ui';

interface Props {
  /** Id del ticket actual (null si no hay venta en curso) */
  ticketActualId: number | null;
  ticketActualConLineas: boolean;
  /** Alias que ya tenia la venta actual (si se retomo de espera) */
  aliasActual: string | null;
  puedeCancelar: boolean;
  /** Pone el actual en espera (si tiene lineas) y abre el elegido; null = venta nueva */
  onCambiar: (alias: string, destinoId: number | null) => Promise<void>;
  onCancelarTicket: (ticketId: number) => Promise<void>;
  onCerrar: () => void;
}

/** F4: poner la venta en espera con un alias o cambiar entre tickets abiertos. */
export default function EsperaModal({
  ticketActualId,
  ticketActualConLineas,
  aliasActual,
  puedeCancelar,
  onCambiar,
  onCancelarTicket,
  onCerrar,
}: Props) {
  const [lista, setLista] = useState<TicketEnEspera[]>([]);
  const [alias, setAlias] = useState(aliasActual ?? '');
  const [sel, setSel] = useState(-1);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const otros = lista.filter((t) => t.id !== ticketActualId);

  const cargar = () =>
    window.posAPI.tickets
      .enEspera()
      .then((l) => {
        setLista(l);
        const ajenos = l.filter((t) => t.id !== ticketActualId);
        setAlias((a) => a || `Cliente ${ajenos.length + 1}`);
        setSel(ticketActualConLineas || ajenos.length === 0 ? -1 : 0);
      })
      .catch((e) => setError(mensajeError(e)));

  useEffect(() => {
    void cargar();
  }, []);

  const ejecutar = async (destino: number | null) => {
    if (ocupado) return;
    setOcupado(true);
    try {
      await onCambiar(alias, destino);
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

  return (
    <Modal
      titulo="Tickets en espera"
      ayuda="Enter confirmar · ↑↓ elegir ticket · Supr cancelar · Esc cerrar"
      onCerrar={onCerrar}
      pie={
        <>
          <button className="btn" onClick={onCerrar}>
            Cerrar
          </button>
          {ticketActualConLineas && (
            <button className="btn btn-ok" disabled={ocupado} onClick={() => void ejecutar(null)}>
              Poner en espera y nueva venta
            </button>
          )}
        </>
      }
    >
      {ticketActualConLineas && (
        <label className="campo">
          <span>Nombre para identificar la venta actual</span>
          <input
            autoFocus
            maxLength={40}
            value={alias}
            onChange={(e) => setAlias(e.target.value)}
            onKeyDown={(e) => manejarTeclas(e)}
          />
        </label>
      )}
      {!ticketActualConLineas && (
        // Campo invisible que recibe el teclado cuando no hay alias que capturar
        <input autoFocus readOnly style={{ position: 'absolute', opacity: 0, width: 1, height: 1 }} onKeyDown={(e) => manejarTeclas(e)} />
      )}
      {error && <div className="mensaje error">{error}</div>}
      <div className="lista-opciones scroll" style={{ minHeight: 160 }}>
        {otros.length === 0 ? (
          <div className="vacio">No hay otros tickets en espera</div>
        ) : (
          <table className="tabla">
            <thead>
              <tr>
                <th>Cliente</th>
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

  function manejarTeclas(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSel((s) => Math.min(s + 1, otros.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSel((s) => Math.max(s - 1, ticketActualConLineas ? -1 : 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (sel >= 0 && otros[sel]) void ejecutar(otros[sel].id);
      else if (ticketActualConLineas) void ejecutar(null);
    } else if (e.key === 'Delete' && sel >= 0 && otros[sel] && puedeCancelar) {
      e.preventDefault();
      void cancelar(otros[sel]);
    }
  }
}
