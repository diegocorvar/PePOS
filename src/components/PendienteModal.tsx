import { useState } from 'react';
import Modal from './Modal';
import { mensajeError } from '../utils/ui';

interface Props {
  sugerencia: string;
  onAceptar: (alias: string) => Promise<void>;
  onCerrar: () => void;
}

/** F6: manda el ticket actual a pendiente (alias opcional) y abre uno nuevo. */
export default function PendienteModal({ sugerencia, onAceptar, onCerrar }: Props) {
  const [alias, setAlias] = useState(sugerencia);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const aceptar = async () => {
    if (ocupado) return;
    setOcupado(true);
    try {
      await onAceptar(alias.trim());
    } catch (e) {
      setError(mensajeError(e));
      setOcupado(false);
    }
  };

  return (
    <Modal
      titulo="Dejar ticket pendiente"
      ayuda="Enter confirmar · Esc cancelar"
      angosto
      onCerrar={onCerrar}
      pie={
        <>
          <button className="btn" onClick={onCerrar}>
            Cancelar
          </button>
          <button className="btn btn-ok" disabled={ocupado} onClick={() => void aceptar()}>
            Dejar pendiente y nuevo ticket
          </button>
        </>
      }
    >
      <label className="campo">
        <span>Nombre para identificar la venta (opcional)</span>
        <input
          autoFocus
          maxLength={40}
          value={alias}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setAlias(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void aceptar();
            }
          }}
        />
      </label>
      {error && <div className="mensaje error">{error}</div>}
    </Modal>
  );
}
