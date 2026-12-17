import { useEffect, useState } from 'react';
import ImpresoraYCajon from '../components/ajustes/ImpresoraYCajon';
import Respaldos from '../components/ajustes/Respaldos';
import Sincronizacion from '../components/ajustes/Sincronizacion';
import type { ConfigApp, InfoApp, Sesion } from '../types/pos';
import { mensajeError } from '../utils/ui';

interface Props {
  sesion: Sesion;
  /** Pestaña con la que abre (el indicador de la nube lleva directo a «sincronizacion») */
  pestanaInicial?: Pestana;
}

export type Pestana = 'general' | 'dispositivos' | 'respaldos' | 'sincronizacion';

const PESTANAS: { id: Pestana; etiqueta: string }[] = [
  { id: 'general', etiqueta: 'General' },
  { id: 'dispositivos', etiqueta: 'Impresora y cajón' },
  { id: 'respaldos', etiqueta: 'Respaldos' },
  { id: 'sincronizacion', etiqueta: 'Sincronización' },
];

export default function AjustesPage({ sesion, pestanaInicial = 'general' }: Props) {
  const [pestana, setPestana] = useState<Pestana>(pestanaInicial);
  const puedeConfig = sesion.permisos.includes('config.editar');
  const [config, setConfig] = useState<ConfigApp | null>(null);
  const [info, setInfo] = useState<InfoApp | null>(null);
  const [actual, setActual] = useState('');
  const [nueva, setNueva] = useState('');
  const [confirmacion, setConfirmacion] = useState('');
  const [mensaje, setMensaje] = useState<{ tipo: 'error' | 'info'; texto: string } | null>(null);

  useEffect(() => {
    window.posAPI.config.obtener().then(setConfig).catch((e) => setMensaje({ tipo: 'error', texto: mensajeError(e) }));
    window.posAPI.app.info().then(setInfo).catch(() => undefined);
  }, []);

  const ejecutar = async (fn: () => Promise<string>) => {
    setMensaje(null);
    try {
      setMensaje({ tipo: 'info', texto: await fn() });
    } catch (e) {
      setMensaje({ tipo: 'error', texto: mensajeError(e) });
    }
  };

  const guardar = () =>
    ejecutar(async () => {
      if (!config) return '';
      setConfig(await window.posAPI.config.guardar(config));
      return 'Configuración guardada';
    });

  const cambiarPassword = () =>
    ejecutar(async () => {
      if (nueva !== confirmacion) throw new Error('La confirmación no coincide');
      await window.posAPI.auth.cambiarPassword(actual, nueva);
      setActual('');
      setNueva('');
      setConfirmacion('');
      return 'Contraseña actualizada';
    });

  if (!config) return <div className="pagina-scroll">{mensaje && <div className="mensaje error">{mensaje.texto}</div>}</div>;

  const neg = config.negocio;
  const fijarNegocio = (c: Partial<ConfigApp['negocio']>) => setConfig({ ...config, negocio: { ...neg, ...c } });

  const general = (
    <div className="pagina-scroll">
      <div className="seccion ancho-ajustes">
        {mensaje && <div className={`mensaje ${mensaje.tipo}`}>{mensaje.texto}</div>}

        {puedeConfig && (
          <>
            <div className="panel seccion">
              <h2>Datos del negocio (encabezado del ticket)</h2>
              <div className="rejilla-2">
                <label className="campo">
                  <span>Nombre</span>
                  <input maxLength={80} value={neg.nombre} onChange={(e) => fijarNegocio({ nombre: e.target.value })} />
                </label>
                <label className="campo">
                  <span>RFC</span>
                  <input maxLength={20} value={neg.rfc} onChange={(e) => fijarNegocio({ rfc: e.target.value })} />
                </label>
                <label className="campo">
                  <span>Dirección</span>
                  <input maxLength={160} value={neg.direccion} onChange={(e) => fijarNegocio({ direccion: e.target.value })} />
                </label>
                <label className="campo">
                  <span>Teléfono</span>
                  <input maxLength={40} value={neg.telefono} onChange={(e) => fijarNegocio({ telefono: e.target.value })} />
                </label>
              </div>
              <label className="campo">
                <span>Mensaje al pie del ticket</span>
                <input maxLength={160} value={neg.mensajePie} onChange={(e) => fijarNegocio({ mensajePie: e.target.value })} />
              </label>
            </div>

            <div className="panel seccion">
              <h2>Rendimiento</h2>
              <label className="check">
                <input type="checkbox" checked={config.aceleracionGpu} onChange={(e) => setConfig({ ...config, aceleracionGpu: e.target.checked })} />
                Usar aceleración por GPU (requiere reiniciar; déjala desactivada en equipos con gráficos Intel GMA)
              </label>
            </div>

            <div className="fila">
              <button className="btn btn-ok fijo" onClick={() => void guardar()}>
                Guardar configuración
              </button>
            </div>
          </>
        )}

        <div className="panel seccion">
          <h2>Cambiar mi contraseña ({sesion.usuario.usuario})</h2>
          <div className="rejilla-3">
            <input type="password" placeholder="Contraseña actual" value={actual} onChange={(e) => setActual(e.target.value)} />
            <input type="password" placeholder="Nueva (mín. 6)" value={nueva} onChange={(e) => setNueva(e.target.value)} />
            <input type="password" placeholder="Confirmar nueva" value={confirmacion} onChange={(e) => setConfirmacion(e.target.value)} />
          </div>
          <div className="fila">
            <button className="btn fijo" disabled={!actual || !nueva} onClick={() => void cambiarPassword()}>
              Cambiar contraseña
            </button>
          </div>
        </div>

        {info && (
          <p className="tenue">
            PePOS {info.version}
            {info.desarrollo ? ' (desarrollo)' : ''} · Base de datos: {info.rutaBaseDatos}
          </p>
        )}
      </div>
    </div>
  );

  // Los respaldos exigen config.editar: sin el permiso solo existe la vista general (cambiar contrasena)
  if (!puedeConfig) return general;

  return (
    <div className="corte-pagina">
      <div className="subtabs" role="tablist" aria-label="Secciones de configuración">
        {PESTANAS.map((p) => (
          <button
            key={p.id}
            role="tab"
            aria-selected={pestana === p.id}
            className={`subtab${pestana === p.id ? ' activa' : ''}`}
            onClick={() => setPestana(p.id)}
          >
            {p.etiqueta}
          </button>
        ))}
      </div>
      <div className="corte-contenido">
        {pestana === 'respaldos' ? <Respaldos /> : pestana === 'sincronizacion' ? <Sincronizacion /> : pestana === 'dispositivos' ? <ImpresoraYCajon /> : general}
      </div>
    </div>
  );
}
