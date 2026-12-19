import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Layers, PackagePlus } from 'lucide-react';
import Icono from '../Icono';
import Modal from '../Modal';
import type { FamiliaListado } from '../../types/pos';
import { detectarCaptura } from '../../utils/deteccionCaptura';
import { FILTROS_INICIALES, TIPOS_VENTA } from '../../utils/filtrosProductos';
import { mensajeError } from '../../utils/ui';

interface Props {
  /** Lo que se busco o escaneo sin encontrar nada */
  texto: string;
  onNuevo: () => void;
  onVariante: (familia: FamiliaListado) => void;
  onCerrar: () => void;
}

const MAX_FILAS = 60;

/**
 * «No se encontro»: crear un producto nuevo o una variante de otro. El modal tiene su propia busqueda y no escucha la
 * sincronizacion: lo escrito y el resultado marcado no cambian mientras esta abierto.
 */
export default function NuevoDesdeBusquedaModal({ texto, onNuevo, onVariante, onCerrar }: Props) {
  const captura = detectarCaptura(texto);
  const [buscando, setBuscando] = useState(false);
  // Un codigo que no existe no sirve para hallar al producto base: se empieza en blanco para escanear otra variante
  const [consulta, setConsulta] = useState(captura?.tipo === 'nombre' ? captura.nombre : '');
  const [resultados, setResultados] = useState<{ para: string; familias: FamiliaListado[] }>({ para: '', familias: [] });
  const [sel, setSel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const turno = useRef(0);
  const filaSel = useRef<HTMLDivElement>(null);
  const limpio = consulta.trim();

  const consultar = (q: string) => {
    const id = ++turno.current;
    if (q === '') {
      setResultados({ para: '', familias: [] });
      return;
    }
    // Tambien las deshabilitadas: agregarles una variante activa las reactiva
    window.posAPI.productos
      .listarFamilias({ ...FILTROS_INICIALES, texto: q, mostrarInactivos: true })
      .then((r) => {
        if (id !== turno.current) return;
        setResultados({ para: q, familias: r.familias.slice(0, MAX_FILAS) });
        setSel(0);
        setError(null);
      })
      .catch((e) => id === turno.current && setError(mensajeError(e)));
  };

  useEffect(() => {
    if (!buscando) return;
    const t = window.setTimeout(() => consultar(limpio), 150);
    return () => window.clearTimeout(t);
  }, [buscando, limpio]);

  useEffect(() => {
    filaSel.current?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const { para, familias } = resultados;

  return (
    <Modal
      titulo={buscando ? 'Variante de otro producto' : 'Nuevo producto o variante'}
      ayuda={buscando ? '↑↓ elegir · Enter aceptar · Esc cerrar' : 'Esc cerrar'}
      angosto={!buscando}
      clase={buscando ? 'mover' : undefined}
      onCerrar={onCerrar}
      pie={
        <>
          {buscando && (
            <button type="button" className="btn pie-izquierda" onClick={() => setBuscando(false)}>
              <Icono de={ArrowLeft} />
              Volver
            </button>
          )}
          <button type="button" className="btn" onClick={onCerrar}>
            Cancelar
          </button>
        </>
      }
    >
      <p className="mover-origen">
        {captura?.tipo === 'codigo' ? 'Código de barras: ' : 'Búsqueda: '}
        <strong>{texto}</strong>
      </p>
      {error && <div className="mensaje error">{error}</div>}

      {!buscando ? (
        <div className="opciones-alta">
          <button type="button" className="btn btn-grande" autoFocus onClick={onNuevo}>
            <Icono de={PackagePlus} tono="acento" />
            Nuevo producto
          </button>
          <span className="tenue">
            {captura?.tipo === 'codigo' ? 'Abre la ficha con ese código de barras ya capturado.' : 'Abre la ficha con ese nombre ya capturado.'}
          </span>
          <button type="button" className="btn btn-grande" onClick={() => setBuscando(true)}>
            <Icono de={Layers} tono="acento" />
            Variante de otro producto
          </button>
          <span className="tenue">Otro sabor o presentación de un producto que ya existe.</span>
        </div>
      ) : (
        <>
          <input
            autoFocus
            autoComplete="off"
            maxLength={100}
            placeholder="Escanea otra variante o escribe el nombre del producto…"
            aria-label="Buscar producto base"
            value={consulta}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setConsulta(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSel((s) => Math.max(0, Math.min(s + 1, familias.length - 1)));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSel((s) => Math.max(s - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                if (e.repeat) return;
                // El lector manda Enter antes de que llegue la busqueda: primero se muestra, el siguiente Enter elige
                if (para !== limpio) {
                  consultar(limpio);
                  e.currentTarget.select();
                } else if (familias[sel]) onVariante(familias[sel]);
              }
            }}
          />
          <div className="lista-opciones lista-familias scroll" role="listbox" aria-label="Productos base">
            {familias.map((f, i) => (
              <div
                key={f.familiaId}
                ref={i === sel ? filaSel : undefined}
                role="option"
                aria-selected={i === sel}
                className={`opcion${i === sel ? ' sel' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onVariante(f)}
              >
                <span className="opcion-texto">
                  <strong>{f.nombre}</strong>
                  <span className="sub">
                    {f.departamentoNombre ?? 'Sin depto.'} · {TIPOS_VENTA.find((t) => t.clave === f.tipoVenta)?.etiqueta} / {f.unidadClave}
                  </span>
                </span>
                <span className="opcion-datos sub">
                  {f.variantes.length} {f.variantes.length === 1 ? 'variante' : 'variantes'}
                </span>
              </div>
            ))}
            {familias.length === 0 && (
              <div className="vacio">
                {limpio === '' ? 'Escanea otra variante o escribe el nombre.' : para === limpio ? 'Sin coincidencias.' : 'Buscando…'}
              </div>
            )}
          </div>
        </>
      )}
    </Modal>
  );
}
