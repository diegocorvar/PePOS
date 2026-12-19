import { useCallback, useRef, useState } from 'react';
import AnaliticaProductos from '../components/productos/AnaliticaProductos';
import CatalogosAdmin from '../components/productos/CatalogosAdmin';
import PromocionesAdmin from '../components/productos/PromocionesAdmin';
import { usarConfirmacion } from '../components/ConfirmModal';
import { usarAtajos } from '../utils/atajos';
import { elegirBuscador, enfocarBuscador } from '../utils/buscadorPantalla';
import { PREGUNTA_DESCARTAR } from '../utils/edicionProducto';
import { accionCambioPestana, mapaPestanas, pestanasProductos, tituloPestana, type SubPestanaProductos } from '../utils/subpestanas';
import type { Sesion } from '../types/pos';
import CatalogoPage from './CatalogoPage';

interface Props {
  sesion: Sesion;
  /** La pantalla permanece montada al cambiar de modulo: conserva borrador, seleccion y filtros. */
  activa: boolean;
  /** Avisa si el catalogo tiene cambios sin guardar (punto indicador en la pestana) */
  onBorrador: (hayBorrador: boolean) => void;
}

/**
 * F3 Productos en sub-pestanas (mismo patron que Corte). `Catalogo` nunca se desmonta: al cambiar de
 * sub-pestana solo se oculta con display:none, asi un borrador de producto o variante sin guardar sobrevive.
 * Las demas se montan al abrirlas. Al volver a `Catalogo`, su efecto de reactivacion recarga marcas,
 * departamentos y proveedores sin tocar los campos en edicion.
 * Ctrl+1..N cambia de sub-pestana y Ctrl+E lleva al buscador de la que esta a la vista.
 */
export default function ProductosPage({ sesion, activa, onBorrador }: Props) {
  const [sub, setSub] = useState<SubPestanaProductos>('catalogo');
  // Las graficas incluyen costos y ganancia: mismo criterio de acceso que las de Corte
  const verAnalitica = sesion.permisos.includes('caja.corte') || sesion.permisos.includes('reportes.ver');
  const pestanas = pestanasProductos(verAnalitica);
  const actual = pestanas.some((p) => p.id === sub) ? sub : 'catalogo';
  const alBorrador = useCallback((b: boolean) => onBorrador(b), [onBorrador]);
  const raiz = useRef<HTMLDivElement>(null);
  /** Hay una promocion a medio capturar: es lo unico que se pierde al cambiar de sub-pestana (Catalogo se conserva) */
  const [capturaPromo, setCapturaPromo] = useState(false);
  const { confirmar, dialogo } = usarConfirmacion();

  const irASub = async (destino: SubPestanaProductos) => {
    const accion = accionCambioPestana(actual, destino, actual === 'promociones' && capturaPromo);
    if (accion === 'nada' || (accion === 'preguntar' && !(await confirmar(PREGUNTA_DESCARTAR)))) return;
    setSub(destino);
  };
  const irAlBuscador = (): false | void => {
    const campo = elegirBuscador(
      [...(raiz.current?.querySelectorAll<HTMLInputElement>('input[data-buscador]') ?? [])],
      (c) => c.offsetParent !== null,
      (c) => c.closest('.cat-columna')?.contains(document.activeElement) === true,
    );
    if (!enfocarBuscador(campo)) return false;
  };
  // Los modales y dialogos (nivel 2) bloquean estas teclas
  usarAtajos({ ...mapaPestanas(pestanas, (id) => void irASub(id)), 'Ctrl+E': irAlBuscador }, { nivel: 1, activo: activa });

  return (
    <div ref={raiz} className="corte-pagina" hidden={!activa}>
      <div className="subtabs" role="tablist" aria-label="Secciones de productos">
        {pestanas.map((p, i) => (
          <button
            key={p.id}
            role="tab"
            title={tituloPestana(p.etiqueta, i)}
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
        {actual === 'promociones' && <PromocionesAdmin sesion={sesion} onCaptura={setCapturaPromo} />}
        {actual === 'catalogos' && <CatalogosAdmin sesion={sesion} />}
        {actual === 'graficas' && <AnaliticaProductos />}
      </div>
      {dialogo}
    </div>
  );
}
