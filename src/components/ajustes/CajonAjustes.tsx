import { useEffect, useState } from 'react';
import { Inbox, KeyRound, X } from 'lucide-react';
import Icono from '../Icono';
import type { AjustesCajon, AperturaCajon } from '../../types/pos';
import { comboDeEvento, validarAtajo } from '../../utils/atajoCajon';
import { capturarTeclado, fijarAtajoCajon } from '../../utils/atajos';
import { mensajeError } from '../../utils/ui';

const MODOS: { id: AperturaCajon; titulo: string; detalle: string }[] = [
  { id: 'manual', titulo: 'Solo manual', detalle: 'Solo con el botón o el atajo de teclado' },
  { id: 'f12', titulo: 'Al presionar F12 (al abrir Cobrar)', detalle: 'Se abre en cuanto aparece la ventana de cobro con productos' },
  { id: 'al_cobrar', titulo: 'Al completar la venta', detalle: 'Se abre después de registrar el cobro' },
];

type Aviso = { tipo: 'info' | 'error'; texto: string } | null;

/** Configuracion del cajon de dinero. Cada cambio se guarda y se aplica al momento. */
export default function CajonAjustes() {
  const [ajustes, setAjustes] = useState<AjustesCajon | null>(null);
  const [capturando, setCapturando] = useState(false);
  const [rechazo, setRechazo] = useState<string | null>(null);
  const [aviso, setAviso] = useState<Aviso>(null);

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

  if (!ajustes) return aviso ? <div className={`mensaje ${aviso.tipo}`}>{aviso.texto}</div> : null;

  const empezar = () => {
    setRechazo(null);
    setAviso(null);
    setCapturando(true);
  };

  return (
    <div className="panel seccion">
      <h2>
        <Icono de={Inbox} /> Cajón de dinero
      </h2>
      <span className="tenue">Abrir automáticamente al vender. Los cambios se guardan al momento.</span>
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
      {aviso && !capturando && <div className={`mensaje ${aviso.tipo}`}>{aviso.texto}</div>}
    </div>
  );
}
