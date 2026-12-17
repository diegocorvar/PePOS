import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Printer, Undo2 } from 'lucide-react';
import Modal from './Modal';
import Icono from './Icono';
import DetalleTicket, { insigniaVenta } from './ventas/DetalleTicket';
import DevolucionModal, { ETIQUETA_METODO } from './ventas/DevolucionModal';
import type { DetalleVenta, LineaDevolvible, ListaVentas, VentaDia } from '../types/pos';
import { formatoCantidad, formatoFecha, formatoFolio, formatoHora, formatoMoneda } from '../utils/format';
import { coincideFolio } from '../utils/folio';
import { hoyISO } from '../utils/periodos';
import { mensajeError, normalizarBusqueda } from '../utils/ui';

interface Props {
  puedeDevolver: boolean;
  onCerrar: () => void;
}

type Alcance = 'hoy' | 'turno' | 'fecha';
type Aviso = { tipo: 'info' | 'error'; texto: string } | null;

/** Cada palabra debe aparecer en el folio ("94207" o con serie, "A-94207"), en un producto o en un código (parcial desde 5 dígitos). */
function filtrar(ventas: VentaDia[], busqueda: string, soloDevueltas: boolean): VentaDia[] {
  const terminos = normalizarBusqueda(busqueda)
    .split(' ')
    .map((t) => t.replace(/^#/, ''))
    .filter(Boolean);
  return ventas.filter(
    (v) =>
      (!soloDevueltas || v.devolucion !== 'ninguna') &&
      terminos.every(
        (t) =>
          coincideFolio(v.serie, v.folio, t) ||
          v.descripciones.includes(t) ||
          v.codigos.split(' ').some((c) => c === t || (t.length >= 5 && c.includes(t))),
      ),
  );
}

/** Los botones no roban el foco: las flechas siguen en la lista o en el buscador. */
const sinFoco = (e: MouseEvent) => e.preventDefault();

/** Ventas del día y reembolsos: lista a la izquierda, ticket completo a la derecha. */
export default function VentasDiaModal({ puedeDevolver, onCerrar }: Props) {
  const [alcance, setAlcance] = useState<Alcance>('hoy');
  const [fechaTexto, setFechaTexto] = useState(hoyISO);
  const [fecha, setFecha] = useState(hoyISO);
  const [lista, setLista] = useState<ListaVentas | null>(null);
  const [busqueda, setBusqueda] = useState('');
  const [soloDevueltas, setSoloDevueltas] = useState(false);
  const [selId, setSelId] = useState<number | null>(null);
  const [detalle, setDetalle] = useState<DetalleVenta | null>(null);
  // Sube al registrar una devolución: recarga la lista y la ficha sin cerrar nada
  const [version, setVersion] = useState(0);
  const [devolviendo, setDevolviendo] = useState<{ venta: VentaDia; lineas: LineaDevolvible[] } | null>(null);
  const [aviso, setAviso] = useState<Aviso>(null);
  const [imprimiendo, setImprimiendo] = useState(false);

  const listaRef = useRef<HTMLDivElement>(null);
  const filaSel = useRef<HTMLDivElement>(null);
  const panelDetalle = useRef<HTMLDivElement>(null);

  const visibles = useMemo(() => filtrar(lista?.ventas ?? [], busqueda, soloDevueltas), [lista, busqueda, soloDevueltas]);
  // Sin elección (al abrir o al cambiar el filtro) queda la más reciente
  const venta = visibles.find((v) => v.ticketId === selId) ?? visibles[0] ?? null;
  const ventaId = venta?.ticketId ?? null;

  useEffect(() => {
    let vigente = true;
    window.posAPI.tickets
      .ventasDelDia(alcance === 'fecha' ? { alcance, fecha } : { alcance })
      .then((r) => vigente && setLista(r))
      .catch((e) => {
        if (!vigente) return;
        setLista({ ventas: [], recortada: false });
        setAviso({ tipo: 'error', texto: mensajeError(e) });
      });
    return () => {
      vigente = false;
    };
  }, [alcance, fecha, version]);

  useEffect(() => {
    if (ventaId === null) return setDetalle(null);
    let vigente = true;
    window.posAPI.tickets
      .detalleVenta(ventaId)
      .then((d) => vigente && setDetalle(d))
      .catch((e) => {
        if (!vigente) return;
        setDetalle(null);
        setAviso({ tipo: 'error', texto: mensajeError(e) });
      });
    return () => {
      vigente = false;
    };
  }, [ventaId, version]);

  useEffect(() => {
    filaSel.current?.scrollIntoView({ block: 'nearest' });
  }, [ventaId]);

  useEffect(() => {
    if (panelDetalle.current) panelDetalle.current.scrollTop = 0;
  }, [detalle?.ticketId]);

  // Al abrir y al cerrar la devolución el foco queda en la lista
  useEffect(() => {
    if (!devolviendo) listaRef.current?.focus({ preventScroll: true });
  }, [devolviendo]);

  useEffect(() => {
    if (!aviso) return;
    const t = window.setTimeout(() => setAviso(null), aviso.tipo === 'info' ? 4000 : 8000);
    return () => window.clearTimeout(t);
  }, [aviso]);

  const cambiarAlcance = (nuevo: Alcance, dia = fecha) => {
    if (nuevo === alcance && dia === fecha) return;
    setLista(null);
    setSelId(null);
    setFecha(dia);
    setAlcance(nuevo);
  };

  const puedeReimprimir = venta?.estado === 'cerrado' && !imprimiendo;
  const admiteDevolucion = (v: VentaDia | null): v is VentaDia =>
    !!v && puedeDevolver && v.estado === 'cerrado' && v.devolucion !== 'total';

  const motivoBloqueo =
    venta === null
      ? null
      : venta.estado === 'cancelado'
        ? 'Ticket cancelado: no se reimprime ni admite devolución.'
        : venta.devolucion === 'total'
          ? 'Este ticket ya se devolvió por completo.'
          : !puedeDevolver
            ? 'Tu usuario no tiene permiso para hacer devoluciones.'
            : null;

  const reimprimir = async () => {
    if (!venta || !puedeReimprimir) return;
    setImprimiendo(true);
    setAviso(null);
    try {
      await window.posAPI.tickets.reimprimir(venta.ticketId);
      setAviso({ tipo: 'info', texto: `Ticket ${formatoFolio(venta.serie, venta.folio)} reimpreso` });
    } catch (e) {
      setAviso({ tipo: 'error', texto: `No se reimprimió el ticket ${formatoFolio(venta.serie, venta.folio)}: ${mensajeError(e)}` });
    } finally {
      setImprimiendo(false);
    }
  };

  const abrirDevolucion = async (v: VentaDia | null) => {
    if (!admiteDevolucion(v)) return;
    try {
      const lineas = await window.posAPI.tickets.lineasDevolvibles(v.ticketId);
      setAviso(null);
      setSelId(v.ticketId);
      setDevolviendo({ venta: v, lineas });
    } catch (e) {
      setAviso({ tipo: 'error', texto: mensajeError(e) });
    }
  };

  // En el selector de fecha las flechas cambian el día, no la venta
  const mover = (delta: number) => {
    if (document.activeElement instanceof HTMLInputElement && document.activeElement.type === 'date') return false;
    if (!venta) return;
    const i = visibles.indexOf(venta) + delta;
    setSelId(visibles[Math.min(Math.max(i, 0), visibles.length - 1)].ticketId);
  };

  // R reimprime, salvo mientras se escribe o con la devolución encima
  const alPulsarR = useRef<() => void>(() => undefined);
  alPulsarR.current = () => {
    if (!devolviendo) void reimprimir();
  };
  useEffect(() => {
    const fn = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'r' || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.target instanceof HTMLElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
      e.preventDefault();
      alPulsarR.current();
    };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, []);

  const hoy = hoyISO();
  const vacio =
    lista === null
      ? 'Cargando…'
      : lista.ventas.length > 0
        ? 'Ninguna venta coincide con la búsqueda'
        : alcance === 'turno'
          ? 'No hay ventas registradas en este turno'
          : 'No hay ventas registradas para esta fecha';

  return (
    <>
      <Modal
        titulo="Ventas del Día / Reembolsos"
        ayuda="↑↓ elegir · Enter devolución · R reimprimir · Esc cerrar"
        clase="ventas"
        onCerrar={onCerrar}
        atajos={{
          ArrowUp: () => mover(-1),
          ArrowDown: () => mover(1),
          // Con el foco en un control, Enter es de ese control (y el lector de códigos en el buscador no devuelve nada)
          Enter: (e) => {
            if (e?.repeat || ['INPUT', 'SELECT', 'BUTTON'].includes(document.activeElement?.tagName ?? '')) return false;
            void abrirDevolucion(venta);
          },
        }}
        pie={
          <>
            {motivoBloqueo && <span className="pie-izquierda nota tenue">{motivoBloqueo}</span>}
            <button className="btn" disabled={!puedeReimprimir} onMouseDown={sinFoco} onClick={() => void reimprimir()}>
              <Icono de={Printer} />
              <kbd>R</kbd>Reimprimir ticket
            </button>
            <button
              className="btn btn-peligro"
              disabled={!admiteDevolucion(venta)}
              onMouseDown={sinFoco}
              onClick={() => void abrirDevolucion(venta)}
            >
              <Icono de={Undo2} tono="rojo" />
              <kbd>Enter</kbd>Hacer reembolso / Devolver
            </button>
            <button className="btn" onClick={onCerrar}>
              <kbd>Esc</kbd>Cerrar
            </button>
          </>
        }
      >
        <div className="ventas-lista">
          <div className="ventas-barra">
            <input
              type="text"
              placeholder="Buscar folio, producto o código"
              aria-label="Buscar venta"
              autoComplete="off"
              spellCheck={false}
              value={busqueda}
              onChange={(e) => {
                setBusqueda(e.target.value);
                setSelId(null);
              }}
            />
            <div className="ventas-segmento">
              <button
                className={`btn${alcance === 'hoy' ? ' activa' : ''}`}
                onMouseDown={sinFoco}
                onClick={() => {
                  setFechaTexto(hoy);
                  cambiarAlcance('hoy');
                }}
              >
                Hoy
              </button>
              <button className={`btn${alcance === 'turno' ? ' activa' : ''}`} onMouseDown={sinFoco} onClick={() => cambiarAlcance('turno')}>
                Turno actual
              </button>
              <input
                type="date"
                aria-label="Ventas de una fecha"
                className={alcance === 'fecha' ? 'activo' : undefined}
                max={hoy}
                value={fechaTexto}
                onChange={(e) => {
                  setFechaTexto(e.target.value);
                  if (e.target.value) cambiarAlcance('fecha', e.target.value);
                }}
              />
            </div>
            <div className="ventas-segmento">
              {[false, true].map((devueltas) => (
                <button
                  key={String(devueltas)}
                  className={`btn${soloDevueltas === devueltas ? ' activa' : ''}`}
                  onMouseDown={sinFoco}
                  onClick={() => {
                    setSoloDevueltas(devueltas);
                    setSelId(null);
                  }}
                >
                  {devueltas ? 'Con devolución' : 'Todos'}
                </button>
              ))}
              <span className="ventas-conteo">
                {lista?.recortada ? 'Solo las más recientes' : `${visibles.length} ${visibles.length === 1 ? 'ticket' : 'tickets'}`}
              </span>
            </div>
          </div>

          <div className="ventas-filas" ref={listaRef} tabIndex={0} role="listbox" aria-label="Ventas">
            {visibles.length === 0 ? (
              <div className="vacio">{vacio}</div>
            ) : (
              visibles.map((v) => {
                const sel = v.ticketId === ventaId;
                const insignia = insigniaVenta(v);
                return (
                  <div
                    key={v.ticketId}
                    ref={sel ? filaSel : undefined}
                    role="option"
                    aria-selected={sel}
                    className={`venta-fila${sel ? ' sel' : ''}${v.estado === 'cancelado' ? ' cancelada' : ''}`}
                    onMouseDown={(e) => {
                      // Elegir con el ratón deja el teclado en la lista: R y Enter actúan sobre esa venta
                      e.preventDefault();
                      listaRef.current?.focus({ preventScroll: true });
                      setSelId(v.ticketId);
                    }}
                    onDoubleClick={() => void abrirDevolucion(v)}
                  >
                    <span className="venta-titulo">
                      <strong>{formatoFolio(v.serie, v.folio)}</strong>
                      {/* Un turno abierto varios días necesita la fecha para no confundir horas */}
                      {alcance === 'turno' && !v.fecha.startsWith(hoy) && `${formatoFecha(v.fecha)} `}
                      {formatoHora(v.fecha)}
                      {insignia && <span className={`insignia ${insignia.clase}`}>{insignia.texto}</span>}
                    </span>
                    <span className="venta-total num">{formatoMoneda(v.totalCentavos)}</span>
                    <span className="venta-datos">
                      {v.metodos.map((m) => ETIQUETA_METODO[m] ?? m).join(' + ') || 'Sin pago'} · {formatoCantidad(v.articulos)} art.
                      {v.cliente && ` · ${v.cliente}`}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="ventas-detalle" ref={panelDetalle}>
          {venta && detalle ? <DetalleTicket detalle={detalle} /> : <div className="vacio">{vacio}</div>}
        </div>
      </Modal>

      {aviso && (
        <div className="toast-zona" role="status" aria-live="polite">
          <div className={`toast ${aviso.tipo}`} onMouseDown={sinFoco} onClick={() => setAviso(null)}>
            {aviso.texto}
          </div>
        </div>
      )}

      {devolviendo && (
        <DevolucionModal
          ticketId={devolviendo.venta.ticketId}
          folio={formatoFolio(devolviendo.venta.serie, devolviendo.venta.folio)}
          cliente={devolviendo.venta.cliente}
          lineas={devolviendo.lineas}
          onCerrar={() => setDevolviendo(null)}
          onRegistrada={(r, metodo) => {
            setDevolviendo(null);
            setAviso({
              tipo: 'info',
              texto: `Devolución registrada: ${formatoMoneda(r.reembolsoCentavos)} (${ETIQUETA_METODO[metodo].toLowerCase()})`,
            });
            setVersion((n) => n + 1);
          }}
        />
      )}
    </>
  );
}
