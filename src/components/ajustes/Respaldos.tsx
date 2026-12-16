import { useCallback, useEffect, useState } from 'react';
import { DatabaseBackup, FolderOpen, LoaderCircle, RotateCcw, Upload } from 'lucide-react';
import { usarConfirmacion } from '../ConfirmModal';
import Icono from '../Icono';
import type { ListadoRespaldos } from '../../types/pos';
import { formatoCantidad, formatoFecha, formatoFechaHora, formatoTamano } from '../../utils/format';
import { mensajeError } from '../../utils/ui';

/** Configuracion > Respaldos: respaldo manual, carpeta, lista de los dias conservados y restauracion. */
export default function Respaldos() {
  const [datos, setDatos] = useState<ListadoRespaldos | null>(null);
  const [tarea, setTarea] = useState<'respaldo' | 'revision' | null>(null);
  const ocupado = tarea !== null;
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [restaurando, setRestaurando] = useState(false);
  const { confirmar, dialogo } = usarConfirmacion();

  const listar = useCallback(
    () =>
      window.posAPI.respaldos
        .listar()
        .then(setDatos)
        .catch((e) => setError(mensajeError(e))),
    [],
  );

  useEffect(() => {
    void listar();
  }, [listar]);

  useEffect(() => {
    if (!aviso) return;
    const t = window.setTimeout(() => setAviso(null), 4000);
    return () => window.clearTimeout(t);
  }, [aviso]);

  const respaldar = async () => {
    setTarea('respaldo');
    setError(null);
    setAviso(null);
    try {
      const r = await window.posAPI.respaldos.crear();
      setAviso(`Respaldo creado: ${r.nombre} (${formatoTamano(r.tamanoBytes)})`);
      await listar();
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setTarea(null);
    }
  };

  const abrirCarpeta = () => {
    setError(null);
    window.posAPI.respaldos.abrirCarpeta().catch((e) => setError(mensajeError(e)));
  };

  /** Valida el archivo, muestra su contenido y, si se confirma, lo restaura (PePOS se reinicia). */
  const restaurar = async (origen: string) => {
    setTarea('revision');
    setError(null);
    setAviso(null);
    try {
      const r = await window.posAPI.respaldos.inspeccionar(origen);
      setTarea(null);
      const ok = await confirmar({
        titulo: 'Restaurar respaldo',
        mensaje: (
          <>
            <dl className="resumen-respaldo">
              <dt>Archivo</dt>
              <dd>
                {r.nombre} ({formatoTamano(r.tamanoBytes)})
              </dd>
              <dt>Productos</dt>
              <dd>{formatoCantidad(r.productos)}</dd>
              <dt>Tickets cobrados</dt>
              <dd>{formatoCantidad(r.tickets)}</dd>
              <dt>Último ticket</dt>
              <dd>{r.ultimoTicketFecha ? formatoFechaHora(r.ultimoTicketFecha) : 'Sin ventas'}</dd>
            </dl>
            Se reemplazará la base de datos actual y PePOS se reiniciará. Se guardará automáticamente una copia de seguridad
            del estado actual antes de restaurar.
          </>
        ),
        confirmar: 'Restaurar y reiniciar',
        peligro: true,
      });
      if (!ok) return;
      setTarea('revision');
      setRestaurando(true);
      await window.posAPI.respaldos.restaurar(origen);
    } catch (e) {
      setRestaurando(false);
      setError(mensajeError(e));
    } finally {
      setTarea(null);
    }
  };

  const importar = async () => {
    setError(null);
    try {
      const ruta = await window.posAPI.respaldos.elegirArchivo();
      if (ruta) await restaurar(ruta);
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  return (
    <div className="pagina-scroll">
      <div className="seccion ancho-ajustes">
        {error && <div className="mensaje error">{error}</div>}
        {tarea === 'revision' && !restaurando && <div className="mensaje info">Revisando el archivo…</div>}
        {restaurando && <div className="mensaje aviso">Restaurando… PePOS se reiniciará en un momento.</div>}

        <div className="panel seccion">
          <h2>Respaldos de la base de datos</h2>
          <p className="ayuda tenue">
            PePOS respalda automáticamente al cerrar el programa y conserva los <strong>7 días más recientes</strong>.
            Antes de restaurar guarda una copia <strong>previo_restauracion_…</strong> en la misma carpeta; para volver a ella,
            usa «Importar respaldo».
          </p>
          <div className="campo">
            <span>Carpeta de respaldos</span>
            <div className="ruta">{datos?.carpeta ?? '…'}</div>
          </div>
          <div className="fila acciones-respaldo">
            <button className="btn btn-ok btn-grande fijo" disabled={ocupado} onClick={() => void respaldar()}>
              <Icono de={tarea === 'respaldo' ? LoaderCircle : DatabaseBackup} />
              {tarea === 'respaldo' ? 'Respaldando…' : 'Hacer respaldo ahora'}
            </button>
            <button className="btn btn-grande fijo" onClick={abrirCarpeta}>
              <Icono de={FolderOpen} />
              Abrir carpeta de respaldos
            </button>
            <button className="btn btn-grande fijo" disabled={ocupado} onClick={() => void importar()}>
              <Icono de={Upload} />
              Importar respaldo (.db)
            </button>
          </div>
        </div>

        <div className="panel tabla-respaldos">
          <table className="tabla">
            <thead>
              <tr>
                <th>Archivo</th>
                <th>Fecha</th>
                <th className="num">Tamaño</th>
                <th aria-label="Acciones" />
              </tr>
            </thead>
            <tbody>
              {datos && datos.archivos.length === 0 && (
                <tr>
                  <td colSpan={4} className="tenue">
                    Todavía no hay respaldos
                  </td>
                </tr>
              )}
              {datos?.archivos.map((r) => (
                <tr key={r.nombre}>
                  <td>{r.nombre}</td>
                  <td>{formatoFecha(r.fecha)}</td>
                  <td className="num">{formatoTamano(r.tamanoBytes)}</td>
                  <td className="acciones">
                    <button className="btn" disabled={ocupado} onClick={() => void restaurar(r.nombre)}>
                      <Icono de={RotateCcw} />
                      Restaurar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="toast-zona" role="status" aria-live="polite">
        {aviso && (
          <div className="toast" onClick={() => setAviso(null)}>
            {aviso}
          </div>
        )}
      </div>
      {dialogo}
    </div>
  );
}
