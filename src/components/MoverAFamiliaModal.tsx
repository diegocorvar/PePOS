import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, GitMerge } from 'lucide-react';
import CampoPresentacion, {
  presentacionDesdeDetalle,
  presentacionEntrada,
  presentacionVista,
  type ValorPresentacion,
} from './CampoPresentacion';
import Icono from './Icono';
import Modal from './Modal';
import type { FamiliaDestino, ProductoDetalle, ResultadoMover, TipoVenta } from '../types/pos';
import { motivoIncompatible } from '../utils/familias';
import { TIPOS_VENTA } from '../utils/filtrosProductos';
import { formatoCantidad } from '../utils/format';
import { mensajeError, normalizarBusqueda } from '../utils/ui';

interface Props {
  producto: ProductoDetalle;
  /** Clave de la unidad actual del producto ("PZA") */
  unidadClave: string;
  onMovido: (resultado: ResultadoMover) => void;
  onCerrar: () => void;
}

/** Filas dibujadas a la vez: con miles de familias, escribir sigue siendo instantaneo en el equipo destino */
const MAX_FILAS = 60;

const nombreTipo = (t: TipoVenta) => TIPOS_VENTA.find((x) => x.clave === t)?.etiqueta ?? t;
const conMarca = (marca: string | null, nombre: string) => [marca, nombre].filter(Boolean).join(' ');
const igual = (a: string | null, b: string | null) => (a ?? '').toLowerCase() === (b ?? '').toLowerCase();

/**
 * Convierte el producto en variante de otra familia, en dos pasos dentro del mismo modal:
 * 1) elegir la familia destino (buscador, ↑/↓ + Enter); 2) confirmar presentacion y sabor.
 */
export default function MoverAFamiliaModal({ producto, unidadClave, onMovido, onCerrar }: Props) {
  const [familias, setFamilias] = useState<FamiliaDestino[] | null>(null);
  const [texto, setTexto] = useState('');
  const [sel, setSel] = useState(0);
  const [destino, setDestino] = useState<FamiliaDestino | null>(null);
  const [pres, setPres] = useState<ValorPresentacion>(() => presentacionDesdeDetalle(producto));
  const [sabor, setSabor] = useState(producto.sabor ?? '');
  const [moviendo, setMoviendo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const filaSel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    window.posAPI.productos
      .familiasDestino()
      .then((r) => setFamilias(r.filter((f) => f.familiaId !== producto.familiaId)))
      .catch((e) => setError(mensajeError(e)));
  }, [producto.familiaId]);

  const indice = useMemo(
    () => (familias ?? []).map((f) => ({ f, clave: normalizarBusqueda(`${f.marca ?? ''} ${f.nombre} ${f.departamento ?? ''}`) })),
    [familias],
  );
  const coinciden = useMemo(() => {
    const palabras = normalizarBusqueda(texto).split(' ').filter(Boolean);
    return indice.filter((x) => palabras.every((p) => x.clave.includes(p))).map((x) => x.f);
  }, [indice, texto]);
  const visibles = coinciden.slice(0, MAX_FILAS);

  useEffect(() => {
    filaSel.current?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const elegir = (f: FamiliaDestino) => {
    setDestino(f);
    setError(null);
  };
  const volver = () => {
    setDestino(null);
    setError(null);
  };

  const motivo = destino && motivoIncompatible(producto, destino);
  const presTexto = presentacionVista(pres);
  const saborLimpio = sabor.trim().replace(/\s+/g, ' ');
  const repetida = destino?.variantes.find((v) => igual(v.presentacion, presTexto) && igual(v.sabor, saborLimpio || null));
  const nombreFinal = destino
    ? `${[destino.marca, destino.nombre, presTexto].filter(Boolean).join(' ')}${saborLimpio ? ` · ${saborLimpio}` : ''}`
    : '';

  /** Lo que cambia para el producto al pasar a la familia elegida */
  const cambios: string[] = [];
  if (destino) {
    const cambio = (campo: string, antes: string, despues: string) => {
      if (antes !== despues) cambios.push(`${campo}: ${antes} → ${despues}`);
    };
    cambio('Marca', producto.marca ?? 'Sin marca', destino.marca ?? 'Sin marca');
    cambio('Departamento', producto.departamento ?? 'Sin depto.', destino.departamento ?? 'Sin depto.');
    cambio('Tipo de venta', nombreTipo(producto.tipoVenta), nombreTipo(destino.tipoVenta));
    cambio('Unidad', unidadClave, destino.unidadClave);
    cambio('Controla inventario', producto.controlaInventario ? 'Sí' : 'No', destino.controlaInventario ? 'Sí' : 'No');
    if (!destino.activo && producto.activo) cambios.push('La familia destino está inactiva y se activará');
  }

  const mover = async (e: FormEvent) => {
    e.preventDefault();
    if (!destino || moviendo || motivo || repetida) return;
    setMoviendo(true);
    setError(null);
    try {
      const p = presentacionEntrada(pres);
      onMovido(
        await window.posAPI.productos.moverAFamilia({
          productoId: producto.id,
          familiaDestinoId: destino.familiaId,
          presentacionCantidad: p.cantidad,
          presentacionUnidad: p.unidad,
          presentacionTextoLibre: p.texto,
          sabor: saborLimpio || null,
        }),
      );
    } catch (err) {
      setError(mensajeError(err));
      setMoviendo(false);
    }
  };

  return (
    <Modal
      titulo="Hacer variante de otra familia"
      ayuda={destino ? 'Paso 2 de 2 · Esc regresar' : 'Paso 1 de 2 · ↑↓ elegir · Enter aceptar · Esc cerrar'}
      clase="mover"
      onCerrar={onCerrar}
      atajos={{ Escape: destino ? volver : onCerrar }}
      pie={
        <>
          {destino && (
            <button type="button" className="btn pie-izquierda" disabled={moviendo} onClick={volver}>
              <Icono de={ArrowLeft} />
              Cambiar familia
            </button>
          )}
          <button type="button" className="btn" onClick={onCerrar}>
            Cancelar
          </button>
          {destino && (
            <button type="submit" form="mover-a-familia" className="btn btn-ok" disabled={moviendo || !!motivo || !!repetida}>
              <Icono de={GitMerge} />
              {moviendo ? 'Moviendo…' : 'Mover a esta familia'}
            </button>
          )}
        </>
      }
    >
      <p className="mover-origen">
        Producto: <strong>{producto.nombreCompleto}</strong>
      </p>
      {error && <div className="mensaje error">{error}</div>}

      {!destino ? (
        <>
          <input
            autoFocus
            placeholder="Buscar familia por marca, nombre o departamento…"
            aria-label="Buscar familia destino"
            value={texto}
            onChange={(e) => {
              setTexto(e.target.value);
              setSel(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSel((s) => Math.max(0, Math.min(s + 1, visibles.length - 1)));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSel((s) => Math.max(s - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                if (visibles[sel]) elegir(visibles[sel]);
              }
            }}
          />
          <div className="lista-opciones lista-familias scroll" role="listbox" aria-label="Familias">
            {visibles.map((f, i) => (
              <div
                key={f.familiaId}
                ref={i === sel ? filaSel : undefined}
                role="option"
                aria-selected={i === sel}
                className={`opcion${i === sel ? ' sel' : ''}`}
                onClick={() => elegir(f)}
              >
                <span className="opcion-texto">
                  <strong>{conMarca(f.marca, f.nombre)}</strong>
                  {!f.activo && <span className="insignia inactivo">Inactivo</span>}
                  <span className="sub">
                    {f.departamento ?? 'Sin depto.'} · {nombreTipo(f.tipoVenta)} / {f.unidadClave}
                  </span>
                </span>
                <span className="opcion-datos sub">
                  {formatoCantidad(f.variantes.length)} {f.variantes.length === 1 ? 'variante' : 'variantes'}
                </span>
              </div>
            ))}
            {visibles.length === 0 && <div className="vacio">{familias ? 'Sin coincidencias.' : 'Cargando…'}</div>}
          </div>
          {coinciden.length > visibles.length && (
            <span className="tenue ayuda">
              Se muestran {formatoCantidad(visibles.length)} de {formatoCantidad(coinciden.length)}: escribe para acotar.
            </span>
          )}
        </>
      ) : (
        <form id="mover-a-familia" className="mover-paso" onSubmit={(e) => void mover(e)}>
          <div>
            <h3 className="mover-destino">{conMarca(destino.marca, destino.nombre)}</h3>
            <span className="sub">
              Ya tiene {formatoCantidad(destino.variantes.length)} {destino.variantes.length === 1 ? 'variante' : 'variantes'}:
            </span>
            <div className="chips-existentes">
              {destino.variantes.map((v, i) => (
                <span key={i} className={`chip-existente${v === repetida ? ' repetida' : ''}${v.activo ? '' : ' inactiva'}`}>
                  {[v.presentacion, v.sabor].filter(Boolean).join(' · ') || 'Única'}
                </span>
              ))}
            </div>
          </div>

          {motivo ? (
            <div className="mensaje error">No se puede mover: {motivo}</div>
          ) : (
            cambios.length > 0 && (
              <div className="mensaje aviso">
                Al moverlo cambiará:
                <ul>
                  {cambios.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              </div>
            )
          )}

          <div className="rejilla-2">
            <CampoPresentacion autoFocus valor={pres} onCambiar={(campo, v) => setPres((a) => ({ ...a, [campo]: v }))} />
            <label className="campo">
              <span>Sabor</span>
              <input maxLength={120} placeholder="Mango, Guayaba… (opcional)" value={sabor} onChange={(e) => setSabor(e.target.value)} />
            </label>
          </div>

          <div className="mover-vista" aria-live="polite">
            <span className="sub">Nombre final</span>
            <strong>{nombreFinal}</strong>
          </div>
          {repetida && <div className="mensaje error">Esa familia ya tiene esa presentación y sabor. Cambia alguno de los dos.</div>}
          <p className="tenue ayuda">Se conservarán su código de barras, precios, existencia e historial de ventas.</p>
        </form>
      )}
    </Modal>
  );
}
