import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Printer, X } from 'lucide-react';
import Modal from './Modal';
import Icono from './Icono';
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

/** Pagos electronicos y fiado: van en una sola fila; el efectivo tiene su propio bloque */
const METODOS_SECUNDARIOS = METODOS.filter((m) => m.clave !== 'efectivo');

/**
 * F12: cobro con pagos mixtos. El efectivo es lo que ENTREGA el cliente; se
 * aplica solo lo que falta despues de los otros metodos y el resto es cambio.
 * Como en Eleventa: F1 cobra e imprime, F2 cobra sin imprimir (igual que
 * Enter o F12, para no gastar papel por accidente). Con todo vacio = pago
 * exacto en efectivo. Mientras esta abierto, F1/F2 no cambian de modulo.
 */
export default function CobroModal({ ticket, puedeCredito, onCobrado, onCerrar }: Props) {
  // Mientras se cobra, la sincronizacion en segundo plano espera (no compite con la venta)
  useEffect(() => {
    window.posAPI.sync.pausarCobro(true).catch(() => undefined);
    return () => void window.posAPI.sync.pausarCobro(false).catch(() => undefined);
  }, []);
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
  // Guarda inmediata: dos teclas seguidas llegan antes de que React vuelva a pintar
  const enCurso = useRef(false);
  const avisoError = useRef<HTMLDivElement>(null);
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
  // Indicadores: sin captura se cobra exacto en efectivo, asi que todo queda cubierto
  const pagado = todoVacio ? total : recibido + noEfectivo;
  const faltaVista = todoVacio ? 0 : Math.max(0, falta);
  const cambioVista = Math.max(0, cambio);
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

  const cobrar = async (imprimir: boolean) => {
    if (enCurso.current) return;
    const motivo = motivoInvalido();
    if (motivo) {
      setError(motivo);
      avisoError.current?.scrollIntoView({ block: 'nearest' });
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
    enCurso.current = true;
    setEnviando(true);
    setError(null);
    try {
      const r = await window.posAPI.tickets.cobrar({ ticketId: ticket.id, pagos, clienteId: cliente?.id ?? null, imprimir });
      onCobrado(r);
    } catch (e) {
      setError(mensajeError(e));
      enCurso.current = false;
      setEnviando(false);
    }
  };

  /** Con el cobro en curso no se puede regresar: la venta ya va camino a la base */
  const cerrar = () => {
    if (!enCurso.current) onCerrar();
  };

  /** Enter cobra desde cualquier campo; en un boton o en el buscador de clientes conserva su funcion. */
  const enterCobra = (e: globalThis.KeyboardEvent | null): void | false => {
    const destino = e?.target;
    if (destino instanceof HTMLButtonElement || (destino instanceof HTMLInputElement && destino.dataset.enter === 'propio')) return false;
    void cobrar(false);
  };

  /** Los botones tactiles no roban el foco: Enter sigue cobrando despues de un clic. */
  const sinFoco = (e: MouseEvent) => e.preventDefault();

  const navegar = (e: KeyboardEvent<HTMLInputElement>, indice: number) => {
    const n = metodosVisibles.length;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      campos.current[(indice + 1) % n]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      campos.current[(indice - 1 + n) % n]?.focus();
    }
  };

  const fijar = (m: MetodoPago, v: string) => {
    setValores((prev) => ({ ...prev, [m]: v }));
    setError(null);
  };

  const metodosVisibles = METODOS.filter((m) => m.clave !== 'credito' || puedeCredito);
  const secundarios = METODOS_SECUNDARIOS.filter((m) => m.clave !== 'credito' || puedeCredito);

  /** Lo que aun falta por cubrir, sin contar lo ya capturado en este metodo (el efectivo recibido si cuenta). */
  const faltaSinMetodo = (m: MetodoPago): number => {
    const porCubrir = Math.max(0, total - (noEfectivo - (montos[m] ?? 0)));
    return porCubrir - Math.min(recibido, porCubrir);
  };

  const completarResto = (m: MetodoPago) => {
    const resto = faltaSinMetodo(m);
    fijar(m, resto > 0 ? centavosATexto(resto) : '');
    campos.current[metodosVisibles.findIndex((x) => x.clave === m)]?.focus();
  };

  const limpiarEfectivo = () => {
    fijar('efectivo', '');
    campos.current[0]?.focus();
  };

  return (
    <Modal
      titulo="Cobrar"
      ayuda="↑↓ cambiar campo · F1 cobrar e imprimir · F2 cobrar · Enter cobrar · Esc regresar"
      onCerrar={cerrar}
      // F1 y F2 se consumen aqui: el modal es el nivel superior del bus y no llegan a la barra de modulos
      atajos={{ F1: () => void cobrar(true), F2: () => void cobrar(false), F12: () => void cobrar(false), Enter: enterCobra }}
      pie={
        <>
          <button className="btn btn-grande" disabled={enviando} onMouseDown={sinFoco} onClick={cerrar}>
            <kbd>Esc</kbd>Regresar
          </button>
          <button className="btn btn-grande" disabled={enviando} onMouseDown={sinFoco} onClick={() => void cobrar(true)}>
            <Icono de={Printer} />
            <kbd>F1</kbd>Cobrar e imprimir
          </button>
          <button className="btn btn-ok cobro btn-grande" disabled={enviando} onMouseDown={sinFoco} onClick={() => void cobrar(false)}>
            <kbd>F2</kbd>
            {enviando ? 'Cobrando…' : 'Cobrar'}
          </button>
        </>
      }
    >
      <div className="cobro-cabecera">
        <div className="cobro-dato total">
          <span className="etiqueta">Total a pagar · {ticket.lineas.length} línea(s)</span>
          <span className="valor">{formatoMoneda(total)}</span>
        </div>
        <div className="cobro-dato">
          <span className="etiqueta">Pagado / recibido</span>
          <span className="valor">{formatoMoneda(pagado)}</span>
        </div>
        <div className={`cobro-dato${faltaVista > 0 ? ' falta' : ' neutro'}`}>
          <span className="etiqueta">Falta por cubrir</span>
          <span className="valor">{formatoMoneda(faltaVista)}</span>
        </div>
        <div className={`cobro-dato${cambioVista > 0 ? ' cambio' : ' neutro'}`}>
          <span className="etiqueta">Cambio a entregar</span>
          <span className="valor">{formatoMoneda(cambioVista)}</span>
        </div>
      </div>

      <div className="cobro-efectivo">
        <label htmlFor="pago-efectivo">Efectivo recibido</label>
        <CampoNumero
          id="pago-efectivo"
          ref={(el) => {
            campos.current[0] = el;
          }}
          autoFocus
          placeholder="$0.00"
          valor={valores.efectivo}
          onValor={(v) => fijar('efectivo', v)}
          onKeyDown={(e) => navegar(e, 0)}
        />
        <button className="btn" tabIndex={-1} title="Limpiar efectivo" aria-label="Limpiar efectivo" onMouseDown={sinFoco} onClick={limpiarEfectivo}>
          <Icono de={X} />
        </button>
      </div>

      <div className="billetes">
        <button className="btn" tabIndex={-1} onMouseDown={sinFoco} onClick={() => fijar('efectivo', centavosATexto(restante))}>
          Exacto
        </button>
        {BILLETES.map((b) => (
          <button key={b} className="btn" tabIndex={-1} onMouseDown={sinFoco} onClick={() => fijar('efectivo', centavosATexto(b))}>
            {formatoMoneda(b)}
          </button>
        ))}
      </div>

      <div className="cobro-metodos" style={{ gridTemplateColumns: `repeat(${secundarios.length}, minmax(0, 1fr))` }}>
        {secundarios.map((m) => {
          const i = metodosVisibles.findIndex((x) => x.clave === m.clave);
          return (
            <div className="metodo-pago" key={m.clave}>
              <label htmlFor={`pago-${m.clave}`}>{m.etiqueta}</label>
              <div className="entrada">
                <CampoNumero
                  id={`pago-${m.clave}`}
                  ref={(el) => {
                    campos.current[i] = el;
                  }}
                  placeholder="$0.00"
                  valor={valores[m.clave]}
                  onValor={(v) => fijar(m.clave, v)}
                  onKeyDown={(e) => navegar(e, i)}
                />
                <button
                  className="btn"
                  tabIndex={-1}
                  title={`Asignar a ${m.etiqueta} lo que falta por cubrir`}
                  onMouseDown={sinFoco}
                  onClick={() => completarResto(m.clave)}
                >
                  Resto
                </button>
              </div>
            </div>
          );
        })}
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
                data-enter="propio"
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

      <div ref={avisoError} role="alert">
        {error && <div className="mensaje error">{error}</div>}
      </div>
    </Modal>
  );
}
