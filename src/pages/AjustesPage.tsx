import { useEffect, useState } from 'react';
import Respaldos from '../components/ajustes/Respaldos';
import type { ConfigApp, InfoApp, Sesion, TipoImpresora } from '../types/pos';
import { mensajeError } from '../utils/ui';

interface Props {
  sesion: Sesion;
}

const AYUDA_DESTINO: Record<TipoImpresora, string> = {
  ninguna: '',
  windows: 'Comparte la impresora en Windows y escribe su ruta, ej. \\\\localhost\\TICKETS',
  red: 'IP y puerto de la impresora Ethernet, ej. 192.168.1.50:9100',
  archivo: 'Ruta de un archivo donde se guardan los bytes (pruebas sin impresora)',
};

type Pestana = 'general' | 'respaldos';

const PESTANAS: { id: Pestana; etiqueta: string }[] = [
  { id: 'general', etiqueta: 'General' },
  { id: 'respaldos', etiqueta: 'Respaldos' },
];

export default function AjustesPage({ sesion }: Props) {
  const [pestana, setPestana] = useState<Pestana>('general');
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
  const imp = config.impresora;
  const fijarNegocio = (c: Partial<ConfigApp['negocio']>) => setConfig({ ...config, negocio: { ...neg, ...c } });
  const fijarImpresora = (c: Partial<ConfigApp['impresora']>) => setConfig({ ...config, impresora: { ...imp, ...c } });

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
              <h2>Impresora de tickets y cajón (ESC/POS)</h2>
              <div className="rejilla-3">
                <label className="campo">
                  <span>Conexión</span>
                  <select value={imp.tipo} onChange={(e) => fijarImpresora({ tipo: e.target.value as TipoImpresora })}>
                    <option value="ninguna">Sin impresora</option>
                    <option value="windows">Impresora compartida de Windows</option>
                    <option value="red">Impresora de red (TCP 9100)</option>
                    <option value="archivo">Archivo (pruebas)</option>
                  </select>
                </label>
                <label className="campo">
                  <span>Ancho de papel</span>
                  <select value={imp.anchoPapel} onChange={(e) => fijarImpresora({ anchoPapel: Number(e.target.value) === 80 ? 80 : 58 })}>
                    <option value={58}>58 mm (32 columnas)</option>
                    <option value={80}>80 mm (48 columnas)</option>
                  </select>
                </label>
              </div>
              {imp.tipo !== 'ninguna' && (
                <label className="campo">
                  <span>{AYUDA_DESTINO[imp.tipo]}</span>
                  <input value={imp.destino} onChange={(e) => fijarImpresora({ destino: e.target.value })} />
                </label>
              )}
              <div className="fila">
                <label className="check fijo">
                  <input type="checkbox" checked={imp.imprimirAutomatico} onChange={(e) => fijarImpresora({ imprimirAutomatico: e.target.checked })} />
                  Imprimir ticket al cobrar
                </label>
                <label className="check fijo">
                  <input type="checkbox" checked={imp.abrirCajonConEfectivo} onChange={(e) => fijarImpresora({ abrirCajonConEfectivo: e.target.checked })} />
                  Abrir cajón en pagos con efectivo
                </label>
                <label className="check fijo">
                  <input type="checkbox" checked={imp.cortarPapel} onChange={(e) => fijarImpresora({ cortarPapel: e.target.checked })} />
                  Cortar papel
                </label>
              </div>
              <div className="fila">
                <button className="btn btn-ok fijo" onClick={() => void guardar()}>
                  Guardar configuración
                </button>
                <button
                  className="btn fijo"
                  onClick={() =>
                    void ejecutar(async () => {
                      await window.posAPI.config.guardar(config);
                      await window.posAPI.caja.imprimirPrueba();
                      return 'Ticket de prueba enviado';
                    })
                  }
                >
                  Imprimir prueba
                </button>
                <button
                  className="btn fijo"
                  onClick={() =>
                    void ejecutar(async () => {
                      await window.posAPI.config.guardar(config);
                      await window.posAPI.caja.abrirCajon();
                      return 'Pulso de cajón enviado';
                    })
                  }
                >
                  Probar cajón
                </button>
              </div>
            </div>

            <div className="panel seccion">
              <h2>Rendimiento</h2>
              <label className="check">
                <input type="checkbox" checked={config.aceleracionGpu} onChange={(e) => setConfig({ ...config, aceleracionGpu: e.target.checked })} />
                Usar aceleración por GPU (requiere reiniciar; déjala desactivada en equipos con gráficos Intel GMA)
              </label>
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
      <div className="corte-contenido">{pestana === 'respaldos' ? <Respaldos /> : general}</div>
    </div>
  );
}
