import { useCallback, useEffect, useState } from 'react';
import { DatabaseBackup, FolderOpen, LoaderCircle } from 'lucide-react';
import Icono from '../Icono';
import type { ListadoRespaldos } from '../../types/pos';
import { formatoFecha, formatoTamano } from '../../utils/format';
import { mensajeError } from '../../utils/ui';

/** Configuracion > Respaldos: respaldo manual, carpeta y lista de los dias conservados. */
export default function Respaldos() {
  const [datos, setDatos] = useState<ListadoRespaldos | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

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
    setOcupado(true);
    setError(null);
    setAviso(null);
    try {
      const r = await window.posAPI.respaldos.crear();
      setAviso(`Respaldo creado: ${r.nombre} (${formatoTamano(r.tamanoBytes)})`);
      await listar();
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setOcupado(false);
    }
  };

  const abrirCarpeta = () => {
    setError(null);
    window.posAPI.respaldos.abrirCarpeta().catch((e) => setError(mensajeError(e)));
  };

  return (
    <div className="pagina-scroll">
      <div className="seccion ancho-ajustes">
        {error && <div className="mensaje error">{error}</div>}

        <div className="panel seccion">
          <h2>Respaldos de la base de datos</h2>
          <p className="ayuda tenue">
            PePOS respalda automáticamente al cerrar el programa y conserva los <strong>7 días más recientes</strong>.
          </p>
          <div className="campo">
            <span>Carpeta de respaldos</span>
            <div className="ruta">{datos?.carpeta ?? '…'}</div>
          </div>
          <div className="fila acciones-respaldo">
            <button className="btn btn-ok btn-grande fijo" disabled={ocupado} onClick={() => void respaldar()}>
              <Icono de={ocupado ? LoaderCircle : DatabaseBackup} />
              {ocupado ? 'Respaldando…' : 'Hacer respaldo ahora'}
            </button>
            <button className="btn btn-grande fijo" onClick={abrirCarpeta}>
              <Icono de={FolderOpen} />
              Abrir carpeta de respaldos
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
              </tr>
            </thead>
            <tbody>
              {datos && datos.archivos.length === 0 && (
                <tr>
                  <td colSpan={3} className="tenue">
                    Todavía no hay respaldos
                  </td>
                </tr>
              )}
              {datos?.archivos.map((r) => (
                <tr key={r.nombre}>
                  <td>{r.nombre}</td>
                  <td>{formatoFecha(r.fecha)}</td>
                  <td className="num">{formatoTamano(r.tamanoBytes)}</td>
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
    </div>
  );
}
