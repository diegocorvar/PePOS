import { useEffect, useMemo, useState } from 'react';
import { Pencil, Plus } from 'lucide-react';
import type { ListadoPagosProveedor, Proveedor } from '../../types/pos';
import { formatoFechaHora, formatoMoneda } from '../../utils/format';
import { mensajeError, normalizarBusqueda } from '../../utils/ui';
import Icono from '../Icono';
import Modal from '../Modal';

interface Borrador {
  id?: number;
  nombre: string;
  telefono: string;
  direccion: string;
  activo: boolean;
}

const NUEVO: Borrador = { nombre: '', telefono: '', direccion: '', activo: true };

function FormularioProveedor({ inicial, onGuardado, onCerrar }: { inicial: Borrador; onGuardado: (p: Proveedor) => void; onCerrar: () => void }) {
  const [b, setB] = useState<Borrador>(inicial);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const cambiar = (parcial: Partial<Borrador>) => {
    setB((previo) => ({ ...previo, ...parcial }));
    setError(null);
  };

  const guardar = async () => {
    if (ocupado) return;
    if (b.nombre.trim() === '') return setError('Escribe el nombre del proveedor');
    setOcupado(true);
    try {
      onGuardado(await window.posAPI.proveedores.guardar(b));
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
      titulo={b.id ? 'Editar proveedor' : 'Nuevo proveedor'}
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
      <label className="campo">
        <span>Teléfono</span>
        <input maxLength={30} value={b.telefono} onChange={(e) => cambiar({ telefono: e.target.value })} onKeyDown={enter} />
      </label>
      <label className="campo">
        <span>Dirección</span>
        <input maxLength={200} value={b.direccion} onChange={(e) => cambiar({ direccion: e.target.value })} onKeyDown={enter} />
      </label>
      <label className="check">
        <input type="checkbox" checked={b.activo} onChange={(e) => cambiar({ activo: e.target.checked })} />
        Activo (aparece al registrar pagos)
      </label>
      {error && <div className="mensaje error">{error}</div>}
    </Modal>
  );
}

/** Catalogo de proveedores (izquierda) e historial de pagos hechos desde caja (derecha). */
export default function ProveedoresPagos() {
  const [proveedores, setProveedores] = useState<Proveedor[]>([]);
  const [busqueda, setBusqueda] = useState('');
  const [seleccionId, setSeleccionId] = useState<number | null>(null);
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [pagos, setPagos] = useState<ListadoPagosProveedor | null>(null);
  const [editando, setEditando] = useState<Borrador | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Se incrementa al guardar un proveedor para refrescar totales y pagos
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let vigente = true;
    window.posAPI.proveedores
      .listar()
      .then((l) => vigente && setProveedores(l))
      .catch((e) => vigente && setError(mensajeError(e)));
    return () => {
      vigente = false;
    };
  }, [version]);

  useEffect(() => {
    let vigente = true;
    window.posAPI.proveedores
      .pagos({ proveedorId: seleccionId, desde: desde || null, hasta: hasta || null })
      .then((p) => {
        if (!vigente) return;
        setPagos(p);
        setError(null);
      })
      .catch((e) => vigente && setError(mensajeError(e)));
    return () => {
      vigente = false;
    };
  }, [seleccionId, desde, hasta, version]);

  const visibles = useMemo(() => {
    const clave = normalizarBusqueda(busqueda);
    if (clave === '') return proveedores;
    return proveedores.filter((p) => normalizarBusqueda(`${p.nombre} ${p.telefono ?? ''}`).includes(clave));
  }, [proveedores, busqueda]);

  const seleccionado = proveedores.find((p) => p.id === seleccionId) ?? null;
  const rangoInvertido = desde !== '' && hasta !== '' && desde > hasta;

  return (
    <div className="dos-columnas proveedores-vista">
      <section className="columna">
        <div className="panel seccion columna-lista">
          <div className="fila">
            <input
              placeholder="Buscar por nombre o teléfono"
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
              aria-label="Buscar proveedor"
            />
            <button className="btn fijo" onClick={() => setEditando(NUEVO)}>
              <Icono de={Plus} />
              Nuevo proveedor
            </button>
          </div>
          <div className="lista-proveedores scroll" role="listbox" aria-label="Proveedores">
            <div
              role="option"
              aria-selected={seleccionId === null}
              className={`proveedor-fila todos${seleccionId === null ? ' sel' : ''}`}
              onClick={() => setSeleccionId(null)}
            >
              <span className="proveedor-nombre">Todos los proveedores</span>
            </div>
            {visibles.length === 0 && <div className="vacio tenue">{proveedores.length === 0 ? 'Aún no hay proveedores' : 'Sin coincidencias'}</div>}
            {visibles.map((p) => (
              <div
                key={p.id}
                role="option"
                aria-selected={seleccionId === p.id}
                className={`proveedor-fila${seleccionId === p.id ? ' sel' : ''}${p.activo ? '' : ' inactivo'}`}
                onClick={() => setSeleccionId(seleccionId === p.id ? null : p.id)}
              >
                <div className="proveedor-datos">
                  <span className="proveedor-nombre" title={p.nombre}>
                    {p.nombre}
                    {!p.activo && <span className="etiqueta-inactivo">inactivo</span>}
                  </span>
                  <span className="tenue proveedor-tel">{p.telefono ?? 'Sin teléfono'}</span>
                </div>
                <div className="proveedor-total num" title={`${p.numeroPagos} pago(s)`}>
                  {formatoMoneda(p.totalPagadoCentavos)}
                </div>
                <button
                  className="btn btn-icono"
                  title="Editar proveedor"
                  aria-label={`Editar ${p.nombre}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setEditando({
                      id: p.id,
                      nombre: p.nombre,
                      telefono: p.telefono ?? '',
                      direccion: p.direccion ?? '',
                      activo: p.activo,
                    });
                  }}
                >
                  <Icono de={Pencil} />
                </button>
              </div>
            ))}
          </div>
          <p className="tenue nota-lista">Total pagado: suma histórica de los pagos hechos desde caja.</p>
        </div>
      </section>

      <section className="columna">
        <div className="panel seccion">
          <h2>Pagos a proveedores</h2>
          <div className="filtros-fila">
            <div className="campo campo-proveedor-filtro">
              <span>Proveedor</span>
              <div className="valor-filtro">{seleccionado ? seleccionado.nombre : 'Todos los proveedores'}</div>
            </div>
            <label className="campo campo-fecha">
              <span>Desde</span>
              <input type="date" value={desde} max={hasta || undefined} onChange={(e) => setDesde(e.target.value)} />
            </label>
            <label className="campo campo-fecha">
              <span>Hasta</span>
              <input type="date" value={hasta} min={desde || undefined} onChange={(e) => setHasta(e.target.value)} />
            </label>
            <button
              className="btn"
              disabled={seleccionId === null && desde === '' && hasta === ''}
              onClick={() => {
                setSeleccionId(null);
                setDesde('');
                setHasta('');
              }}
            >
              Limpiar filtros
            </button>
          </div>
          {rangoInvertido && <div className="mensaje aviso">“Desde” es posterior a “Hasta”: no habrá resultados.</div>}
          <div className="caja-dato total-filtro">
            <div className="etiqueta">Total pagado en el filtro</div>
            <div className="valor">{formatoMoneda(pagos?.totalCentavos ?? 0)}</div>
            <div className="tenue">{pagos?.numeroPagos ?? 0} pago(s)</div>
          </div>
        </div>
        {error && <div className="mensaje error">{error}</div>}
        <div className="panel scroll" style={{ flex: 1, padding: 0 }}>
          <table className="tabla">
            <thead>
              <tr>
                <th>Fecha y hora</th>
                <th>Turno</th>
                <th>Proveedor</th>
                <th>Concepto / Folio</th>
                <th>Cajero</th>
                <th className="num">Monto</th>
              </tr>
            </thead>
            <tbody>
              {pagos && pagos.filas.length === 0 && (
                <tr>
                  <td colSpan={6} className="tenue">
                    Sin pagos a proveedores en este filtro
                  </td>
                </tr>
              )}
              {(pagos?.filas ?? []).map((p) => (
                <tr key={p.id}>
                  <td>{formatoFechaHora(p.creadoEn)}</td>
                  <td>#{p.turnoId}</td>
                  <td>{p.proveedorNombre ?? <span className="tenue">Sin proveedor</span>}</td>
                  <td>{p.concepto}</td>
                  <td>{p.usuarioNombre}</td>
                  <td className="num error-texto">{formatoMoneda(p.montoCentavos)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {pagos && pagos.numeroPagos > pagos.filas.length && (
            <p className="tenue nota-lista">Se muestran los {pagos.filas.length} pagos más recientes; el total incluye los {pagos.numeroPagos}.</p>
          )}
        </div>
      </section>

      {editando && (
        <FormularioProveedor
          inicial={editando}
          onCerrar={() => setEditando(null)}
          onGuardado={(p) => {
            setEditando(null);
            setSeleccionId(p.id);
            setVersion((v) => v + 1);
          }}
        />
      )}
    </div>
  );
}
