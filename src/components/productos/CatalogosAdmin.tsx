import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pencil, Plus, Power, Trash2 } from 'lucide-react';
import type { EntradaCatalogo, EntradaCatalogoInput, Sesion, TipoCatalogo } from '../../types/pos';
import { compararTexto } from '../../utils/format';
import { mensajeError, normalizarBusqueda } from '../../utils/ui';
import { usarConfirmacion } from '../ConfirmModal';
import Icono from '../Icono';
import Modal from '../Modal';

interface Definicion {
  tipo: TipoCatalogo;
  titulo: string;
  singular: string;
  /** Genero gramatical del singular, para los textos ("Nueva marca" / "Nuevo departamento") */
  femenino: boolean;
  /** Que deja de pasar al desactivar */
  alDesactivar: string;
}

const COLUMNAS: Definicion[] = [
  { tipo: 'marca', titulo: 'Marcas', singular: 'marca', femenino: true, alDesactivar: 'ya no se podrá elegir para productos nuevos' },
  {
    tipo: 'departamento',
    titulo: 'Departamentos',
    singular: 'departamento',
    femenino: false,
    alDesactivar: 'ya no se podrá elegir para productos nuevos',
  },
  { tipo: 'proveedor', titulo: 'Proveedores', singular: 'proveedor', femenino: false, alDesactivar: 'ya no aparecerá al registrar pagos ni al elegir proveedor' },
];

interface Borrador {
  id?: number;
  nombre: string;
  telefono: string;
  direccion: string;
}

function FormularioCatalogo({ def, inicial, onGuardado, onCerrar }: { def: Definicion; inicial: Borrador; onGuardado: (e: EntradaCatalogo) => void; onCerrar: () => void }) {
  const [b, setB] = useState<Borrador>(inicial);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const cambiar = (parcial: Partial<Borrador>) => {
    setB((previo) => ({ ...previo, ...parcial }));
    setError(null);
  };

  const guardar = async () => {
    if (ocupado) return;
    if (b.nombre.trim() === '') return setError(`Escribe el nombre d${def.femenino ? 'e la' : 'el'} ${def.singular}`);
    setOcupado(true);
    const input: EntradaCatalogoInput = { id: b.id, nombre: b.nombre };
    if (def.tipo === 'proveedor') {
      input.telefono = b.telefono;
      input.direccion = b.direccion;
    }
    try {
      onGuardado(await window.posAPI.catalogosAdmin.guardar(def.tipo, input));
    } catch (e) {
      setError(mensajeError(e));
      setOcupado(false);
    }
  };
  const enter = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void guardar();
    }
  };

  return (
    <Modal
      titulo={b.id ? `Editar ${def.singular}` : `${def.femenino ? 'Nueva' : 'Nuevo'} ${def.singular}`}
      ayuda="Enter guardar · Esc cancelar"
      angosto
      onCerrar={onCerrar}
      pie={
        <>
          <button className="btn" onClick={onCerrar}>
            Cancelar
          </button>
          <button className="btn btn-ok" disabled={ocupado} onClick={() => void guardar()}>
            Guardar
          </button>
        </>
      }
    >
      <label className="campo">
        <span>Nombre</span>
        <input autoFocus maxLength={60} value={b.nombre} onChange={(e) => cambiar({ nombre: e.target.value })} onKeyDown={enter} />
      </label>
      {def.tipo === 'proveedor' && (
        <>
          <label className="campo">
            <span>Teléfono</span>
            <input maxLength={30} value={b.telefono} onChange={(e) => cambiar({ telefono: e.target.value })} onKeyDown={enter} />
          </label>
          <label className="campo">
            <span>Dirección</span>
            <input maxLength={200} value={b.direccion} onChange={(e) => cambiar({ direccion: e.target.value })} onKeyDown={enter} />
          </label>
        </>
      )}
      {error && <div className="mensaje error">{error}</div>}
    </Modal>
  );
}

const textoProductos = (n: number) => `${n} ${n === 1 ? 'producto' : 'productos'}`;
const textoVinculados = (n: number) => `${n} ${n === 1 ? 'producto vinculado' : 'productos vinculados'}`;

function ordenar(lista: EntradaCatalogo[]): EntradaCatalogo[] {
  return [...lista].sort((a, b) => Number(b.activo) - Number(a.activo) || compararTexto(a.nombre, b.nombre));
}

function Columna({ def, puedeEditar }: { def: Definicion; puedeEditar: boolean }) {
  const [lista, setLista] = useState<EntradaCatalogo[] | null>(null);
  const [busqueda, setBusqueda] = useState('');
  const [editando, setEditando] = useState<Borrador | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const { confirmar, dialogo } = usarConfirmacion();
  const vigente = useRef(true);

  const cargar = useCallback(() => {
    window.posAPI.catalogosAdmin
      .listar(def.tipo)
      .then((l) => vigente.current && setLista(l))
      .catch((e) => vigente.current && setError(mensajeError(e)));
  }, [def.tipo]);

  useEffect(() => {
    vigente.current = true;
    cargar();
    return () => {
      vigente.current = false;
    };
  }, [cargar]);

  const reemplazar = (e: EntradaCatalogo) =>
    setLista((l) => ordenar([...(l ?? []).filter((x) => x.id !== e.id), e]));

  const visibles = useMemo(() => {
    const clave = normalizarBusqueda(busqueda);
    if (!lista || clave === '') return lista ?? [];
    return lista.filter((e) => normalizarBusqueda(`${e.nombre} ${e.telefono ?? ''}`).includes(clave));
  }, [lista, busqueda]);

  const alternar = async (e: EntradaCatalogo) => {
    setError(null);
    setAviso(null);
    if (e.activo && e.productosActivos > 0) {
      const ok = await confirmar({
        titulo: `Desactivar ${def.singular}`,
        mensaje: `«${e.nombre}» tiene ${textoVinculados(e.productosActivos)}, que se conservan, pero ${def.alDesactivar}.`,
        confirmar: 'Desactivar',
      });
      if (!ok) return;
    }
    try {
      reemplazar(await window.posAPI.catalogosAdmin.activar(def.tipo, e.id, !e.activo));
      setAviso(`«${e.nombre}» ${e.activo ? 'desactivad' : 'activad'}${def.femenino ? 'a' : 'o'}`);
    } catch (err) {
      setError(mensajeError(err));
    }
  };

  const eliminar = async (e: EntradaCatalogo) => {
    setError(null);
    setAviso(null);
    const ok = await confirmar({
      titulo: `Eliminar ${def.singular}`,
      mensaje: `Se eliminará «${e.nombre}» de forma definitiva. No tiene productos ni pagos vinculados.`,
      confirmar: 'Eliminar',
    });
    if (!ok) return;
    try {
      await window.posAPI.catalogosAdmin.eliminar(def.tipo, e.id);
      setLista((l) => (l ?? []).filter((x) => x.id !== e.id));
      setAviso(`«${e.nombre}» eliminad${def.femenino ? 'a' : 'o'}`);
    } catch (err) {
      setError(mensajeError(err));
      cargar();
    }
  };

  const vinculos = (e: EntradaCatalogo): string => {
    const partes: string[] = [];
    if (e.productosVinculados > 0) partes.push(textoVinculados(e.productosVinculados));
    if (e.pagos > 0) partes.push(`${e.pagos} ${e.pagos === 1 ? 'pago' : 'pagos'}`);
    return partes.join(' y ');
  };

  return (
    <section className="panel cat-columna" aria-label={def.titulo}>
      <header className="cat-cabecera">
        <h2>{def.titulo}</h2>
        <span className="cat-contador tenue num">{lista ? lista.length : '…'}</span>
        {puedeEditar && (
          <button className="btn btn-tecla" onClick={() => setEditando({ nombre: '', telefono: '', direccion: '' })}>
            <Icono de={Plus} />
            Nuevo
          </button>
        )}
      </header>
      <input
        data-buscador
        placeholder={`Buscar ${def.singular}…`}
        aria-label={`Buscar ${def.singular}`}
        value={busqueda}
        onChange={(e) => setBusqueda(e.target.value)}
      />
      {error && <div className="mensaje error">{error}</div>}
      {aviso && !error && <div className="mensaje info">{aviso}</div>}
      <div className="cat-lista scroll">
        {lista && visibles.length === 0 && <div className="vacio tenue">{lista.length === 0 ? 'Aún no hay registros' : 'Sin coincidencias'}</div>}
        {visibles.map((e) => {
          const bloqueo = vinculos(e);
          return (
            <div key={e.id} className={`cat-fila${e.activo ? '' : ' inactivo'}`}>
              <div className="cat-datos">
                <span className="cat-nombre" title={e.nombre}>
                  {e.nombre}
                </span>
                <span
                  className="cat-meta tenue"
                  title={`${textoProductos(e.productosActivos)}${def.tipo === 'proveedor' ? ` · ${e.telefono ?? 'Sin teléfono'}` : ''} · ${e.activo ? 'Activo' : 'Inactivo'}`}
                >
                  {textoProductos(e.productosActivos)}
                  {def.tipo === 'proveedor' && ` · ${e.telefono ?? 'Sin teléfono'}`}
                  <span className={`cat-estado ${e.activo ? 'activo' : 'inactivo'}`}>{e.activo ? 'Activo' : 'Inactivo'}</span>
                </span>
              </div>
              {puedeEditar && (
                <div className="cat-acciones">
                  <button
                    className="btn btn-icono"
                    title={`Editar ${def.singular}`}
                    aria-label={`Editar ${e.nombre}`}
                    onClick={() => setEditando({ id: e.id, nombre: e.nombre, telefono: e.telefono ?? '', direccion: e.direccion ?? '' })}
                  >
                    <Icono de={Pencil} />
                  </button>
                  <button
                    className="btn btn-icono"
                    title={e.activo ? 'Desactivar' : 'Activar'}
                    aria-label={`${e.activo ? 'Desactivar' : 'Activar'} ${e.nombre}`}
                    onClick={() => void alternar(e)}
                  >
                    <Icono de={Power} tono={e.activo ? undefined : 'acento'} />
                    <span className="texto-accion">{e.activo ? 'Desactivar' : 'Activar'}</span>
                  </button>
                  <button
                    className="btn btn-icono"
                    disabled={bloqueo !== ''}
                    title={bloqueo ? `No se puede eliminar: tiene ${bloqueo}. Desactívalo en su lugar.` : `Eliminar ${def.singular}`}
                    aria-label={`Eliminar ${e.nombre}`}
                    onClick={() => void eliminar(e)}
                  >
                    <Icono de={Trash2} tono={bloqueo ? undefined : 'rojo'} />
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {editando && (
        <FormularioCatalogo
          def={def}
          inicial={editando}
          onCerrar={() => setEditando(null)}
          onGuardado={(e) => {
            setEditando(null);
            reemplazar(e);
            setError(null);
            setAviso(`«${e.nombre}» guardad${def.femenino ? 'a' : 'o'}`);
          }}
        />
      )}
      {dialogo}
    </section>
  );
}

/**
 * Administracion unificada de Marcas, Departamentos y Proveedores en tres columnas iguales. Los cambios van directo
 * a SQLite; la sub-pestana `Catalogo` recarga sus selectores y filtros al volver a mostrarse, sin tocar el borrador.
 */
export default function CatalogosAdmin({ sesion }: { sesion: Sesion }) {
  const puede = (p: string) => sesion.permisos.includes(p);
  return (
    <div className="cat-admin">
      {COLUMNAS.map((d) => (
        <Columna key={d.tipo} def={d} puedeEditar={d.tipo === 'proveedor' ? puede('productos.editar') || puede('caja.corte') : puede('productos.editar')} />
      ))}
    </div>
  );
}
