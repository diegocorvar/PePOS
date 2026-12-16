import { useCallback, useState } from 'react';
import CatalogosAdmin from '../components/productos/CatalogosAdmin';
import type { Sesion } from '../types/pos';
import CatalogoPage from './CatalogoPage';

interface Props {
  sesion: Sesion;
  /** La pantalla permanece montada al cambiar de modulo: conserva borrador, seleccion y filtros. */
  activa: boolean;
  /** Avisa si el catalogo tiene cambios sin guardar (punto indicador en la pestana) */
  onBorrador: (hayBorrador: boolean) => void;
}

type SubPestana = 'catalogo' | 'catalogos';

const SUBPESTANAS: { id: SubPestana; etiqueta: string }[] = [
  { id: 'catalogo', etiqueta: 'Catálogo' },
  { id: 'catalogos', etiqueta: 'Marcas, Deptos. y Proveedores' },
];

/**
 * F3 Productos en tres sub-pestanas (mismo patron que Corte). `Catalogo` nunca se desmonta: al cambiar de
 * sub-pestana solo se oculta con display:none, asi un borrador de producto o variante sin guardar sobrevive.
 * La otra se monta al abrirla. Al volver a `Catalogo`, su efecto de reactivacion recarga marcas,
 * departamentos y proveedores sin tocar los campos en edicion.
 */
export default function ProductosPage({ sesion, activa, onBorrador }: Props) {
  const [sub, setSub] = useState<SubPestana>('catalogo');
  const pestanas = SUBPESTANAS;
  const actual = sub;
  const alBorrador = useCallback((b: boolean) => onBorrador(b), [onBorrador]);

  return (
    <div className="corte-pagina" hidden={!activa}>
      <div className="subtabs" role="tablist" aria-label="Secciones de productos">
        {pestanas.map((p) => (
          <button
            key={p.id}
            role="tab"
            aria-selected={actual === p.id}
            className={`subtab${actual === p.id ? ' activa' : ''}`}
            onClick={() => setSub(p.id)}
          >
            {p.etiqueta}
          </button>
        ))}
      </div>
      <div className="corte-contenido">
        <div className="sub-panel" style={{ display: actual === 'catalogo' ? undefined : 'none' }}>
          <CatalogoPage sesion={sesion} activa={activa && actual === 'catalogo'} onBorrador={alBorrador} />
        </div>
        {actual === 'catalogos' && <CatalogosAdmin sesion={sesion} />}
      </div>
    </div>
  );
}
