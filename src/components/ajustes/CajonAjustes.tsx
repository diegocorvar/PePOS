import { useEffect, useState } from 'react';
import { Inbox, KeyRound, X } from 'lucide-react';
import CampoDiferido from './CampoDiferido';
import Icono from '../Icono';
import type { AjustesCajon, AjustesImpresora, AperturaCajon, ConexionCajon, ImpresoraDetectada } from '../../types/pos';
import { comboDeEvento, validarAtajo } from '../../utils/atajoCajon';
import { capturarTeclado, fijarAtajoCajon } from '../../utils/atajos';
import { bytesDeModelo, MODELOS_CAJON, type ModeloCajon } from '../../utils/cajonModelos';
import { mensajeError } from '../../utils/ui';

const MODOS: { id: AperturaCajon; titulo: string; detalle: string }[] = [
  { id: 'manual', titulo: 'Solo manual', detalle: 'Al vender, solo con el botón o el atajo de teclado' },
  { id: 'f12', titulo: 'Al presionar F12 (al abrir Cobrar)', detalle: 'Se abre en cuanto aparece la ventana de cobro con productos' },
  { id: 'al_cobrar', titulo: 'Al completar la venta', detalle: 'Se abre después de registrar el cobro' },
];

type Aviso = { tipo: 'info' | 'error'; texto: string } | null;

const PUERTOS_COMUNES = Array.from({ length: 9 }, (_, i) => `COM${i + 1}`);
const hex = (bytes: number[]) => bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');

interface Props {
  impresora: AjustesImpresora;
  /** null mientras se detectan */
  impresoras: ImpresoraDetectada[] | null;
}

/** Configuracion del cajon de dinero. Cada cambio se guarda y se aplica al momento. */
export default function CajonAjustes({ impresora, impresoras }: Props) {
  const [ajustes, setAjustes] = useState<AjustesCajon | null>(null);
  const [capturando, setCapturando] = useState(false);
  const [rechazo, setRechazo] = useState<string | null>(null);
  const [aviso, setAviso] = useState<Aviso>(null);
  const [puertos, setPuertos] = useState<string[]>([]);
  const [prueba, setPrueba] = useState<Aviso>(null);
  const [probando, setProbando] = useState(false);

  useEffect(() => {
    window.posAPI.caja
      .puertosSerie()
      .then(setPuertos)
      .catch(() => undefined);
  }, []);
  // El resultado de la prueba deja de ser cierto si cambia a donde se envia
  useEffect(() => setPrueba(null), [ajustes, impresora]);

  useEffect(() => {
    window.posAPI.caja
      .ajustesCajon()
      .then(setAjustes)
      .catch((e) => setAviso({ tipo: 'error', texto: mensajeError(e) }));
  }, []);

  const guardar = async (nuevos: AjustesCajon, texto: string) => {
    try {
      const guardados = await window.posAPI.caja.guardarAjustesCajon(nuevos);
      setAjustes(guardados);
      fijarAtajoCajon(guardados.atajo);
      setAviso({ tipo: 'info', texto });
    } catch (e) {
      setAviso({ tipo: 'error', texto: mensajeError(e) });
    }
  };

  // Grabador: el bus global queda en pausa; Esc (solo) cancela y un atajo valido se guarda
  useEffect(() => {
    if (!capturando || !ajustes) return;
    void window.posAPI.atajos.capturar(true).catch(() => undefined);
    const soltar = capturarTeclado((e) => {
      const combo = comboDeEvento(e);
      if (!combo) return;
      if (combo === 'Escape') {
        setCapturando(false);
        return;
      }
      const v = validarAtajo(combo);
      if (!v.ok) {
        setRechazo(v.motivo);
        return;
      }
      setCapturando(false);
      void guardar({ ...ajustes, atajo: v.combo }, `Atajo ${v.combo} asignado`);
    });
    const cancelar = () => setCapturando(false);
    window.addEventListener('blur', cancelar);
    return () => {
      soltar();
      window.removeEventListener('blur', cancelar);
      void window.posAPI.atajos.capturar(false).catch(() => undefined);
    };
  }, [capturando, ajustes]);

  const probar = async () => {
    setProbando(true);
    setPrueba(null);
    try {
      setPrueba({ tipo: 'info', texto: await window.posAPI.caja.probarCajon() });
    } catch (e) {
      setPrueba({ tipo: 'error', texto: mensajeError(e) });
    } finally {
      setProbando(false);
    }
  };

  if (!ajustes) return aviso ? <div className={`mensaje ${aviso.tipo}`}>{aviso.texto}</div> : null;

  const empezar = () => {
    setRechazo(null);
    setAviso(null);
    setCapturando(true);
  };

  const perfil = MODELOS_CAJON[ajustes.modelo];
  const bytes = bytesDeModelo(ajustes.modelo, ajustes.secuencia);
  const sinCajon = ajustes.modelo === 'ninguno';
  const otra = ajustes.impresora;
  const otraPerdida = otra !== '' && impresoras !== null && !impresoras.some((p) => p.name === otra);
  const cambiar = (cambios: Partial<AjustesCajon>) => void guardar({ ...ajustes, ...cambios }, 'Cajón guardado');

  return (
    <div className="panel seccion">
      <h2>
        <Icono de={Inbox} /> Cajón de dinero
      </h2>
      <span className="tenue">Los cambios se guardan al momento.</span>

      <label className="campo">
        <span>Modelo / protocolo</span>
        <select value={ajustes.modelo} onChange={(e) => cambiar({ modelo: e.target.value as ModeloCajon })}>
          {Object.entries(MODELOS_CAJON).map(([clave, m]) => (
            <option key={clave} value={clave}>
              {m.etiqueta}
              {m.hex ? ` · ${m.hex}` : ''}
            </option>
          ))}
        </select>
      </label>
      {ajustes.modelo === 'personalizada' && (
        <label className="campo">
          <span>Secuencia hexadecimal personalizada</span>
          <CampoDiferido maxLength={200} placeholder="1B 70 00 19 FA" valor={ajustes.secuencia} onConfirmar={(secuencia) => cambiar({ secuencia })} />
        </label>
      )}
      <span className="tenue nota">
        {perfil.nota}
        {!sinCajon && bytes && (
          <>
            {' '}
            Envía: <code>{hex(bytes)}</code>
          </>
        )}
      </span>

      {!sinCajon && (
        <>
          <label className="campo">
            <span>Conexión</span>
            <select value={ajustes.conexion} onChange={(e) => cambiar({ conexion: e.target.value as ConexionCajon })}>
              <option value="usb">USB (vía impresora de tickets)</option>
              <option value="serie">Puerto serie (COM)</option>
              <option value="archivo">Archivo (solo pruebas)</option>
            </select>
          </label>
          {ajustes.conexion === 'usb' && (
            <label className="campo">
              <span>Impresora a la que está conectado</span>
              <select value={otra} onChange={(e) => cambiar({ impresora: e.target.value })}>
                <option value="">La de tickets{impresora.destino ? ` (${impresora.destino})` : ' (sin elegir)'}</option>
                {otraPerdida && <option value={otra}>{otra}</option>}
                {impresoras?.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.displayName}
                  </option>
                ))}
              </select>
            </label>
          )}
          {ajustes.conexion === 'usb' && otraPerdida && (
            <div className="mensaje aviso" role="alert">
              «{otra}»: No detectada actualmente en Windows.
            </div>
          )}
          {ajustes.conexion === 'serie' && (
            <label className="campo">
              <span>Puerto {puertos.length === 0 && '(Windows no reporta puertos serie en este equipo)'}</span>
              <select value={ajustes.puerto} onChange={(e) => cambiar({ puerto: e.target.value })}>
                {[...new Set([...PUERTOS_COMUNES, ...puertos, ajustes.puerto])].map((p) => (
                  <option key={p} value={p}>
                    {p}
                    {puertos.includes(p) ? ' (detectado)' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          {ajustes.conexion === 'archivo' && (
            <label className="campo">
              <span>Archivo donde se guardan los bytes</span>
              <CampoDiferido maxLength={260} valor={ajustes.archivo} onConfirmar={(archivo) => cambiar({ archivo })} />
            </label>
          )}
        </>
      )}

      {aviso?.tipo === 'error' && (
        <div className="mensaje error" role="alert">
          {aviso.texto}
        </div>
      )}
      <button className="btn btn-ok btn-grande" disabled={sinCajon || probando} onClick={() => void probar()}>
        <Icono de={Inbox} />
        {probando ? 'Enviando…' : 'Probar apertura del cajón'}
      </button>
      {prueba && (
        <div className={`mensaje ${prueba.tipo}`} role="status">
          {prueba.texto}
        </div>
      )}

      <p className="tenue">Las entradas, salidas y pagos a proveedor (F7, F8 y Corte) siempre abren el cajón.</p>

      <h3>Abrir automáticamente al vender</h3>
      {MODOS.map((m) => (
        <label key={m.id} className={`opcion${ajustes.aperturaAuto === m.id ? ' activa' : ''}`}>
          <input
            type="radio"
            name="cajon-apertura"
            checked={ajustes.aperturaAuto === m.id}
            onChange={() => void guardar({ ...ajustes, aperturaAuto: m.id }, 'Apertura del cajón guardada')}
          />
          <span>
            <strong>{m.titulo}</strong>
            <small>{m.detalle}</small>
          </span>
        </label>
      ))}
      {ajustes.aperturaAuto === 'al_cobrar' && (
        <label className="check opcion-sub">
          <input
            type="checkbox"
            checked={ajustes.soloEfectivo}
            onChange={(e) => void guardar({ ...ajustes, soloEfectivo: e.target.checked }, 'Apertura del cajón guardada')}
          />
          Solo si la venta incluye efectivo
        </label>
      )}

      <h3>Atajo de teclado para abrir el cajón</h3>
      <div className="atajo-actual">
        <strong>{ajustes.atajo ?? 'Sin asignar'}</strong>
        {capturando ? (
          <button className="btn" onClick={() => setCapturando(false)}>
            <Icono de={X} />
            Cancelar captura
          </button>
        ) : (
          <>
            <button className="btn" onClick={empezar}>
              <Icono de={KeyRound} />
              {ajustes.atajo ? 'Cambiar atajo' : 'Asignar atajo'}
            </button>
            <button
              className="btn"
              disabled={!ajustes.atajo}
              onClick={() => void guardar({ ...ajustes, atajo: null }, 'Atajo eliminado')}
            >
              <Icono de={X} />
              Quitar atajo
            </button>
          </>
        )}
      </div>
      {capturando && <div className="mensaje info">Presiona la combinación deseada… (Esc cancelar)</div>}
      {capturando && rechazo && (
        <div className="mensaje error" role="alert">
          {rechazo}
        </div>
      )}
      {aviso?.tipo === 'info' && !capturando && <div className={`mensaje ${aviso.tipo}`}>{aviso.texto}</div>}
    </div>
  );
}
