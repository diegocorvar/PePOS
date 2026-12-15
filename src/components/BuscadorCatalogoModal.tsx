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
  onCrear: (nombre: string) => Promise<OpcionCatalogo>;
  onCerrar: () => void;
}

/**
 * Buscador de un catalogo corto (marcas, departamentos). Filtra en memoria
 * sin acentos ni mayusculas; si el texto no existe ofrece crearlo al final de
 * la lista. ↑/↓ + Enter o clic; el alta se guarda en SQLite y se elige sola.
 */
export default function BuscadorCatalogoModal({
  titulo,
  entidad,
  opciones,
  textoInicial = '',
  seleccionadoId,
  onElegir,
  onCrear,
  onCerrar,
}: Props) {
  const [texto, setTexto] = useState(textoInicial);
  const [sel, setSel] = useState(() =>
    textoInicial === '' ? Math.max(0, opciones.findIndex((o) => o.id === seleccionadoId)) : 0,
  );
  const [creando, setCreando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const filaSel = useRef<HTMLDivElement>(null);

  const limpio = texto.trim().replace(/\s+/g, ' ');
  const clave = normalizarBusqueda(limpio);
  const filtradas = useMemo(
    () => (clave === '' ? opciones : opciones.filter((o) => normalizarBusqueda(o.nombre).includes(clave))),
    [opciones, clave],
  );
  const puedeCrear = clave !== '' && !opciones.some((o) => normalizarBusqueda(o.nombre) === clave);
  const total = filtradas.length + (puedeCrear ? 1 : 0);

  useEffect(() => {
    filaSel.current?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const elegir = async (i: number) => {
    if (i < filtradas.length) {
      onElegir(filtradas[i]);
      return;
    }
    if (!puedeCrear || creando) return;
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
        placeholder="Buscar, o escribir un nombre nuevo…"
        maxLength={60}
        value={texto}
        disabled={creando}
        onChange={(e) => {
          setTexto(e.target.value);
          setSel(0);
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
        {filtradas.map((o, i) => (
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
        ))}
        {puedeCrear && (
          <div
            ref={sel === filtradas.length ? filaSel : undefined}
            role="option"
            aria-selected={sel === filtradas.length}
            className={`opcion crear${sel === filtradas.length ? ' sel' : ''}`}
            onMouseDown={(e) => {
              e.preventDefault();
              void elegir(filtradas.length);
            }}
          >
            <Icono de={Plus} tono="acento" />
            <span className="opcion-texto">
              {creando ? 'Guardando…' : `Crear ${entidad} “${limpio}”`}
            </span>
          </div>
        )}
        {total === 0 && <div className="vacio">Escribe un nombre para darlo de alta.</div>}
      </div>
    </Modal>
  );
}
