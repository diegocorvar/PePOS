import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import Modal from './Modal';
import CampoNumero from './CampoNumero';
import type { Cliente, CobroResultado, MetodoPago, PagoInput, TicketVista } from '../types/pos';
import { centavosATexto, formatoMoneda, pesosACentavos } from '../utils/format';
import { mensajeError } from '../utils/ui';

interface Props {
  ticket: TicketVista;
  puedeCredito: boolean;
  onCobrado: (resultado: CobroResultado) => void;
  onCerrar: () => void;
}

const METODOS: { clave: MetodoPago; etiqueta: string }[] = [
  { clave: 'efectivo', etiqueta: 'Efectivo' },
  { clave: 'tarjeta', etiqueta: 'Tarjeta' },
  { clave: 'transferencia', etiqueta: 'Transferencia' },
  { clave: 'credito', etiqueta: 'Crédito (fiado)' },
];

const BILLETES = [2000, 5000, 10000, 20000, 50000];

/**
 * F12: cobro con pagos mixtos. El efectivo es lo que ENTREGA el cliente; se
 * aplica solo lo que falta despues de los otros metodos y el resto es cambio.
 * Enter (o F12 otra vez) con todo vacio = pago exacto en efectivo.
 */
export default function CobroModal({ ticket, puedeCredito, onCobrado, onCerrar }: Props) {
  const [valores, setValores] = useState<Record<MetodoPago, string>>({
    efectivo: '',
    tarjeta: '',
    transferencia: '',
    credito: '',
  });
  const [referencia, setReferencia] = useState('');
  const [cliente, setCliente] = useState<Cliente | null>(null);
  const [busqueda, setBusqueda] = useState('');
  const [clientes, setClientes] = useState<Cliente[]>([]);
  const [selCliente, setSelCliente] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const campos = useRef<(HTMLInputElement | null)[]>([]);

  const total = ticket.totales.totalCentavos;
  const parse = (m: MetodoPago) => (valores[m].trim() === '' ? 0 : pesosACentavos(valores[m]));
  const montos = Object.fromEntries(METODOS.map((m) => [m.clave, parse(m.clave)])) as Record<MetodoPago, number | null>;
  const invalido = METODOS.some((m) => montos[m.clave] === null);
  const tarjeta = montos.tarjeta ?? 0;
  const transferencia = montos.transferencia ?? 0;
  const credito = montos.credito ?? 0;
  const recibido = montos.efectivo ?? 0;
  const noEfectivo = tarjeta + transferencia + credito;
  const restante = Math.max(0, total - noEfectivo);
  const efectivoAplicado = Math.min(recibido, restante);
  const falta = total - noEfectivo - efectivoAplicado;
  const cambio = recibido - efectivoAplicado;
  const todoVacio = METODOS.every((m) => valores[m.clave].trim() === '');
  const mostrarClientes = puedeCredito && (credito > 0 || cliente !== null || valores.credito !== '');

  // Busqueda de clientes (solo si hay credito)
  useEffect(() => {
    if (!mostrarClientes) return;
    const t = window.setTimeout(() => {
      window.posAPI.clientes
        .buscar(busqueda)
        .then((r) => {
          setClientes(r.filter((c) => c.activo).slice(0, 6));
          setSelCliente(0);
        })
        .catch((e) => setError(mensajeError(e)));
    }, 150);
    return () => window.clearTimeout(t);
  }, [busqueda, mostrarClientes]);

  const motivoInvalido = (): string | null => {
    if (todoVacio) return null;
    if (invalido) return 'Hay un importe con formato inválido';
    if (noEfectivo > total) return 'Tarjeta, transferencia y crédito no pueden exceder el total';
    if (falta > 0) return `Falta por cubrir ${formatoMoneda(falta)}`;
    if (credito > 0 && !cliente) return 'Selecciona el cliente para el crédito';
    return null;
  };

  const cobrar = async () => {
    if (enviando) return;
    const motivo = motivoInvalido();
    if (motivo) {
      setError(motivo);
      return;
    }
    const pagos: PagoInput[] = [];
    if (todoVacio) {
      pagos.push({ metodo: 'efectivo', montoCentavos: total, recibidoCentavos: total });
    } else {
      if (efectivoAplicado > 0) pagos.push({ metodo: 'efectivo', montoCentavos: efectivoAplicado, recibidoCentavos: recibido });
      if (tarjeta > 0) pagos.push({ metodo: 'tarjeta', montoCentavos: tarjeta, referencia: referencia || undefined });
      if (transferencia > 0) pagos.push({ metodo: 'transferencia', montoCentavos: transferencia, referencia: referencia || undefined });
      if (credito > 0) pagos.push({ metodo: 'credito', montoCentavos: credito });
    }
    setEnviando(true);
    setError(null);
    try {
      const r = await window.posAPI.tickets.cobrar({ ticketId: ticket.id, pagos, clienteId: cliente?.id ?? null });
      onCobrado(r);
    } catch (e) {
      setError(mensajeError(e));
      setEnviando(false);
    }
  };

  const navegar = (e: KeyboardEvent<HTMLInputElement>, indice: number) => {
    const n = metodosVisibles.length;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      campos.current[(indice + 1) % n]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      campos.current[(indice - 1 + n) % n]?.focus();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      void cobrar();
    }
  };

  const fijar = (m: MetodoPago, v: string) => {
    setValores((prev) => ({ ...prev, [m]: v }));
    setError(null);
  };

  const metodosVisibles = METODOS.filter((m) => m.clave !== 'credito' || puedeCredito);

  return (
    <Modal
      titulo="Cobrar"
      ayuda="↑↓ cambiar campo · Enter o F12 cobrar · Esc regresar"
      onCerrar={onCerrar}
      atajos={{ F12: () => void cobrar() }}
      pie={
        <>
          <button className="btn" onClick={onCerrar}>
            Regresar
          </button>
          <button className="btn btn-ok cobro btn-grande" disabled={enviando} onClick={() => void cobrar()}>
            {enviando ? 'Cobrando…' : todoVacio ? 'Cobrar exacto en efectivo' : 'Cobrar'}
          </button>
        </>
      }
    >
      <div className="cobro-total">
        <span className="tenue">
          Total a pagar · {ticket.lineas.length} línea(s)
        </span>
        <span className="monto">{formatoMoneda(total)}</span>
      </div>

      {metodosVisibles.map((m, i) => (
        <div className="pago-fila" key={m.clave}>
          <label htmlFor={`pago-${m.clave}`}>{m.clave === 'efectivo' ? 'Efectivo recibido' : m.etiqueta}</label>
          <CampoNumero
            id={`pago-${m.clave}`}
            ref={(el) => {
              campos.current[i] = el;
            }}
            autoFocus={i === 0}
            placeholder="$0.00"
            valor={valores[m.clave]}
            onValor={(v) => fijar(m.clave, v)}
            onKeyDown={(e) => navegar(e, i)}
          />
        </div>
      ))}

      <div className="billetes">
        {BILLETES.map((b) => (
          <button key={b} className="btn" tabIndex={-1} onClick={() => fijar('efectivo', centavosATexto(b))}>
            {formatoMoneda(b)}
          </button>
        ))}
        <button className="btn" tabIndex={-1} onClick={() => fijar('efectivo', centavosATexto(restante))}>
          Exacto
        </button>
      </div>

      {(tarjeta > 0 || transferencia > 0) && (
        <label className="campo">
          <span>Referencia (últimos 4 dígitos / folio de transferencia)</span>
          <input maxLength={30} value={referencia} onChange={(e) => setReferencia(e.target.value)} />
        </label>
      )}

      {mostrarClientes && (
        <div className="seccion">
          {cliente ? (
            <div className="mensaje fila">
              <span>
                Cliente: <strong>{cliente.nombre}</strong> · Saldo {formatoMoneda(cliente.saldoCentavos)}
                {cliente.limiteCreditoCentavos > 0 && ` · Límite ${formatoMoneda(cliente.limiteCreditoCentavos)}`}
              </span>
              <button className="btn fijo" onClick={() => setCliente(null)}>
                Cambiar
              </button>
            </div>
          ) : (
            <>
              <input
                placeholder="Buscar cliente para el crédito…"
                value={busqueda}
                onChange={(e) => setBusqueda(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setSelCliente((s) => Math.min(s + 1, clientes.length - 1));
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setSelCliente((s) => Math.max(s - 1, 0));
                  } else if (e.key === 'Enter' && clientes[selCliente]) {
                    e.preventDefault();
                    setCliente(clientes[selCliente]);
                  }
                }}
              />
              <table className="tabla">
                <tbody>
                  {clientes.map((c, i) => (
                    <tr key={c.id} className={i === selCliente ? 'sel' : undefined} onMouseDown={() => setCliente(c)}>
                      <td>{c.nombre}</td>
                      <td className="tenue">{c.telefono ?? ''}</td>
                      <td className="num">Saldo {formatoMoneda(c.saldoCentavos)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      )}

      <div className="cobro-resumen">
        <div className="caja-dato">
          <div className="etiqueta">{falta > 0 ? 'Falta' : 'Pagado'}</div>
          <div className={`valor${falta > 0 ? ' aviso-texto' : ''}`}>
            {formatoMoneda(falta > 0 ? falta : todoVacio ? total : noEfectivo + efectivoAplicado)}
          </div>
        </div>
        <div className="caja-dato">
          <div className="etiqueta">Cambio</div>
          <div className="valor ok-texto">{formatoMoneda(Math.max(0, cambio))}</div>
        </div>
      </div>

      {error && <div className="mensaje error">{error}</div>}
    </Modal>
  );
}
