import { useCallback, useEffect, useState } from 'react';
import { Cloud, LogIn, LogOut, RefreshCw, Save } from 'lucide-react';
import Icono from '../Icono';
import CorteCompartido from './CorteCompartido';
import type { EstadoSyncCompleto } from '../../types/pos';
import { formatoCantidad, formatoFechaHora, formatoPorcentaje, formatoTamano } from '../../utils/format';
import { haceTexto } from '../../utils/sync';
import { mensajeError } from '../../utils/ui';

const FASES: Record<EstadoSyncCompleto['fase'], string> = {
  desactivado: 'Desactivada',
  sin_sesion: 'Sin sesión en la nube',
  al_dia: 'Al día',
  sincronizando: 'Sincronizando…',
  sin_red: 'Sin internet (reintentando)',
  error: 'Con errores',
  bloqueado: 'Detenida',
};

interface Formulario {
  habilitado: boolean;
  entorno: 'produccion' | 'staging';
  url: string;
  publishableKey: string;
  correo: string;
}

/** Configuración → Sincronización (permiso config.editar): conexión con la nube y estado de la cola. */
export default function Sincronizacion() {
  const [estado, setEstado] = useState<EstadoSyncCompleto | null>(null);
  const [form, setForm] = useState<Formulario | null>(null);
  const [password, setPassword] = useState('');
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [mensaje, setMensaje] = useState<{ tipo: 'error' | 'info'; texto: string } | null>(null);

  const aplicar = useCallback((e: EstadoSyncCompleto, reiniciarFormulario: boolean) => {
    setEstado(e);
    if (reiniciarFormulario) setForm({ habilitado: e.habilitado, entorno: e.entorno, url: e.url, publishableKey: '', correo: e.correo });
  }, []);

  useEffect(() => {
    let vivo = true;
    window.posAPI.sync
      .estado()
      .then((e) => vivo && aplicar(e, true))
      .catch((e) => vivo && setMensaje({ tipo: 'error', texto: mensajeError(e) }));
    // Al abrir la pantalla se consulta el espacio en la nube (una peticion)
    window.posAPI.sync.uso().catch(() => undefined);
    const t = window.setInterval(() => {
      window.posAPI.sync
        .estado()
        .then((e) => vivo && aplicar(e, false))
        .catch(() => undefined);
    }, 5000);
    return () => {
      vivo = false;
      window.clearInterval(t);
    };
  }, [aplicar]);

  const ejecutar = async (clave: string, fn: () => Promise<EstadoSyncCompleto>, exito: string, reiniciar = false) => {
    setOcupado(clave);
    setMensaje(null);
    try {
      aplicar(await fn(), reiniciar);
      setMensaje({ tipo: 'info', texto: exito });
    } catch (e) {
      setMensaje({ tipo: 'error', texto: mensajeError(e) });
    } finally {
      setOcupado(null);
    }
  };

  const ejecutarAhora = async () => {
    setOcupado('ahora');
    setMensaje(null);
    try {
      const e = await window.posAPI.sync.ahora();
      aplicar(e, false);
      setMensaje({ tipo: 'info', texto: e.resumenCiclo ? `Sincronización terminada · ${e.resumenCiclo.texto}` : 'Sincronización terminada' });
    } catch (e) {
      setMensaje({ tipo: 'error', texto: mensajeError(e) });
    } finally {
      setOcupado(null);
    }
  };

  if (!estado || !form) return <div className="pagina-scroll">{mensaje && <div className={`mensaje ${mensaje.tipo}`}>{mensaje.texto}</div>}</div>;

  const cambiar = (c: Partial<Formulario>) => setForm({ ...form, ...c });
  // La llave publica solo se pide al configurar: queda guardada en sync.json y no se vuelve a mostrar
  const llaveGuardada = estado.configurado && form.publishableKey === '';
  // Con la casilla de llave vacia el servidor conserva la ya guardada
  const guardar = () => window.posAPI.sync.guardarConfig(form);

  const conectar = async () => {
    setOcupado('conectar');
    setMensaje(null);
    try {
      await guardar();
      aplicar(await window.posAPI.sync.conectar(password), true);
      setPassword('');
      setMensaje({ tipo: 'info', texto: 'Sesión iniciada: la sincronización está activa' });
    } catch (e) {
      setMensaje({ tipo: 'error', texto: mensajeError(e) });
    } finally {
      setOcupado(null);
    }
  };

  const uso = estado.uso;
  const tonoUso = !uso ? '' : uso.porcentaje >= 90 ? ' critico' : uso.alerta70 ? ' alerta' : '';
  const desfase = estado.desfaseSeg;

  return (
    <div className="pagina-scroll">
      <div className="seccion ancho-ajustes">
        {mensaje && <div className={`mensaje ${mensaje.tipo}`}>{mensaje.texto}</div>}
        {estado.errorConfig && <div className="mensaje error">{estado.errorConfig}</div>}
        {estado.fase === 'bloqueado' && estado.mensaje && <div className="mensaje error">{estado.mensaje}</div>}
        {estado.fase !== 'bloqueado' && estado.mensaje && estado.habilitado && <div className="mensaje aviso">{estado.mensaje}</div>}
        {estado.aviso && (
          <div className="mensaje aviso">
            <div>{estado.aviso}</div>
            <button className="btn" disabled={ocupado !== null} onClick={() => void ejecutar('aviso', () => window.posAPI.sync.descartarAviso(), 'Aviso descartado')}>
              Entendido
            </button>
          </div>
        )}
        {estado.recuperando && <div className="mensaje aviso">Se detectó un respaldo restaurado: se está poniendo al día con la nube antes de subir nada.</div>}
        {estado.relojDesfasado && (
          <div className="mensaje aviso">
            El reloj de esta PC está desfasado {formatoCantidad(Math.round(Math.abs(desfase ?? 0) / 60))} min respecto al servidor. Corrige la fecha y
            hora de Windows; las ventas no se bloquean.
          </div>
        )}

        <div className="panel seccion">
          <h2>
            <Icono de={Cloud} /> Conexión con la nube
          </h2>
          <p className="ayuda tenue">
            Esta caja <strong>sube</strong> sus ventas, inventario y cambios de catálogo a tu proyecto de Supabase y <strong>baja</strong> los de las demás
            cajas (ventas, existencias, precios y catálogo). La contraseña solo sirve para iniciar sesión: no se guarda; la sesión queda cifrada con Windows.
          </p>
          <label className="check">
            <input type="checkbox" checked={form.habilitado} onChange={(e) => cambiar({ habilitado: e.target.checked })} />
            Activar la sincronización
          </label>
          <div className="rejilla-2">
            <label className="campo">
              <span>Entorno</span>
              <select value={form.entorno} onChange={(e) => cambiar({ entorno: e.target.value as Formulario['entorno'] })}>
                <option value="produccion">Producción</option>
                <option value="staging">Staging (pruebas)</option>
              </select>
            </label>
            <label className="campo">
              <span>URL de Supabase</span>
              <input placeholder="https://…supabase.co" maxLength={200} value={form.url} onChange={(e) => cambiar({ url: e.target.value })} />
            </label>
            <label className="campo">
              <span>Llave pública (publishable / anon)</span>
              <input
                placeholder={llaveGuardada ? 'Guardada (escribe otra para cambiarla)' : 'sb_publishable_… o anon key'}
                maxLength={600}
                value={form.publishableKey}
                onChange={(e) => cambiar({ publishableKey: e.target.value })}
              />
            </label>
            <label className="campo">
              <span>Correo de la terminal</span>
              <input type="email" maxLength={200} value={form.correo} onChange={(e) => cambiar({ correo: e.target.value })} />
            </label>
            <label className="campo">
              <span>Contraseña de la terminal</span>
              <input type="password" autoComplete="off" maxLength={200} value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
          </div>
          <p className="ayuda tenue">Nunca pegues aquí una llave <strong>service_role</strong> / <strong>secret</strong>: PePOS la rechaza.</p>
          <div className="fila acciones-respaldo">
            <button
              className="btn btn-grande fijo"
              disabled={ocupado !== null}
              onClick={() => void ejecutar('guardar', guardar, 'Configuración guardada', true)}
            >
              <Icono de={Save} />
              Guardar
            </button>
            <button className="btn btn-ok btn-grande fijo" disabled={ocupado !== null || !password || !form.correo} onClick={() => void conectar()}>
              <Icono de={LogIn} />
              {estado.tieneSesion ? 'Probar sesión' : 'Conectar'}
            </button>
            <button
              className="btn btn-grande fijo"
              disabled={ocupado !== null || !estado.tieneSesion}
              onClick={() => void ejecutar('cerrar', () => window.posAPI.sync.cerrarSesion(), 'Sesión cerrada')}
            >
              <Icono de={LogOut} />
              Cerrar sesión
            </button>
          </div>
        </div>

        <div className="panel seccion">
          <h2>Estado de esta terminal</h2>
          <dl className="resumen-respaldo">
            <dt>Sincronización</dt>
            <dd>{FASES[estado.fase]}</dd>
            <dt>Terminal</dt>
            <dd>
              {estado.terminal ? `${estado.terminal.terminalId} · caja ${estado.terminal.cajaId} · serie ${estado.terminal.serie}` : 'Sin identidad'}
            </dd>
            <dt>Último envío</dt>
            <dd>
              {estado.ultimoOk ? `${formatoFechaHora(estado.ultimoOk)} (${haceTexto(estado.ultimoOk)})` : 'Todavía no se ha enviado nada'}
            </dd>
            <dt>Pendientes por subir</dt>
            <dd>{formatoCantidad(estado.pendientes)}</dd>
            <dt>Última bajada</dt>
            <dd>
              {estado.ultimoPull
                ? `${formatoFechaHora(estado.ultimoPull)} (${haceTexto(estado.ultimoPull)}) · ${formatoCantidad(estado.ultimoPullCambios)} cambio(s)`
                : 'Todavía no se ha bajado nada'}
            </dd>
            <dt>Posición en la nube (servidor_seq)</dt>
            <dd>
              {formatoCantidad(estado.cursorServidor)} · {formatoCantidad(estado.bajadosTotal)} cambio(s) recibidos en total
            </dd>
            <dt>Último ciclo</dt>
            <dd>{estado.resumenCiclo ? estado.resumenCiclo.texto : 'Todavía no se ha sincronizado en esta sesión'}</dd>
            <dt>Reloj frente al servidor</dt>
            <dd>{desfase === null ? 'Sin medir' : `${desfase >= 0 ? '+' : '−'}${formatoCantidad(Math.abs(desfase))} s`}</dd>
          </dl>
          <div className="fila">
            <button
              className="btn btn-ok btn-grande fijo"
              disabled={ocupado !== null || !estado.habilitado || !estado.tieneSesion}
              onClick={() => void ejecutarAhora()}
            >
              <Icono de={RefreshCw} />
              {ocupado === 'ahora' ? 'Sincronizando…' : 'Sincronizar ahora'}
            </button>
          </div>
        </div>

        <CorteCompartido />

        <div className="panel seccion">
          <h2>Espacio usado en la nube</h2>
          {uso ? (
            <>
              <div className={`medidor${tonoUso}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(uso.porcentaje)}>
                <div className="medidor-lleno" style={{ width: `${Math.min(100, uso.porcentaje)}%` }} />
              </div>
              <p>
                <strong>{formatoTamano(uso.dbBytes)}</strong> de {formatoTamano(uso.limiteBytes)} · {formatoPorcentaje(uso.porcentaje)}
              </p>
              {uso.alerta70 && (
                <div className="mensaje aviso">Ya se usó el 70 % del espacio gratuito. Avisa al administrador antes de que se llene.</div>
              )}
            </>
          ) : (
            <p className="tenue">Sin consultar todavía (inicia sesión para verlo).</p>
          )}
        </div>

        <div className="panel seccion">
          <h2>Conflictos y errores ({formatoCantidad(estado.lista.length)})</h2>
          {estado.lista.length === 0 ? (
            <p className="tenue">Nada por revisar.</p>
          ) : (
            <table className="tabla">
              <thead>
                <tr>
                  <th>Cuándo</th>
                  <th>Qué</th>
                  <th>Detalle</th>
                  <th aria-label="Acciones" />
                </tr>
              </thead>
              <tbody>
                {estado.lista.slice(0, 30).map((c) => (
                  <tr key={c.id}>
                    <td>{formatoFechaHora(c.creadoEn)}</td>
                    <td>
                      {c.esError ? 'Error' : 'Conflicto'} · {c.tabla}
                      {c.filaId !== null ? ` ${c.filaId}` : ''}
                    </td>
                    <td>{c.detalle ?? c.tipo}</td>
                    <td className="acciones">
                      <button className="btn" disabled={ocupado !== null} onClick={() => void ejecutar(`rev${c.id}`, () => window.posAPI.sync.marcarRevisado(c.id), 'Marcado como revisado')}>
                        Revisado
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {estado.lista.length > 30 && <p className="tenue">Se muestran los 30 más recientes.</p>}
        </div>
      </div>
    </div>
  );
}
