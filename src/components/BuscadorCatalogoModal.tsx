import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Plus } from 'lucide-react';
import Modal from './Modal';
import Icono from './Icono';
import type { OpcionCatalogo } from '../types/pos';
import { mensajeError, normalizarBusqueda } from '../utils/ui';

interface Props {
  titulo: string;
  /** "marca" / "departamento": arma el texto `+ Crear marca "…"` */
  entidad: string;
  opciones: OpcionCatalogo[];
  textoInicial?: string;
  seleccionadoId: number | null;
  onElegir: (opcion: OpcionCatalogo) => void;
  /** Solo se usa si allowCreate es true */
  onCrear?: (nombre: string) => Promise<OpcionCatalogo>;
  /** false = modo solo consulta (filtros): no ofrece dar de alta registros. Por defecto true. */
  allowCreate?: boolean;
  /** Primera opcion fija ("Todas las marcas") que quita el filtro; requiere onElegirTodas */
  textoTodas?: string;
  onElegirTodas?: () => void;
  onCerrar: () => void;
}

/**
 * Buscador de un catalogo corto (marcas, departamentos). Filtra en memoria
 * sin acentos ni mayusculas; si el texto no existe ofrece crearlo al final de
 * la lista (salvo allowCreate=false, modo solo consulta). ↑/↓ + Enter o clic;
 * el alta se guarda en SQLite y se elige sola. Con textoTodas la primera fila
 * es fija y sirve para quitar un filtro.
 */
export default function BuscadorCatalogoModal({
  titulo,
  entidad,
  opciones,
  textoInicial = '',
  seleccionadoId,
  onElegir,
  onCrear,
  allowCreate = true,
  textoTodas,
  onElegirTodas,
  onCerrar,
}: Props) {
  const conTodas = textoTodas !== undefined && onElegirTodas !== undefined;
  // Las filas son: [Todas] + opciones filtradas + [Crear]. `sel` indexa esa lista completa.
  const desfase = conTodas ? 1 : 0;
  const [texto, setTexto] = useState(textoInicial);
  const [sel, setSel] = useState(() => {
    if (textoInicial !== '') return 0;
    const i = opciones.findIndex((o) => o.id === seleccionadoId);
    return i >= 0 ? i + desfase : 0;
  });
  const [creando, setCreando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const filaSel = useRef<HTMLDivElement>(null);

  const limpio = texto.trim().replace(/\s+/g, ' ');
  const clave = normalizarBusqueda(limpio);
  const filtradas = useMemo(
    () => (clave === '' ? opciones : opciones.filter((o) => normalizarBusqueda(o.nombre).includes(clave))),
    [opciones, clave],
  );
  const puedeCrear =
    allowCreate && onCrear !== undefined && clave !== '' && !opciones.some((o) => normalizarBusqueda(o.nombre) === clave);
  const total = desfase + filtradas.length + (puedeCrear ? 1 : 0);
  const indiceCrear = desfase + filtradas.length;

  useEffect(() => {
    filaSel.current?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const elegir = async (i: number) => {
    if (conTodas && i === 0) {
      onElegirTodas();
      return;
    }
    if (i < indiceCrear) {
      onElegir(filtradas[i - desfase]);
      return;
    }
    if (!puedeCrear || creando || !onCrear) return;
    setCreando(true);
    setError(null);
    try {
      onElegir(await onCrear(limpio));
    } catch (e) {
      setError(mensajeError(e));
      setCreando(false);
    }
  };

  return (
    <Modal titulo={titulo} ayuda="↑↓ elegir · Enter aceptar · Esc cerrar" angosto onCerrar={onCerrar}>
      <input
        autoFocus
        placeholder={allowCreate ? 'Buscar, o escribir un nombre nuevo…' : 'Buscar…'}
        maxLength={60}
        value={texto}
        disabled={creando}
        onChange={(e) => {
          setTexto(e.target.value);
          // Al escribir, la seleccion salta a la primera coincidencia (no a "Todas")
          setSel(e.target.value.trim() === '' ? 0 : desfase);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setSel((s) => Math.min(s + 1, total - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setSel((s) => Math.max(s - 1, 0));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            if (total > 0) void elegir(Math.min(sel, total - 1));
          }
        }}
      />
      {error && <div className="mensaje error">{error}</div>}
      <div className="lista-opciones lista-catalogo scroll" role="listbox" aria-label={titulo}>
        {conTodas && (
          <div
            ref={sel === 0 ? filaSel : undefined}
            role="option"
            aria-selected={sel === 0}
            className={`opcion opcion-todas${sel === 0 ? ' sel' : ''}`}
            onMouseDown={(e) => {
              e.preventDefault();
              void elegir(0);
            }}
          >
            <span className="opcion-texto">{textoTodas}</span>
            {seleccionadoId === null && <Icono de={Check} tono="acento" />}
          </div>
        )}
        {filtradas.map((o, j) => {
          const i = j + desfase;
          return (
            <div
              key={o.id}
              ref={i === sel ? filaSel : undefined}
              role="option"
              aria-selected={i === sel}
              className={`opcion${i === sel ? ' sel' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault();
                void elegir(i);
              }}
            >
              <span className="opcion-texto">{o.nombre}</span>
              {o.id === seleccionadoId && <Icono de={Check} tono="acento" />}
            </div>
          );
        })}
        {puedeCrear && (
          <div
            ref={sel === indiceCrear ? filaSel : undefined}
            role="option"
            aria-selected={sel === indiceCrear}
            className={`opcion crear${sel === indiceCrear ? ' sel' : ''}`}
            onMouseDown={(e) => {
              e.preventDefault();
              void elegir(indiceCrear);
            }}
          >
            <Icono de={Plus} tono="acento" />
            <span className="opcion-texto">
              {creando ? 'Guardando…' : `Crear ${entidad} “${limpio}”`}
            </span>
          </div>
        )}
        {filtradas.length === 0 && !puedeCrear && (
          <div className="vacio">
            {allowCreate ? 'Escribe un nombre para darlo de alta.' : 'Sin coincidencias.'}
          </div>
        )}
      </div>
    </Modal>
  );
}
