import { useEffect, useMemo, useRef, useState } from 'react';
import { Star } from 'lucide-react';
import Icono from '../Icono';
import Modal from '../Modal';
import type { ProveedorOpcion } from '../../types/pos';
import { filtrarProveedores, type ProveedorEnFicha } from '../../utils/proveedoresFicha';

interface Props {
  /** Proveedores activos del catalogo al abrir (se copian: la sincronizacion no mueve la lista mientras esta abierto) */
  catalogo: ProveedorOpcion[];
  elegidos: ProveedorEnFicha[];
  onAceptar: (elegidos: ProveedorEnFicha[]) => void;
  onCerrar: () => void;
}

/**
 * Elegir varios proveedores de la variante: busqueda por nombre o telefono, casillas y el principal con la estrella.
 * Teclado: ↑↓ mover · Enter marca/desmarca · F12 aceptar · Esc cancela sin cambiar la ficha.
 */
export default function ProveedoresModal({ catalogo, elegidos, onAceptar, onCerrar }: Props) {
  const [opciones] = useState<ProveedorEnFicha[]>(() => {
    // Un proveedor ya vinculado pero desactivado sigue apareciendo para poder quitarlo
    const ids = new Set(catalogo.map((p) => p.id));
    const fuera = elegidos.filter((e) => !ids.has(e.proveedorId));
    return [...fuera, ...catalogo.map((p) => ({ proveedorId: p.id, nombre: p.nombre, telefono: p.telefono, esPrincipal: false }))];
  });
  const [marcados, setMarcados] = useState<Map<number, ProveedorEnFicha>>(
    () => new Map(elegidos.map((e) => [e.proveedorId, e])),
  );
  const [principal, setPrincipal] = useState<number | null>(() => elegidos.find((e) => e.esPrincipal)?.proveedorId ?? null);
  const [texto, setTexto] = useState('');
  const [sel, setSel] = useState(0);
  const filaSel = useRef<HTMLDivElement>(null);

  const visibles = useMemo(() => filtrarProveedores(opciones, texto), [opciones, texto]);

  useEffect(() => setSel(0), [texto]);
  useEffect(() => {
    filaSel.current?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const alternar = (p: ProveedorEnFicha) =>
    setMarcados((m) => {
      const n = new Map(m);
      if (n.has(p.proveedorId)) n.delete(p.proveedorId);
      else n.set(p.proveedorId, p);
      return n;
    });

  const hacerPrincipal = (p: ProveedorEnFicha) => {
    setMarcados((m) => (m.has(p.proveedorId) ? m : new Map(m).set(p.proveedorId, p)));
    setPrincipal(p.proveedorId);
  };

  const aceptar = () => {
    const lista = [...marcados.values()];
    const elegido = lista.some((p) => p.proveedorId === principal) ? principal : (lista[0]?.proveedorId ?? null);
    onAceptar(
      lista
        .map((p) => ({ ...p, esPrincipal: p.proveedorId === elegido }))
        .sort((a, b) => Number(b.esPrincipal) - Number(a.esPrincipal)),
    );
  };

  return (
    <Modal
      titulo="Proveedores de la variante"
      ayuda="↑↓ mover · Enter marcar · F12 aceptar · Esc cancelar"
      clase="mover"
      onCerrar={onCerrar}
      atajos={{ F12: aceptar }}
      pie={
        <>
          <span className="pie-izquierda tenue">
            {marcados.size === 0 ? 'Sin proveedores' : `${marcados.size} ${marcados.size === 1 ? 'elegido' : 'elegidos'}`}
          </span>
          <button type="button" className="btn" onClick={onCerrar}>
            Cancelar
          </button>
          <button type="button" className="btn btn-ok" onClick={aceptar}>
            Aceptar (F12)
          </button>
        </>
      }
    >
      <input
        autoFocus
        autoComplete="off"
        maxLength={80}
        placeholder="Buscar por nombre o teléfono…"
        aria-label="Buscar proveedor"
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setSel((s) => Math.max(0, Math.min(s + 1, visibles.length - 1)));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setSel((s) => Math.max(s - 1, 0));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            if (!e.repeat && visibles[sel]) alternar(visibles[sel]);
          }
        }}
      />
      <div className="lista-opciones lista-familias lista-proveedores scroll" role="listbox" aria-label="Proveedores" aria-multiselectable="true">
        {visibles.map((p, i) => {
          const marcado = marcados.has(p.proveedorId);
          const esPrincipal = marcado && p.proveedorId === principal;
          return (
            <div
              key={p.proveedorId}
              ref={i === sel ? filaSel : undefined}
              role="option"
              aria-selected={marcado}
              className={`opcion${i === sel ? ' sel' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setSel(i);
                alternar(p);
              }}
            >
              <input type="checkbox" tabIndex={-1} checked={marcado} readOnly aria-label={p.nombre} />
              <span className="opcion-texto">
                <strong>{p.nombre}</strong>
                {p.telefono && <span className="sub">{p.telefono}</span>}
              </span>
              <button
                type="button"
                tabIndex={-1}
                className={`btn btn-icono estrella${esPrincipal ? ' activa' : ''}`}
                title={esPrincipal ? 'Proveedor principal' : 'Hacer principal'}
                aria-label={esPrincipal ? 'Proveedor principal' : `Hacer principal a ${p.nombre}`}
                onClick={(e) => {
                  e.stopPropagation();
                  hacerPrincipal(p);
                }}
              >
                <Icono de={Star} />
              </button>
            </div>
          );
        })}
        {visibles.length === 0 && (
          <div className="vacio">
            {opciones.length === 0 ? 'No hay proveedores. Agrégalos en «Marcas, Deptos. y Proveedores».' : 'Sin coincidencias.'}
          </div>
        )}
      </div>
    </Modal>
  );
}
