import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Banknote,
  Clock,
  FilePlus2,
  FileText,
  Inbox,
  Layers,
  PlusCircle,
  Printer,
  Search,
  Tag,
  Trash2,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import { usarConfirmacion } from '../components/ConfirmModal';
import Icono, { type TonoIcono } from '../components/Icono';
import TicketTabla from '../components/TicketTabla';
import AccesoRapido from '../components/AccesoRapido';
import { usarDatosSync } from '../utils/datosSync';
import { avisoPreciosCambiados } from '../utils/avisosSync';
import BuscadorModal from '../components/BuscadorModal';
import GranelModal from '../components/GranelModal';
import CobroModal from '../components/CobroModal';
import VariosModal from '../components/VariosModal';
import ArticuloComunModal from '../components/ArticuloComunModal';
import PendienteModal from '../components/PendienteModal';
import MovimientoEfectivoModal from '../components/MovimientoEfectivoModal';
import VentasDiaModal from '../components/VentasDiaModal';
import CodigoSimilarModal from '../components/CodigoSimilarModal';
import type {
  CobroResultado,
  LineaTicket,
  ProductoBusqueda,
  ResultadoAgregar,
  Sesion,
  SugerenciaCodigo,
  TicketEnEspera,
  TicketVista,
  UltimaVenta,
} from '../types/pos';
import { formatoCantidad, formatoFolio, formatoMoneda, textoACantidad } from '../utils/format';
import { hayModalAbierto, usarAtajoCajon, usarAtajos, type Manejador } from '../utils/atajos';
import type { TeclaPePOS } from '../utils/atajoCajon';
import { avisoDeMovimiento } from '../utils/avisoMovimiento';
import { abrirCajonManual } from '../utils/cajon';
import { mensajeError, pitido } from '../utils/ui';
import { pasoDeTecla } from '../utils/cantidades';

interface Props {
  sesion: Sesion;
  /** La pantalla permanece montada al cambiar de modulo; solo la activa atiende el teclado. */
  activa: boolean;
  onIrTurno: () => void;
}

type ModalCaja =
  | null
  | { tipo: 'buscar'; texto?: string }
  | { tipo: 'cobro' }
  | { tipo: 'pendiente' }
  | { tipo: 'varios' }
  | { tipo: 'comun' }
  | { tipo: 'efectivo'; movimiento: 'entrada' | 'salida' }
  | { tipo: 'ventasdia' }
  | { tipo: 'granel'; producto: ProductoBusqueda; lineaId?: number }
  | { tipo: 'similar'; codigo: string; cantidad?: number; sugerencia: SugerenciaCodigo };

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

interface TeclaProps {
  tecla: string;
  texto: string;
  onClick: () => void;
  deshabilitado?: boolean;
  activa?: boolean;
  /** Accion destructiva: texto rojo */
  peligro?: boolean;
  icono?: LucideIcon;
  tono?: TonoIcono;
}

/** Boton de la barra de venta: la tecla siempre visible, sin robar el foco al escaner. */
function BotonTecla({ tecla, texto, onClick, deshabilitado, activa, peligro, icono, tono }: TeclaProps) {
  return (
    <button
      className={`btn btn-tecla${activa ? ' activa' : ''}${peligro ? ' btn-borrar' : ''}`}
      tabIndex={-1}
      disabled={deshabilitado}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {icono && <Icono de={icono} tono={peligro ? 'rojo' : tono} />}
      <kbd>{tecla}</kbd>
      {texto}
    </button>
  );
}

export default function CajaPage({ sesion, activa, onIrTurno }: Props) {
  const puede = (p: string) => sesion.permisos.includes(p);
  const [ticket, setTicket] = useState<TicketVista | null>(null);
  const [sel, setSel] = useState(-1);
  const [entrada, setEntrada] = useState('');
  const [mensaje, setMensaje] = useState<Mensaje>(null);
  const [modal, setModal] = useState<ModalCaja>(null);
  const { confirmar, dialogo } = usarConfirmacion();
  const [espera, setEspera] = useState<TicketEnEspera[]>([]);
  const [ultima, setUltima] = useState<UltimaVenta | null>(null);
  /** Sube cada vez que `sync_pull` cambia catalogo o existencias: refresca la tira de acceso rapido (el ticket NO se toca) */
  const [versionDatos, setVersionDatos] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const ticketRef = useRef<TicketVista | null>(null);

  // Datos bajados de otras cajas: nunca se toca el ticket ni el cobro; solo la tira y, si un precio cambio, un aviso discreto
  usarDatosSync(['catalogo', 'existencias'], (d) => {
    setVersionDatos((v) => v + 1);
    const texto = avisoPreciosCambiados(ticketRef.current?.lineas ?? [], d.productosConPrecioNuevo);
    if (texto) setMensaje({ tipo: 'aviso', texto });
  });

  // Cola: las operaciones se ejecutan en orden. Un lector de codigos puede
  // mandar dos Enter antes de que responda el primero; sin la cola se
  // crearian dos tickets o se perderia una linea.
  // REGLA: una operacion encolada nunca espera a la cola ni encola otra
  // operacion (eso se traba: la cola espera a si misma). Resuelve true si
  // termino bien; si falla muestra el error y resuelve false.
  const cola = useRef<Promise<void>>(Promise.resolve());
  const encolar = useCallback((fn: () => Promise<void>): Promise<boolean> => {
    const tarea = cola.current.then(fn).then(
      () => true,
      (e: unknown) => {
        pitido('error');
        setMensaje({ tipo: 'error', texto: mensajeError(e) });
        return false;
      },
    );
    cola.current = tarea.then(() => undefined);
    return tarea;
  }, []);

  // Los avisos son toasts temporales: se van solos (errores y avisos duran mas para poder leerse)
  useEffect(() => {
    if (!mensaje) return;
    const t = window.setTimeout(() => setMensaje(null), mensaje.tipo === 'info' ? 4000 : 8000);
    return () => window.clearTimeout(t);
  }, [mensaje]);

  /** Pone un ticket como activo: refleja sus lineas y reinicia la seleccion a la primera linea. */
  const activarTicket = useCallback((t: TicketVista) => {
    ticketRef.current = t;
    setTicket(t);
    setSel(t.lineas.length > 0 ? 0 : -1);
  }, []);

  /** Actualiza el ticket tras una operacion sobre sus lineas, conservando la seleccion. */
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

  // Corte compartido: main necesita saber que ticket esta en pantalla para no rotar el turno por debajo de el
  const ticketActivoId = ticket?.id ?? null;
  useEffect(() => {
    void window.posAPI.turnos.borradorActivo(ticketActivoId).catch(() => undefined);
  }, [ticketActivoId]);
  useEffect(() => () => void window.posAPI.turnos.borradorActivo(null).catch(() => undefined), []);

  // Otra caja del grupo cerro el corte y la rotacion del turno quedo aplazada por esta pantalla: en cuanto Ventas
  // esta libre (ticket vacio, sin ventana abierta ni captura a medias) suelta su borrador y main rota el turno.
  const [rotacionPendiente, setRotacionPendiente] = useState(false);
  useEffect(
    () =>
      window.posAPI.turnos.suscribirRotacion((e) => {
        if (e.estado === 'aplazada') setRotacionPendiente(true);
      }),
    [],
  );
  const lineasActivas = ticket?.lineas.length ?? 0;
  useEffect(() => {
    if (!rotacionPendiente || modal || lineasActivas > 0 || entrada !== '') return;
    void encolar(async () => {
      if ((ticketRef.current?.lineas.length ?? 0) > 0) return;
      const r = await window.posAPI.turnos.liberarRotacion(ticketRef.current?.id ?? null);
      // 'rotada': App recarga la sesion y esta pantalla se vuelve a montar con el turno nuevo
      if (r === null) setRotacionPendiente(false);
    });
  }, [rotacionPendiente, modal, lineasActivas, entrada, espera.length, ticketActivoId, encolar]);

  const contarEspera = useCallback(async () => {
    const lista = await window.posAPI.tickets.enEspera();
    setEspera(lista);
    return lista;
  }, []);

  // Al entrar (o al reiniciar PePOS): carga todas las pestanas abiertas del turno.
  // Si hay una venta sin alias (cierre inesperado) se activa esa; si no, la mas antigua.
  useEffect(() => {
    if (!sesion.turno) return;
    void encolar(async () => {
      const lista = await window.posAPI.tickets.enEspera();
      setEspera(lista);
      if (lista.length === 0) {
        activarTicket(await window.posAPI.tickets.nuevo());
      } else {
        const sinAlias = lista.filter((t) => t.alias === null);
        const elegido = sinAlias.length > 0 ? sinAlias[sinAlias.length - 1] : lista[0];
        activarTicket(await window.posAPI.tickets.obtener(elegido.id));
        if (lista.length > 1) {
          setMensaje({ tipo: 'aviso', texto: `Se recuperaron ${lista.length} tickets abiertos del turno.` });
        } else if (sinAlias.length > 0) {
          setMensaje({ tipo: 'aviso', texto: 'Se recuperó una venta que había quedado abierta.' });
        }
      }
      setUltima(await window.posAPI.tickets.ultimaVenta());
    });
  }, [sesion.turno, encolar, activarTicket]);

  // ------------------------------------------------------------------
  // Foco: el escaner siempre conserva el foco mientras no haya un modal abierto
  // ------------------------------------------------------------------
  useEffect(() => {
    if (activa && !modal) inputRef.current?.focus();
  }, [modal, activa]);

  /** Tras un clic en zona vacia el foco regresa al input despues de un instante (no pierde escaneos). */
  const refocoSuave = useCallback(() => {
    window.setTimeout(() => {
      if (!activa || hayModalAbierto()) return;
      const a = document.activeElement;
      if (a === inputRef.current) return;
      if (a instanceof HTMLElement && (a.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA'].includes(a.tagName))) return;
      inputRef.current?.focus();
    }, 150);
  }, [activa]);

  // Una tecla imprimible con el foco fuera del input (p. ej. tras clic en la tabla) va al input
  useEffect(() => {
    if (!activa) return;
    const fn = (e: KeyboardEvent) => {
      if (hayModalAbierto() || e.key.length !== 1 || e.ctrlKey || e.altKey || e.metaKey) return;
      const a = document.activeElement;
      if (a === inputRef.current) return;
      if (a instanceof HTMLElement && (a.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA'].includes(a.tagName))) return;
      inputRef.current?.focus();
    };
    window.addEventListener('keydown', fn, true);
    return () => window.removeEventListener('keydown', fn, true);
  }, [activa]);

  // ------------------------------------------------------------------
  // Operaciones
  // ------------------------------------------------------------------
  const agregarProducto = (productoId: number, cantidad: number) =>
    encolar(async () => {
      const r = await window.posAPI.tickets.agregarProducto({ ticketId: ticketRef.current?.id ?? null, productoId, cantidad });
      if (r.tipo === 'agregado') {
        aplicarTicket(r.ticket, r.lineaId);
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
      aplicarResultado(r, cantidad ?? undefined, !m);
    });
  };

  /** Respuesta de agregarPorCodigo. `textoLibre`: se tecleo sin multiplicador (puede ser una busqueda por nombre). */
  const aplicarResultado = (r: ResultadoAgregar, cantidad: number | undefined, textoLibre: boolean) => {
    if (r.tipo === 'agregado') {
      aplicarTicket(r.ticket, r.lineaId);
      setMensaje(null);
    } else if (r.tipo === 'requiere_granel') {
      setModal({ tipo: 'granel', producto: r.producto });
    } else if (r.tipo === 'codigo_similar') {
      setMensaje(null);
      setModal({ tipo: 'similar', codigo: r.codigo, cantidad, sugerencia: r.sugerencia });
    } else if (textoLibre && /[a-záéíóúñ]/i.test(r.codigo)) {
      // Texto que no es codigo: se abre el buscador con lo escrito
      setModal({ tipo: 'buscar', texto: r.codigo });
    } else if (r.sinCeros) {
      pitido('error');
      setMensaje({
        tipo: 'aviso',
        texto: `El código ${r.codigo} coincide con ${r.sinCeros} códigos si se ignoran los ceros a la izquierda. Búscalo con F10.`,
      });
    } else {
      pitido('error');
      setMensaje({ tipo: 'error', texto: `Código no encontrado: ${r.codigo}` });
    }
  };

  /**
   * "¿Es este producto?": agrega por el codigo registrado o, si el cajero elige actualizar, guarda antes el
   * escaneado (permiso productos.editar) y agrega con el, que ya entra directo.
   */
  const agregarSugerido = (codigoEscaneado: string, cantidad: number | undefined, s: SugerenciaCodigo, actualizar: boolean) => {
    setModal(null);
    void encolar(async () => {
      let codigo = s.codigoRegistrado;
      let aviso: string | null = null;
      if (actualizar) {
        const c = await window.posAPI.productos.corregirCodigo({
          productoId: s.producto.productoId,
          codigoAnterior: s.codigoRegistrado,
          codigoNuevo: codigoEscaneado,
        });
        codigo = c.codigo;
        aviso =
          c.correccion === 'reemplazar'
            ? `Código corregido: ${s.codigoRegistrado} → ${c.codigo}`
            : c.correccion === 'agregar'
              ? `Código ${c.codigo} guardado (también entra con ${s.codigoRegistrado})`
              : `El código ${c.codigo} ya estaba guardado`;
      }
      const r = await window.posAPI.tickets.agregarPorCodigo({ ticketId: ticketRef.current?.id ?? null, codigo, cantidad });
      aplicarResultado(r, cantidad, false);
      if (aviso && r.tipo !== 'no_encontrado') setMensaje({ tipo: 'info', texto: aviso });
    });
  };

  const lineaSeleccionada = (): LineaTicket | null => ticketRef.current?.lineas[sel] ?? null;

  const cambiarCantidad = (signo: 1 | -1) => {
    const linea = lineaSeleccionada();
    if (!linea) return;
    const delta = signo * pasoDeTecla(linea.tipoVenta, linea.unidadClave);
    void encolar(async () => {
      aplicarTicket(await window.posAPI.tickets.cambiarCantidad(linea.id, delta), linea.id);
    });
  };

  /** Doble clic en Cant. de una linea a granel: captura el valor exacto y reemplaza la cantidad. */
  const editarCantidad = useCallback((indice: number) => {
    const linea = ticketRef.current?.lineas[indice];
    if (linea?.tipoVenta === 'granel') setModal({ tipo: 'granel', producto: productoDesdeLinea(linea), lineaId: linea.id });
  }, []);

  const quitarLinea = () => {
    const linea = lineaSeleccionada();
    if (!linea) return;
    void encolar(async () => {
      aplicarTicket(await window.posAPI.tickets.eliminarLinea(linea.id));
    });
  };

  /** F11: precio de mayoreo en la linea seleccionada (otra vez F11 regresa al precio normal). */
  const alternarMayoreo = () => {
    const linea = lineaSeleccionada();
    if (!linea) {
      setMensaje({ tipo: 'aviso', texto: 'Selecciona una línea del ticket para cambiar a mayoreo.' });
      return;
    }
    void encolar(async () => {
      const t = await window.posAPI.tickets.alternarMayoreo(linea.id);
      aplicarTicket(t, linea.id);
      const nueva = t.lineas.find((l) => l.id === linea.id);
      setMensaje({ tipo: 'info', texto: nueva?.tipoPrecio === 'mayoreo' ? 'Precio de mayoreo aplicado' : 'Precio normal aplicado' });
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

  const abrirPendiente = () => {
    void cola.current.then(() => {
      if (!ticketRef.current || ticketRef.current.lineas.length === 0) {
        setMensaje({ tipo: 'aviso', texto: 'No hay productos que dejar pendientes.' });
        return;
      }
      setModal({ tipo: 'pendiente' });
    });
  };

  const abrirMovimiento = (movimiento: 'entrada' | 'salida') => {
    if (!puede('caja.movimientos')) {
      setMensaje({ tipo: 'aviso', texto: 'No tienes permiso para registrar movimientos de efectivo.' });
      return;
    }
    setModal({ tipo: 'efectivo', movimiento });
  };

  /** Tras cobrar o cancelar: activa el siguiente ticket abierto del turno, o crea uno vacio si no queda ninguno. */
  const activarSiguiente = async (cerradoId: number) => {
    const lista = await window.posAPI.tickets.enEspera();
    const siguiente = lista.find((t) => t.id !== cerradoId);
    activarTicket(siguiente ? await window.posAPI.tickets.obtener(siguiente.id) : await window.posAPI.tickets.nuevo());
    setModal(null);
    await contarEspera();
  };

  const alCobrar = (r: CobroResultado) => {
    setModal(null);
    setMensaje(r.avisoImpresion ? { tipo: 'aviso', texto: r.avisoImpresion } : null);
    pitido('ok');
    void window.posAPI.tickets.ultimaVenta().then(setUltima).catch(() => undefined);
    void encolar(() => activarSiguiente(r.ticketId));
  };

  /**
   * Cambia el ticket activo a otro abierto. Solo se llama dentro de la cola.
   * El ticket que se deja: con lineas pasa a espera (conserva su alias); vacio se descarta.
   */
  const cambiarA = async (destinoId: number) => {
    const actual = ticketRef.current;
    if (actual?.id === destinoId) return;
    if (actual) {
      if (actual.lineas.length > 0) await window.posAPI.tickets.ponerEnEspera(actual.id, actual.aliasEspera ?? '');
      else await window.posAPI.tickets.descartarVacio(actual.id);
    }
    activarTicket(await window.posAPI.tickets.obtener(destinoId));
    setMensaje(null);
    setModal(null);
    await contarEspera();
  };

  /** F5: rota al siguiente ticket abierto del turno, en orden de creacion; al final vuelve al primero. */
  const ciclarTicket = () =>
    encolar(async () => {
      const actual = ticketRef.current;
      const lista = await window.posAPI.tickets.enEspera();
      const ids = [...lista.map((t) => t.id), ...(actual ? [actual.id] : [])];
      const abiertos = [...new Set(ids)].sort((a, b) => a - b);
      if (abiertos.length < 2) {
        setMensaje({ tipo: 'aviso', texto: 'No hay otros tickets abiertos.' });
        return;
      }
      const i = actual ? abiertos.indexOf(actual.id) : -1;
      await cambiarA(abiertos[(i + 1) % abiertos.length]);
    });

  const cancelarTicketActual = () => {
    void encolar(async () => {
      const t = ticketRef.current;
      if (!t) {
        setMensaje({ tipo: 'aviso', texto: 'No hay un ticket que cancelar.' });
        return;
      }
      if (t.lineas.length === 0) {
        await window.posAPI.tickets.descartarVacio(t.id);
        await activarSiguiente(t.id);
        return;
      }
      const ok = await confirmar({
        titulo: 'Cancelar ticket',
        mensaje: `¿Cancelar el ticket actual (${t.lineas.length} línea(s) por ${formatoMoneda(t.totales.totalCentavos)})?`,
        confirmar: 'Cancelar ticket',
        cancelar: 'Volver',
        foco: () => inputRef.current,
      });
      if (!ok) return;
      await window.posAPI.tickets.cancelar(t.id, 'Cancelado en caja');
      await activarSiguiente(t.id);
      setMensaje({ tipo: 'info', texto: 'Ticket cancelado' });
    });
  };

  const reimprimirUltimo = () => {
    if (!ultima) return;
    window.posAPI.tickets
      .reimprimir(ultima.ticketId)
      .then(() => setMensaje({ tipo: 'info', texto: `Ticket ${formatoFolio(ultima.serie, ultima.folio)} reimpreso` }))
      .catch((e) => setMensaje({ tipo: 'error', texto: mensajeError(e) }));
  };

  const atajoCajon = usarAtajoCajon();
  const abrirCajon = () => {
    void abrirCajonManual(puede('caja.abrir_cajon')).then((aviso) => aviso && setMensaje(aviso));
  };

  // Modo 'f12' (main decide): una vez por cada apertura del cobro, sin esperar al cajon
  const cobroAbierto = modal?.tipo === 'cobro';
  useEffect(() => {
    if (!cobroAbierto || !ticketRef.current) return;
    window.posAPI.caja
      .abrirCajonAlCobrar(ticketRef.current.id)
      .catch((e) => setMensaje({ tipo: 'aviso', texto: `No se abrió el cajón: ${mensajeError(e)}` }));
  }, [cobroAbierto]);

  // ------------------------------------------------------------------
  // Teclado: mapa Eleventa. Los modales abiertos bloquean todo este mapa.
  // ------------------------------------------------------------------
  const sinTexto = () => (inputRef.current?.value ?? '') === '';
  usarAtajos(
    {
      F1: () => inputRef.current?.focus(),
      F5: () => {
        void ciclarTicket();
      },
      F6: abrirPendiente,
      F7: () => abrirMovimiento('entrada'),
      F8: () => abrirMovimiento('salida'),
      F10: () => setModal({ tipo: 'buscar' }),
      F11: alternarMayoreo,
      F12: abrirCobro,
      Insert: () => setModal({ tipo: 'varios' }),
      'Ctrl+P': () => setModal({ tipo: 'comun' }),
      // Con texto en el input, Supr / + / - editan el texto como siempre
      Delete: () => (sinTexto() ? quitarLinea() : false),
      '+': () => (sinTexto() ? cambiarCantidad(1) : false),
      '-': () => (sinTexto() ? cambiarCantidad(-1) : false),
      ArrowDown: () => setSel((s) => Math.min(s + 1, (ticketRef.current?.lineas.length ?? 0) - 1)),
      ArrowUp: () => setSel((s) => Math.max(s - 1, 0)),
      Escape: () => {
        setEntrada('');
        setMensaje(null);
      },
      Cajon: abrirCajon,
    } satisfies Partial<Record<TeclaPePOS | 'Cajon', Manejador>>,
    { nivel: 1, activo: activa && !!sesion.turno },
  );

  // ------------------------------------------------------------------
  if (!sesion.turno) {
    return (
      <div className="login" hidden={!activa}>
        <div className="panel">
          <h2>No hay turno abierto</h2>
          <p className="tenue">Abre un turno con el fondo de caja para empezar a vender.</p>
          <button className="btn btn-ok btn-grande" autoFocus onClick={onIrTurno}>
            Ir a Corte / Turno
          </button>
        </div>
      </div>
    );
  }

  const totales = ticket?.totales;
  const lineaSel = ticket?.lineas[sel] ?? null;
  const otros = espera.filter((t) => t.id !== ticket?.id);
  // Pestanas de tickets abiertos, en orden de creacion; el ticket actual (aun sin guardar) va al final
  const pestanas = [
    ...otros.map((t) => ({ id: t.id as number | null, alias: t.alias, actual: false })),
    { id: ticket?.id ?? null, alias: ticket?.aliasEspera ?? null, actual: true },
  ].sort((a, b) => (a.id ?? Infinity) - (b.id ?? Infinity));
  const sugerenciaAlias = ticket?.aliasEspera ?? `Cliente ${otros.length + 1}`;

  return (
    <div className="caja" hidden={!activa} onMouseUp={refocoSuave}>
      <section className="captura">
        <label className="captura-etiqueta" htmlFor="codigo-producto">
          Código del Producto:
        </label>
        <input
          id="codigo-producto"
          ref={inputRef}
          className="escaner"
          placeholder="Escanea · cantidad*código"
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
          onBlur={refocoSuave}
        />
        <button className="btn btn-ok btn-agregar" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={procesarEntrada}>
          <Icono de={PlusCircle} />
          <kbd>ENTER</kbd>Agregar Producto
        </button>
      </section>

      <div className="toast-zona" role="status" aria-live="polite">
        {mensaje && (
          <div className={`toast ${mensaje.tipo}`} onMouseDown={(e) => e.preventDefault()} onClick={() => setMensaje(null)}>
            {mensaje.texto}
          </div>
        )}
      </div>

      <section className="toolbar-venta" aria-label="Acciones de la venta">
        <BotonTecla tecla="INS" texto="Varios" icono={Layers} onClick={() => setModal({ tipo: 'varios' })} />
        <BotonTecla tecla="CTRL+P" texto="Art. Común" icono={FilePlus2} onClick={() => setModal({ tipo: 'comun' })} />
        <BotonTecla tecla="F10" texto="Buscar" icono={Search} onClick={() => setModal({ tipo: 'buscar' })} />
        <BotonTecla tecla="F11" texto="Mayoreo" icono={Tag} activa={lineaSel?.tipoPrecio === 'mayoreo'} deshabilitado={!lineaSel} onClick={alternarMayoreo} />
        <BotonTecla tecla="F7" texto="Entradas" icono={ArrowDownLeft} tono="acento" onClick={() => abrirMovimiento('entrada')} />
        <BotonTecla tecla="F8" texto="Salidas" icono={ArrowUpRight} tono="ambar" onClick={() => abrirMovimiento('salida')} />
        <BotonTecla tecla="DEL" texto="Borrar Art." icono={Trash2} peligro deshabilitado={!lineaSel} onClick={quitarLinea} />
        <span className="toolbar-ayuda tenue">
          <kbd>↑</kbd>
          <kbd>↓</kbd> seleccionar · <kbd>+</kbd>
          <kbd>-</kbd> cantidad
        </span>
      </section>

      <AccesoRapido onElegir={elegirProducto} version={versionDatos} />

      <div className="tabs-tickets" role="tablist" aria-label="Tickets abiertos">
        {pestanas.map((p, i) => (
          <button
            key={p.id ?? 'nuevo'}
            role="tab"
            aria-selected={p.actual}
            className={`tab-ticket${p.actual ? ' activa' : ''}`}
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (!p.actual && p.id !== null) {
                const destino = p.id;
                void encolar(() => cambiarA(destino));
              }
            }}
          >
            {p.alias ?? `Ticket ${i + 1}`}
          </button>
        ))}
      </div>

      <TicketTabla lineas={ticket?.lineas ?? []} seleccion={sel} onSeleccionar={setSel} onEditarCantidad={editarCantidad} />

      <footer className="pie-caja">
        <div className="pie-izq">
          <div className="contador-ticket">
            <span>
              <strong className="num">{formatoCantidad(totales?.articulos ?? 0)}</strong> Productos en la venta actual.
            </span>
            {otros.length > 0 && <span className="aviso-texto">{otros.length} en espera</span>}
          </div>
          <div className="pie-botones">
            <BotonTecla tecla="F5" texto="Cambiar" icono={ArrowLeftRight} onClick={() => void ciclarTicket()} />
            <BotonTecla tecla="F6" texto="Pendiente" icono={Clock} onClick={abrirPendiente} />
            <button
              className="btn btn-tecla btn-cancelar"
              tabIndex={-1}
              disabled={!puede('ventas.cancelar') || !ticket}
              onMouseDown={(e) => e.preventDefault()}
              onClick={cancelarTicketActual}
            >
              <Icono de={XCircle} tono="rojo" />
              Cancelar Ticket
            </button>
          </div>
          <div className="ultima-venta" aria-label="Última venta">
            <span className="ultima-titulo">Último Ticket{ultima ? ` ${formatoFolio(ultima.serie, ultima.folio)}` : ''}</span>
            <div className="ultima-dato">
              <span className="etiqueta">Total</span>
              <span className="num">{formatoMoneda(ultima?.totalCentavos ?? 0)}</span>
            </div>
            <div className="ultima-dato">
              <span className="etiqueta">Pagó Con</span>
              <span className="num">{formatoMoneda(ultima?.pagoConCentavos ?? 0)}</span>
            </div>
            <div className="ultima-dato cambio">
              <span className="etiqueta">Cambio</span>
              <span className="num">{formatoMoneda(ultima?.cambioCentavos ?? 0)}</span>
            </div>
            <button
              className="btn btn-tecla"
              tabIndex={-1}
              disabled={!puede('caja.abrir_cajon')}
              onMouseDown={(e) => e.preventDefault()}
              title={atajoCajon ? `Abrir cajón (${atajoCajon})` : 'Abrir cajón'}
              onClick={abrirCajon}
            >
              <Icono de={Inbox} />
              {atajoCajon && <kbd>{atajoCajon}</kbd>}
              Abrir cajón
            </button>
          </div>
        </div>

        <div className="pie-der">
          <div className="pie-der-fila">
          <button className="btn-cobrar" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={abrirCobro}>
            <Icono de={Banknote} tam={28} />
            <kbd>F12</kbd>Cobrar
          </button>
          <div className="total-display" aria-label="Total a pagar">
            <span className="total-etiqueta">Total a pagar</span>
            <span className="total-monto num">{formatoMoneda(totales?.totalCentavos ?? 0)}</span>
            <span className="total-moneda">MXN</span>
          </div>
          </div>
          <div className="pie-sec-fila">
          <button className="btn pie-sec" tabIndex={-1} disabled={!ultima} onMouseDown={(e) => e.preventDefault()} onClick={reimprimirUltimo}>
            <Icono de={Printer} />
            Reimprimir Último Ticket
          </button>
          <button className="btn pie-sec" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => setModal({ tipo: 'ventasdia' })}>
            <Icono de={FileText} />
            Ventas del Día y Devoluciones
          </button>
          </div>
        </div>
      </footer>

      {modal?.tipo === 'buscar' && (
        <BuscadorModal textoInicial={modal.texto} onElegir={elegirProducto} onCerrar={() => setModal(null)} />
      )}
      {modal?.tipo === 'granel' && (
        <GranelModal
          producto={modal.producto}
          reemplaza={modal.lineaId !== undefined}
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
      {modal?.tipo === 'similar' && (
        <CodigoSimilarModal
          codigo={modal.codigo}
          sugerencia={modal.sugerencia}
          puedeEditar={puede('productos.editar')}
          onCerrar={() => setModal(null)}
          onAgregar={(actualizar) => agregarSugerido(modal.codigo, modal.cantidad, modal.sugerencia, actualizar)}
        />
      )}
      {modal?.tipo === 'varios' && (
        <VariosModal
          linea={lineaSel}
          onCerrar={() => setModal(null)}
          onSiguiente={(cantidad) => {
            setModal(null);
            setEntrada(`${cantidad}*`); // el siguiente codigo escaneado se multiplica (cantidad*codigo)
          }}
          onLinea={(cantidad) => {
            const linea = lineaSel;
            setModal(null);
            if (!linea) return;
            void encolar(async () => {
              aplicarTicket(await window.posAPI.tickets.establecerCantidad(linea.id, cantidad * linea.factor), linea.id);
            });
          }}
        />
      )}
      {modal?.tipo === 'comun' && (
        <ArticuloComunModal
          onCerrar={() => setModal(null)}
          onAceptar={async (descripcion, precioCentavos, cantidad) => {
            await cola.current;
            const r = await window.posAPI.tickets.agregarComun({
              ticketId: ticketRef.current?.id ?? null,
              descripcion,
              precioCentavos,
              cantidad,
            });
            if (r.tipo === 'agregado') aplicarTicket(r.ticket, r.lineaId);
            setMensaje(null);
            setModal(null);
          }}
        />
      )}
      {modal?.tipo === 'cobro' && ticket && (
        <CobroModal ticket={ticket} puedeCredito={puede('clientes.ver')} onCobrado={alCobrar} onCerrar={() => setModal(null)} />
      )}
      {modal?.tipo === 'pendiente' && (
        <PendienteModal
          sugerencia={sugerenciaAlias}
          onCerrar={() => setModal(null)}
          onAceptar={async (alias) => {
            const ok = await encolar(async () => {
              const actual = ticketRef.current;
              if (!actual || actual.lineas.length === 0) throw new Error('No hay productos que dejar pendientes.');
              await window.posAPI.tickets.ponerEnEspera(actual.id, alias);
              activarTicket(await window.posAPI.tickets.nuevo());
              setModal(null);
              setMensaje({ tipo: 'info', texto: 'Ticket dejado pendiente. Puedes volver a él con F5 o con su pestaña.' });
              await contarEspera();
            });
            if (!ok) throw new Error('No se pudo dejar el ticket pendiente.');
          }}
        />
      )}
      {modal?.tipo === 'efectivo' && (
        <MovimientoEfectivoModal
          tipo={modal.movimiento}
          onCerrar={() => setModal(null)}
          onRegistrado={(texto, avisoCajon) => {
            setModal(null);
            setMensaje(avisoDeMovimiento(texto, avisoCajon));
          }}
        />
      )}
      {modal?.tipo === 'ventasdia' && <VentasDiaModal puedeDevolver={puede('ventas.cancelar')} onCerrar={() => setModal(null)} />}
      {dialogo}
    </div>
  );
}
