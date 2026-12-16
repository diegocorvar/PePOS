import { useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import BuscadorCatalogoModal from './BuscadorCatalogoModal';
import Icono from './Icono';
import type { OpcionCatalogo } from '../types/pos';

interface Props {
  /** Etiqueta del filtro y titulo del modal ("Marca") */
  etiqueta: string;
  /** Texto del filtro sin valor ("todas") */
  vacio: string;
  /** Primera opcion fija del modal ("Todas las marcas") */
  textoTodas: string;
  opciones: OpcionCatalogo[];
  valorId: number | null;
  onCambiar: (id: number | null) => void;
  /** Destino del foco al cerrar el buscador; por defecto regresa al propio boton */
  onCerrado?: () => void;
}

/**
 * Filtro de lista con aspecto de boton tactil que abre el buscador modal en
 * modo solo consulta (sin alta de registros). Con valor activo se resalta en
 * cobalto suave y muestra una × (fuera del orden de Tab) para quitarlo.
 * Teclado: Enter/Espacio abre, una letra abre el buscador ya filtrado,
 * Supr/Retroceso quita el filtro.
 */
export default function FiltroCatalogo({ etiqueta, vacio, textoTodas, opciones, valorId, onCambiar, onCerrado }: Props) {
  const [abierto, setAbierto] = useState<string | null>(null);
  const boton = useRef<HTMLButtonElement>(null);
  const valor = opciones.find((o) => o.id === valorId) ?? null;
  const cerrar = () => {
    setAbierto(null);
    window.setTimeout(() => (onCerrado ? onCerrado() : boton.current?.focus()), 0);
  };

  return (
    <div className="filtro-selector">
      <button
        ref={boton}
        type="button"
        className={`filtro-campo${valorId !== null ? ' activo' : ''}`}
        title={`Filtrar por ${etiqueta.toLowerCase()}`}
        aria-label={etiqueta}
        onClick={() => setAbierto('')}
        onKeyDown={(e) => {
          if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.altKey && !e.metaKey) {
            e.preventDefault();
            setAbierto(e.key);
          } else if ((e.key === 'Delete' || e.key === 'Backspace') && valorId !== null) {
            e.preventDefault();
            onCambiar(null);
          }
        }}
      >
        <Icono de={Search} tam={15} />
        <span className="filtro-valor">
          {etiqueta}: {valor ? valor.nombre : valorId !== null ? '…' : vacio}
        </span>
      </button>
      {valorId !== null && (
        <button
          type="button"
          className="filtro-limpiar"
          tabIndex={-1}
          title={`Quitar filtro de ${etiqueta.toLowerCase()}`}
          aria-label={`Quitar filtro de ${etiqueta.toLowerCase()}`}
          onClick={() => onCambiar(null)}
        >
          <Icono de={X} tam={15} />
        </button>
      )}
      {abierto !== null && (
        <BuscadorCatalogoModal
          titulo={etiqueta}
          entidad={etiqueta.toLowerCase()}
          opciones={opciones}
          textoInicial={abierto}
          seleccionadoId={valorId}
          allowCreate={false}
          textoTodas={textoTodas}
          onElegirTodas={() => {
            onCambiar(null);
            cerrar();
          }}
          onElegir={(o) => {
            onCambiar(o.id);
            cerrar();
          }}
          onCerrar={cerrar}
        />
      )}
    </div>
  );
}
