import { useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import BuscadorCatalogoModal from './BuscadorCatalogoModal';
import Icono from './Icono';
import type { OpcionCatalogo } from '../types/pos';

interface Props {
  /** Texto de la etiqueta del campo ("Marca") */
  etiqueta: string;
  /** "marca" / "departamento" para el alta rapida */
  entidad: string;
  /** Texto cuando no hay valor ("Sin marca") */
  vacio: string;
  opciones: OpcionCatalogo[];
  valor: OpcionCatalogo | null;
  onCambiar: (valor: OpcionCatalogo | null) => void;
  onCrear: (nombre: string) => Promise<OpcionCatalogo>;
}

/**
 * Campo con aspecto de input que abre un buscador modal en lugar de un
 * <select> largo. Teclado: Enter/Espacio abre, escribir una letra abre el
 * buscador ya filtrado, Supr/Retroceso quita el valor.
 * Va en un <div> y no en un <label>: el label reenviaria al boton los clics
 * hechos dentro del modal y lo volveria a abrir.
 */
export default function SelectorCatalogo({ etiqueta, entidad, vacio, opciones, valor, onCambiar, onCrear }: Props) {
  const [abierto, setAbierto] = useState<string | null>(null);
  const boton = useRef<HTMLButtonElement>(null);
  // Al cerrar el buscador el foco regresa al campo para seguir con el teclado
  const cerrar = () => {
    setAbierto(null);
    window.setTimeout(() => boton.current?.focus(), 0);
  };

  return (
    <div className="campo">
      <span>{etiqueta}</span>
      <div className="selector">
        <button
          ref={boton}
          type="button"
          className={`selector-campo${valor ? ' con-valor' : ''}`}
          title={`Elegir ${entidad}`}
          onClick={() => setAbierto('')}
          onKeyDown={(e) => {
            if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.altKey && !e.metaKey) {
              e.preventDefault();
              setAbierto(e.key);
            } else if ((e.key === 'Delete' || e.key === 'Backspace') && valor) {
              e.preventDefault();
              onCambiar(null);
            }
          }}
        >
          <Icono de={Search} tam={15} />
          <span className={`selector-valor${valor ? '' : ' tenue'}`}>{valor?.nombre ?? vacio}</span>
        </button>
        {valor && (
          <button
            type="button"
            className="selector-limpiar"
            tabIndex={-1}
            title={`Quitar ${entidad} (Supr)`}
            onClick={() => onCambiar(null)}
          >
            <Icono de={X} tam={15} />
          </button>
        )}
      </div>
      {abierto !== null && (
        <BuscadorCatalogoModal
          titulo={etiqueta}
          entidad={entidad}
          opciones={opciones}
          textoInicial={abierto}
          seleccionadoId={valor?.id ?? null}
          onCrear={onCrear}
          onElegir={(o) => {
            onCambiar(o);
            cerrar();
          }}
          onCerrar={cerrar}
        />
      )}
    </div>
  );
}
