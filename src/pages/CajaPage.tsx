import { useCallback, useEffect, useRef, useState } from 'react';
import TicketTabla from '../components/TicketTabla';
import AccesoRapido from '../components/AccesoRapido';
import BuscadorModal from '../components/BuscadorModal';
import GranelModal from '../components/GranelModal';
import CobroModal from '../components/CobroModal';
import EsperaModal from '../components/EsperaModal';
import type { CobroResultado, LineaTicket, ProductoBusqueda, Sesion, TicketVista } from '../types/pos';
import { formatoCantidad, formatoMoneda, textoACantidad } from '../utils/format';
import { mensajeError, pitido } from '../utils/ui';

interface Props {
  sesion: Sesion;
  onIrTurno: () => void;
}

type ModalCaja =
  | null
  | { tipo: 'buscar'; texto?: string }
  | { tipo: 'cobro' }
  | { tipo: 'espera' }
  | { tipo: 'granel'; producto: ProductoBusqueda; lineaId?: number };

type Mensaje = { tipo: 'error' | 'info' | 'aviso'; texto: string } | null;

/** "3*750100..." o "0.5*codigo" -> multiplicador + codigo */
const RE_MULTIPLICADOR = /^(\d+(?:[.,]\d{1,3})?)\s*\*\s*(.+)$/;

function productoDesdeLinea(l: LineaTicket): ProductoBusqueda {
  return {
    productoId: l.productoId,
    nombreCompleto: l.descripcion,
    tipoVenta: l.tipoVenta,
    unidadClave: l.unidadClave,
    precioVentaCentavos: l.precioUnitarioCentavos,
    stock: 0,
    codigoPrincipal: null,
    esAccesoRapido: false,
  };
}

export default function CajaPage({ sesion, onIrTurno }: Props) {
  const puede = (p: string) => sesion.permisos.includes(p);
  const [ticket, setTicket] = useState<TicketVista | null>(null);
  const [sel, setSel] = useState(-1);
  const [entrada, setEntrada] = useState('');
  const [mensaje, setMensaje] = useState<Mensaje>(null);
  const [modal, setModal] = useState<ModalCaja>(null);
  const [enEspera, setEnEspera] = useState(0);
  const [ultimoCobro, setUltimoCobro] = useState<CobroResultado | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const ticketRef = useRef<TicketVista | null>(null);
  const modalRef = useRef<ModalCaja>(null);
  modalRef.current = modal;

  // Cola: las operaciones se ejecutan en orden. Un lector de codigos puede
  // mandar dos Enter antes de que responda el primero; sin la cola se
  // crearian dos tickets o se perderia una linea.
  const cola = useRef<Promise<void>>(Promise.resolve());
  const encolar = useCallback((fn: () => Promise<void>) => {
    cola.current = cola.current.then(fn).catch((e: unknown) => {
      pitido('error');
      setMensaje({ tipo: 'error', texto: mensajeError(e) });
    });
    return cola.current;
  }, []);

  const aplicarTicket = useCallback((t: TicketVista | null, lineaId?: number) => {
    ticketRef.current = t;
    setTicket(t);
    if (!t || t.lineas.length === 0) {
      setSel(-1);
      return;
    }
    const idx = lineaId !== undefined ? t.lineas.findIndex((l) => l.id === lineaId) : -1;
    setSel((prev) => (idx >= 0 ? idx : Math.min(Math.max(prev, 0), t.lineas.length - 1)));
  }, []);

  const contarEspera = useCallback(async () => {
    const lista = await window.posAPI.tickets.enEspera();
    setEnEspera(lista.filter((t) => t.id !== ticketRef.current?.id).length);
    return lista;
  }, []);

  // Al entrar: retoma una venta sin alias que haya quedado abierta (cierre inesperado)
  useEffect(() => {
    if (!sesion.turno) return;
    void encolar(async () => {
      const lista = await window.posAPI.tickets.enEspera();
      const pendiente = lista.find((t) => t.alias === null);
      if (pendiente) {
        aplicarTicket(await window.posAPI.tickets.obtener(pendiente.id));
        setMensaje({ tipo: 'aviso', texto: 'Se recuperó una venta que había quedado abierta.' });
      }
      setEnEspera(lista.filter((t) => t.id !== pendiente?.id).length);
    });
  }, [sesion.turno, encolar, aplicarTicket]);

  // El escaner siempre conserva el foco mientras no haya un modal abierto
  useEffect(() => {
    if (!modal) inputRef.current?.focus();
  }, [modal]);

  // ------------------------------------------------------------------
  // Operaciones
  // ------------------------------------------------------------------
  const agregarProducto = (productoId: number, cantidad: number) =>
    encolar(async () => {
      const r = await window.posAPI.tickets.agregarProducto({ ticketId: ticketRef.current?.id ?? null, productoId, cantidad });
      if (r.tipo === 'agregado') {
        aplicarTicket(r.ticket, r.lineaId);
        setUltimoCobro(null);
        setMensaje(null);
      }
    });

  const elegirProducto = (p: ProductoBusqueda) => {
    if (p.tipoVenta === 'granel') setModal({ tipo: 'granel', producto: p });
    else {
      setModal(null);
      void agregarProducto(p.productoId, 1);
    }
  };

  const procesarEntrada = () => {
    const texto = entrada.trim();
    setEntrada('');
    if (texto === '') return;
    const m = RE_MULTIPLICADOR.exec(texto);
    const cantidad = m ? textoACantidad(m[1]) : undefined;
    if (m && (cantidad === null || cantidad === undefined || cantidad <= 0)) {
      pitido('error');
      setMensaje({ tipo: 'error', texto: `Cantidad inválida: ${m[1]}` });
      return;
    }
    const codigo = m ? m[2].trim() : texto;

    void encolar(async () => {
      const r = await window.posAPI.tickets.agregarPorCodigo({
        ticketId: ticketRef.current?.id ?? null,
        codigo,
        cantidad: cantidad ?? undefined,
      });
      if (r.tipo === 'agregado') {
        aplicarTicket(r.ticket, r.lineaId);
        setUltimoCobro(null);
        setMensaje(null);
      } else if (r.tipo === 'requiere_granel') {
        setModal({ tipo: 'granel', producto: r.producto });
      } else if (!m && /[a-záéíóúñ]/i.test(codigo)) {
        // Texto que no es codigo: se abre el buscador con lo escrito
        setModal({ tipo: 'buscar', texto: codigo });
      } else {
        pitido('error');
        setMensaje({ tipo: 'error', texto: `Código no encontrado: ${r.codigo}` });
      }
    });
  };

  const lineaSeleccionada = (): LineaTicket | null => ticketRef.current?.lineas[sel] ?? null;

  const cambiarCantidad = (delta: number) => {
    const linea = lineaSeleccionada();
    if (!linea) return;
    if (linea.tipoVenta === 'granel') {
      setModal({ tipo: 'granel', producto: productoDesdeLinea(linea), lineaId: linea.id });
      return;
    }
    void encolar(async () => {
      aplicarTicket(await window.posAPI.tickets.cambiarCantidad(linea.id, delta), linea.id);
    });
  };

  const quitarLinea = () => {
    const linea = lineaSeleccionada();
    if (!linea) return;
    void encolar(async () => {
      aplicarTicket(await window.posAPI.tickets.eliminarLinea(linea.id));
    });
  };

  const abrirCobro = () => {
    if (!ticketRef.current || ticketRef.current.lineas.length === 0) {
      setMensaje({ tipo: 'aviso', texto: 'No hay productos que cobrar.' });
      return;
    }
    // Espera a que terminen escaneos pendientes antes de mostrar el total
    void cola.current.then(() => setModal({ tipo: 'cobro' }));
  };

  const alCobrar = (r: CobroResultado) => {
    aplicarTicket(null);
    setModal(null);
    setUltimoCobro(r);
    setMensaje(r.avisoImpresion ? { tipo: 'aviso', texto: r.avisoImpresion } : null);
    pitido('ok');
    void contarEspera();
  };

  const cambiarTicket = async (alias: string, destinoId: number | null) => {
    await cola.current;
    const actual = ticketRef.current;
    if (actual && actual.lineas.length > 0) await window.posAPI.tickets.ponerEnEspera(actual.id, alias);
    else if (actual) await window.posAPI.tickets.descartarVacio(actual.id);
    aplicarTicket(destinoId !== null ? await window.posAPI.tickets.obtener(destinoId) : null);
    setUltimoCobro(null);
    setMensaje(null);
    setModal(null);
    await contarEspera();
  };

  // ------------------------------------------------------------------
  // Teclado (el manejador se lee de un ref para no re-suscribirse)
  // ------------------------------------------------------------------
  const manejador = useRef<(e: KeyboardEvent) => void>(() => undefined);
  manejador.current = (e: KeyboardEvent) => {
    if (modalRef.current || !sesion.turno) return;
    const vacia = entrada === '';
    switch (e.key) {
      case 'F2':
        e.preventDefault();
        setModal({ tipo: 'buscar' });
        break;
      case 'F4':
        e.preventDefault();
        void cola.current.then(() => setModal({ tipo: 'espera' }));
        break;
      case 'F5':
        e.preventDefault();
        abrirCobro();
        break;
      case 'ArrowDown':
        e.preventDefault();
        setSel((s) => Math.min(s + 1, (ticketRef.current?.lineas.length ?? 0) - 1));
        break;
      case 'ArrowUp':
        e.preventDefault();
        setSel((s) => Math.max(s - 1, 0));
        break;
      case '+':
        if (vacia) {
          e.preventDefault();
          cambiarCantidad(1);
        }
        break;
      case '-':
        if (vacia) {
          e.preventDefault();
          cambiarCantidad(-1);
        }
        break;
      case 'Delete':
        if (vacia) {
          e.preventDefault();
          quitarLinea();
        }
        break;
      case 'Escape':
        setEntrada('');
        setMensaje(null);
        break;
      default:
        if (document.activeElement !== inputRef.current && e.key.length === 1 && !e.ctrlKey && !e.altKey) {
          inputRef.current?.focus();
        }
    }
  };

  useEffect(() => {
    const fn = (e: KeyboardEvent) => manejador.current(e);
    window.addEventListener('keydown', fn, true);
    return () => window.removeEventListener('keydown', fn, true);
  }, []);

  // ------------------------------------------------------------------
  if (!sesion.turno) {
    return (
      <div className="login">
        <div className="panel">
          <h2>No hay turno abierto</h2>
          <p className="tenue">Abre un turno con el fondo de caja para empezar a vender.</p>
          <button className="btn btn-ok btn-grande" autoFocus onClick={onIrTurno}>
            Ir a Turno (Ctrl+2)
          </button>
        </div>
      </div>
    );
  }

  const totales = ticket?.totales;

  return (
    <div className="caja">
      <section className="caja-izq">
        <input
          ref={inputRef}
          className="escaner"
          placeholder="Código de barras · cantidad*código · texto para buscar"
          autoComplete="off"
          spellCheck={false}
          value={entrada}
          onChange={(e) => setEntrada(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              procesarEntrada();
            }
          }}
          onBlur={() => {
            window.requestAnimationFrame(() => {
              if (!modalRef.current && document.activeElement === document.body) inputRef.current?.focus();
            });
          }}
        />
        {mensaje && <div className={`mensaje ${mensaje.tipo}`}>{mensaje.texto}</div>}
        <div className="ticket-cabecera">
          <strong>{ticket?.aliasEspera ?? 'Venta actual'}</strong>
          <span>Turno {sesion.turno.id}</span>
          <span>{sesion.caja.nombre}</span>
          {enEspera > 0 && <span className="aviso-texto">{enEspera} ticket(s) en espera (F4)</span>}
        </div>
        <TicketTabla lineas={ticket?.lineas ?? []} seleccion={sel} onSeleccionar={setSel} />
        <div className="atajos">
          <span className="atajo"><kbd>F2</kbd>Buscar</span>
          <span className="atajo"><kbd>F4</kbd>Espera</span>
          <span className="atajo"><kbd>F5</kbd>Cobrar</span>
          <span className="atajo"><kbd>+</kbd><kbd>-</kbd>Cantidad</span>
          <span className="atajo"><kbd>Supr</kbd>Quitar línea</span>
          <span className="atajo"><kbd>↑</kbd><kbd>↓</kbd>Seleccionar</span>
          <span className="atajo"><kbd>3*código</kbd>Multiplicar</span>
          <span className="atajo"><kbd>Esc</kbd>Limpiar</span>
        </div>
      </section>

      <aside className="caja-der">
        {ultimoCobro && !ticket ? (
          <div className="total-caja">
            <div className="etiqueta">Folio {ultimoCobro.folio} · Total {formatoMoneda(ultimoCobro.totalCentavos)}</div>
            <div className="etiqueta">Cambio</div>
            <div className="monto ok-texto">{formatoMoneda(ultimoCobro.cambioCentavos)}</div>
          </div>
        ) : (
          <div className="total-caja">
            <div className="etiqueta">Total</div>
            <div className="monto">{formatoMoneda(totales?.totalCentavos ?? 0)}</div>
            <div className="detalle">
              <span>Artículos: {formatoCantidad(totales?.articulos ?? 0)}</span>
              <span>IVA: {formatoMoneda(totales?.impuestosCentavos ?? 0)}</span>
            </div>
          </div>
        )}
        <button className="btn btn-ok btn-grande" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={abrirCobro}>
          <kbd>F5</kbd>Cobrar
        </button>
        <div className="rejilla-2">
          <button className="btn" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => setModal({ tipo: 'buscar' })}>
            <kbd>F2</kbd>Buscar
          </button>
          <button className="btn" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => setModal({ tipo: 'espera' })}>
            <kbd>F4</kbd>Espera
          </button>
          {ultimoCobro && (
            <button
              className="btn"
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() =>
                void window.posAPI.tickets
                  .reimprimir(ultimoCobro.ticketId)
                  .then(() => setMensaje({ tipo: 'info', texto: `Ticket ${ultimoCobro.folio} reimpreso` }))
                  .catch((e) => setMensaje({ tipo: 'error', texto: mensajeError(e) }))
              }
            >
              Reimprimir
            </button>
          )}
          {puede('caja.abrir_cajon') && (
            <button
              className="btn"
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() =>
                void window.posAPI.caja.abrirCajon().catch((e) => setMensaje({ tipo: 'error', texto: mensajeError(e) }))
              }
            >
              Abrir cajón
            </button>
          )}
        </div>
        <AccesoRapido onElegir={elegirProducto} />
      </aside>

      {modal?.tipo === 'buscar' && (
        <BuscadorModal textoInicial={modal.texto} onElegir={elegirProducto} onCerrar={() => setModal(null)} />
      )}
      {modal?.tipo === 'granel' && (
        <GranelModal
          producto={modal.producto}
          onCerrar={() => setModal(null)}
          onAceptar={(cantidad) => {
            const lineaId = modal.lineaId;
            setModal(null);
            if (lineaId !== undefined) {
              void encolar(async () => {
                aplicarTicket(await window.posAPI.tickets.establecerCantidad(lineaId, cantidad), lineaId);
              });
            } else {
              void agregarProducto(modal.producto.productoId, cantidad);
            }
          }}
        />
      )}
      {modal?.tipo === 'cobro' && ticket && (
        <CobroModal ticket={ticket} puedeCredito={puede('clientes.ver')} onCobrado={alCobrar} onCerrar={() => setModal(null)} />
      )}
      {modal?.tipo === 'espera' && (
        <EsperaModal
          ticketActualId={ticket?.id ?? null}
          ticketActualConLineas={(ticket?.lineas.length ?? 0) > 0}
          aliasActual={ticket?.aliasEspera ?? null}
          puedeCancelar={puede('ventas.cancelar')}
          onCambiar={cambiarTicket}
          onCancelarTicket={async (id) => {
            await window.posAPI.tickets.cancelar(id, 'Cancelado desde tickets en espera');
            await contarEspera();
          }}
          onCerrar={() => setModal(null)}
        />
      )}
    </div>
  );
}
