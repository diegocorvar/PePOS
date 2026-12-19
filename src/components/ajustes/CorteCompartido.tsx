import { useCallback, useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import Icono from '../Icono';
import { usarConfirmacion } from '../ConfirmModal';
import type { EstadoCorteGrupo } from '../../types/pos';
import { formatoFechaHora } from '../../utils/format';
import { usarDatosSync } from '../../utils/datosSync';
import { mensajeError } from '../../utils/ui';

const PROPIO = 'propio';

/**
 * Configuración → Sincronización → Corte de caja: esta caja lleva su propio corte o sigue el de otra (A, B, C...).
 * Cada caja configura SOLO su relación; el grupo (líder + quienes la siguen) cuenta un solo efectivo y cualquiera
 * de sus cajas puede cerrar el corte.
 */
export default function CorteCompartido() {
  const [estado, setEstado] = useState<EstadoCorteGrupo | null>(null);
  const [eleccion, setEleccion] = useState(PROPIO);
  const [ocupado, setOcupado] = useState(false);
  const [mensaje, setMensaje] = useState<{ tipo: 'error' | 'info'; texto: string } | null>(null);
  const { confirmar, dialogo } = usarConfirmacion();

  const cargar = useCallback(async (reiniciar: boolean) => {
    try {
      const e = await window.posAPI.corte.estado();
      setEstado(e);
      if (reiniciar) setEleccion(e.sigueA === null ? PROPIO : String(e.sigueA));
    } catch (err) {
      setMensaje({ tipo: 'error', texto: mensajeError(err) });
    }
  }, []);

  useEffect(() => {
    void cargar(true);
  }, [cargar]);

  // Otra caja empezó o dejó de seguir a esta: se refresca la lista sin tocar la elección en curso
  usarDatosSync(['ajustes', 'caja'], () => void cargar(false));

  if (!estado) return mensaje ? <div className={`mensaje ${mensaje.tipo}`}>{mensaje.texto}</div> : null;

  const actual = estado.sigueA === null ? PROPIO : String(estado.sigueA);
  const destino = eleccion === PROPIO ? null : Number(eleccion);
  const etiquetaDestino = estado.opciones.find((o) => o.terminal === destino)?.etiqueta ?? '';

  const guardar = async () => {
    if (eleccion === actual) return;
    const mensajeConfirmacion =
      destino === null ? (
        <>
          <p>
            La caja {estado.etiqueta} dejará de seguir el corte de la caja {estado.sigueAEtiqueta}. Lo vendido hasta ahora se queda en el corte del
            grupo; desde este momento esta caja hace <strong>su propio corte</strong> (su turno se reinicia con fondo $0).
          </p>
          <p className="tenue">Los cortes anteriores no cambian.</p>
        </>
      ) : (
        <>
          <p>
            La caja {estado.etiqueta} <strong>seguirá el corte de la caja {etiquetaDestino}</strong>: comparten un solo efectivo, un solo fondo y
            cualquiera de las dos puede cerrar el corte.
          </p>
          <p className="tenue">
            Lo que esta caja vendió desde su último cierre entra al próximo corte del grupo. El historial anterior no se mezcla.
          </p>
        </>
      );
    const ok = await confirmar({
      titulo: 'Corte de caja',
      mensaje: mensajeConfirmacion,
      confirmar: destino === null ? 'Volver a corte propio' : `Seguir a la caja ${etiquetaDestino}`,
    });
    if (!ok) return;
    setOcupado(true);
    setMensaje(null);
    try {
      const e = await window.posAPI.corte.configurar(destino);
      setEstado(e);
      setEleccion(e.sigueA === null ? PROPIO : String(e.sigueA));
      setMensaje({ tipo: 'info', texto: destino === null ? 'Esta caja vuelve a hacer su propio corte.' : `Esta caja sigue el corte de la caja ${etiquetaDestino}.` });
    } catch (err) {
      setMensaje({ tipo: 'error', texto: mensajeError(err) });
    } finally {
      setOcupado(false);
    }
  };

  const bloqueadaPorSeguidores = estado.seguidores.length > 0;

  return (
    <div className="panel seccion">
      <h2>
        <Icono de={Users} /> Corte de caja · Caja {estado.etiqueta}
      </h2>
      <p className="ayuda tenue">
        Si varias cajas comparten el mismo efectivo, las demás siguen el corte de una (la líder). El grupo cuenta un solo fondo y cualquiera de
        sus cajas puede cerrar el corte; las demás reinician su turno solas al recibirlo.
      </p>
      <div className="fila corte-grupo-fila">
        <label className="campo">
          <span>Corte de esta caja</span>
          <select value={eleccion} disabled={ocupado || bloqueadaPorSeguidores} onChange={(e) => setEleccion(e.target.value)}>
            <option value={PROPIO}>Corte propio (independiente)</option>
            {estado.opciones.map((o) => (
              <option key={o.terminal} value={String(o.terminal)} disabled={!o.disponible && String(o.terminal) !== actual} title={o.motivo ?? undefined}>
                Seguir el corte de Caja {o.etiqueta}
                {!o.disponible && String(o.terminal) !== actual ? ' (sigue a otra)' : ''}
              </option>
            ))}
          </select>
        </label>
        <button className="btn btn-ok fijo" disabled={ocupado || eleccion === actual} onClick={() => void guardar()}>
          Guardar
        </button>
      </div>
      {bloqueadaPorSeguidores && (
        <p className="ayuda">Las cajas {estado.seguidores.join(', ')} siguen el corte de esta: no puede seguir a otra.</p>
      )}
      {estado.grupo.length > 0 && (
        <p className="ayuda">
          Grupo de corte: <strong>{estado.grupo.join(', ')}</strong>
          {estado.sigueA !== null && estado.desde && ` · desde ${formatoFechaHora(estado.desde)}`}
        </p>
      )}
      {!estado.vinculoVigente && (
        <div className="mensaje aviso">La caja {estado.sigueAEtiqueta} ahora sigue a otra: mientras tanto esta caja hace su propio corte. Elige otra líder.</div>
      )}
      {mensaje && <div className={`mensaje ${mensaje.tipo}`}>{mensaje.texto}</div>}
      {dialogo}
    </div>
  );
}
