// Piezas compartidas por los modales de captura rapida de F4 (Cambiar precios y Entrada rapida):
// busqueda por lector de codigos o por nombre con teclado, y el historial de la sesion del modal.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProductoListado } from '../types/pos';
import { formatoCantidad, formatoMoneda } from '../utils/format';
import { FILTROS_INICIALES } from '../utils/filtrosProductos';
import { mensajeError, pitido } from '../utils/ui';

const MAX_RESULTADOS = 40;
const ESPERA_MS = 120;

export interface BusquedaRapida {
  texto: string;
  setTexto: (t: string) => void;
  resultados: ProductoListado[];
  sel: number;
  setSel: (fn: (s: number) => number) => void;
  /** Error de la busqueda ("Sin coincidencias…") */
  aviso: string | null;
  /** Producto a elegir con Enter: el resaltado, o (si los resultados aun no llegan, ej. lector de codigos) la primera coincidencia. */
  elegirActual: () => Promise<ProductoListado | null>;
  /** Vacia texto y resultados (queda listo para el siguiente producto) */
  reiniciar: () => void;
  /** Hay algo escrito: Esc lo borra antes de cerrar el modal */
  conTexto: boolean;
}

/**
 * Estado de la busqueda del modal. Vive en el modal (no en el buscador) para que Esc pueda saber si hay una
 * lista abierta. Un codigo exacto va primero en los resultados (lo ordena SQLite); el lector manda Enter
 * enseguida, asi que Enter no espera el retardo de la busqueda: consulta de inmediato si hace falta.
 */
export function usarBusquedaRapida(): BusquedaRapida {
  const [texto, setTextoEstado] = useState('');
  const [resultados, setResultados] = useState<ProductoListado[]>([]);
  const [consultado, setConsultado] = useState('');
  const [sel, setSelEstado] = useState(0);
  const [aviso, setAviso] = useState<string | null>(null);
  const consulta = useRef(0);
  const ocupado = useRef(false);

  const consultar = useCallback(
    async (t: string) => (await window.posAPI.productos.listar({ ...FILTROS_INICIALES, texto: t })).productos.slice(0, MAX_RESULTADOS),
    [],
  );

  useEffect(() => {
    const id = ++consulta.current;
    const limpio = texto.trim();
    if (limpio === '') {
      setResultados([]);
      setConsultado('');
      return;
    }
    const t = window.setTimeout(() => {
      consultar(limpio)
        .then((r) => {
          if (id !== consulta.current) return;
          setResultados(r);
          setConsultado(limpio);
          setSelEstado(0);
        })
        .catch((e) => id === consulta.current && setAviso(mensajeError(e)));
    }, ESPERA_MS);
    return () => window.clearTimeout(t);
  }, [texto, consultar]);

  const setTexto = useCallback((t: string) => {
    setTextoEstado(t);
    setAviso(null);
  }, []);

  const elegirActual = useCallback(async (): Promise<ProductoListado | null> => {
    const limpio = texto.trim();
    if (limpio === '' || ocupado.current) return null;
    ocupado.current = true;
    try {
      let lista = resultados;
      let i = sel;
      if (consultado !== limpio) {
        const id = ++consulta.current; // descarta el resultado del retardo que aun este pendiente
        lista = await consultar(limpio);
        if (id !== consulta.current) return null;
        setResultados(lista);
        setConsultado(limpio);
        i = 0;
      }
      const p = lista[i];
      if (!p) {
        pitido('error');
        setAviso(`Sin coincidencias para «${limpio}»`);
        return null;
      }
      return p;
    } catch (e) {
      setAviso(mensajeError(e));
      return null;
    } finally {
      ocupado.current = false;
    }
  }, [texto, resultados, sel, consultado, consultar]);

  const reiniciar = useCallback(() => {
    consulta.current++;
    setTextoEstado('');
    setResultados([]);
    setConsultado('');
    setSelEstado(0);
    setAviso(null);
  }, []);

  return {
    texto,
    setTexto,
    resultados,
    sel,
    setSel: (fn) => setSelEstado(fn),
    aviso,
    elegirActual,
    reiniciar,
    conTexto: texto !== '',
  };
}

interface BuscadorProps {
  b: BusquedaRapida;
  /** Dato que se muestra a la derecha de cada resultado */
  detalle: 'precios' | 'existencia';
  onElegir: (p: ProductoListado) => void;
}

/**
 * Input de escaner/busqueda (con foco automatico al montarse: al volver del paso 2 se vuelve a montar y
 * recupera el foco solo) y lista compacta navegable con ↑/↓ + Enter.
 */
export function BuscadorRapido({ b, detalle, onElegir }: BuscadorProps) {
  const fila = useRef<HTMLDivElement>(null);
  useEffect(() => {
    fila.current?.scrollIntoView({ block: 'nearest' });
  }, [b.sel]);

  const elegir = () => {
    void b.elegirActual().then((p) => p && onElegir(p));
  };

  return (
    <>
      <input
        autoFocus
        autoComplete="off"
        placeholder="Escanea código de barras o escribe nombre del producto…"
        maxLength={100}
        value={b.texto}
        onChange={(e) => b.setTexto(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            b.setSel((s) => Math.min(s + 1, b.resultados.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            b.setSel((s) => Math.max(s - 1, 0));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            if (!e.repeat) elegir();
          }
        }}
      />
      {b.aviso && <div className="mensaje error">{b.aviso}</div>}
      {b.resultados.length > 0 && (
        <div className="lista-opciones lista-rapida scroll" role="listbox" aria-label="Coincidencias">
          {b.resultados.map((p, i) => (
            <div
              key={p.id}
              ref={i === b.sel ? fila : undefined}
              role="option"
              aria-selected={i === b.sel}
              className={`opcion opcion-rapida${i === b.sel ? ' sel' : ''}${p.activo ? '' : ' tenue'}`}
              onMouseDown={(e) => {
                e.preventDefault();
                onElegir(p);
              }}
            >
              <div className="opcion-texto">
                {p.nombreCompleto}
                <div className="sub">{p.codigoPrincipal ?? 'sin código'}</div>
              </div>
              <div className="opcion-datos">
                {detalle === 'precios' ? (
                  <>
                    <div>{formatoMoneda(p.precioVentaCentavos)}</div>
                    <div className="sub">Costo {formatoMoneda(p.precioCostoCentavos)}</div>
                  </>
                ) : (
                  <>
                    <div className={p.controlaInventario && p.inventarioActual < 0 ? 'error-texto' : undefined}>
                      {p.controlaInventario ? formatoCantidad(p.inventarioActual, p.permiteDecimales) : '—'}
                    </div>
                    <div className="sub">{p.controlaInventario ? 'Existencia' : 'Sin inventario'}</div>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

export interface EntradaHistorial {
  id: number;
  texto: string;
}

/** Ultimos cambios de la sesion del modal (el mas reciente arriba), para dar certeza visual. */
export function HistorialRapido({ titulo, items }: { titulo: string; items: EntradaHistorial[] }) {
  if (items.length === 0) return null;
  return (
    <div className="historial-rapido">
      <div className="etiqueta">{titulo}</div>
      <ul>
        {items.map((h) => (
          <li key={h.id}>{h.texto}</li>
        ))}
      </ul>
    </div>
  );
}

/** Agrega al historial conservando solo los ultimos `max` (mas reciente primero). */
export function conHistorial(items: EntradaHistorial[], texto: string, max = 5): EntradaHistorial[] {
  const id = (items[0]?.id ?? 0) + 1;
  return [{ id, texto }, ...items].slice(0, max);
}
