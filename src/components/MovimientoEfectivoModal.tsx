import { useRef, useState } from 'react';
import Modal from './Modal';
import CampoNumero from './CampoNumero';
import type { TipoMovimientoCaja } from '../types/pos';
import { pesosACentavos } from '../utils/format';
import { mensajeError } from '../utils/ui';

interface Props {
  /** F7 = entrada, F8 = salida / pago a proveedor */
  tipo: 'entrada' | 'salida';
  onRegistrado: (mensaje: string) => void;
  onCerrar: () => void;
}

/** F7 / F8: entradas y salidas de efectivo del turno (libro de movimientos de caja). */
export default function MovimientoEfectivoModal({ tipo, onRegistrado, onCerrar }: Props) {
  const [monto, setMonto] = useState('');
  const [concepto, setConcepto] = useState('');
  const [proveedor, setProveedor] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const refConcepto = useRef<HTMLInputElement>(null);

  const centavos = pesosACentavos(monto);
  const entrada = tipo === 'entrada';

  const registrar = async () => {
    if (ocupado) return;
    if (!centavos) return setError('Captura un monto válido');
    if (concepto.trim() === '') return setError('Escribe el concepto del movimiento');
    setOcupado(true);
    try {
      const movimiento: TipoMovimientoCaja = entrada ? 'entrada' : proveedor ? 'pago_proveedor' : 'salida';
      await window.posAPI.turnos.registrarMovimiento(movimiento, centavos, concepto);
      onRegistrado(entrada ? 'Entrada de efectivo registrada' : proveedor ? 'Pago a proveedor registrado' : 'Salida de efectivo registrada');
    } catch (e) {
      setError(mensajeError(e));
      setOcupado(false);
    }
  };

  return (
    <Modal
      titulo={entrada ? 'Entrada de efectivo' : 'Salida de efectivo'}
      ayuda="Enter siguiente · Esc cancelar"
      angosto
      onCerrar={onCerrar}
      pie={
        <>
          <button className="btn" onClick={onCerrar}>
            Cancelar
          </button>
          <button className={`btn ${entrada ? 'btn-ok' : 'btn-peligro'}`} disabled={ocupado} onClick={() => void registrar()}>
            Registrar {entrada ? 'entrada' : 'salida'}
          </button>
        </>
      }
    >
      <label className="campo">
        <span>Monto (MXN)</span>
        <CampoNumero
          autoFocus
          className="granel-input"
          placeholder="$0.00"
          valor={monto}
          onValor={(v) => {
            setMonto(v);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              refConcepto.current?.focus();
            }
          }}
        />
      </label>
      <label className="campo">
        <span>Concepto</span>
        <input
          ref={refConcepto}
          maxLength={200}
          placeholder={entrada ? 'ej. cambio para la caja' : proveedor ? 'ej. Bimbo, factura 123' : 'ej. pago de garrafones'}
          value={concepto}
          onChange={(e) => {
            setConcepto(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void registrar();
            }
          }}
        />
      </label>
      {!entrada && (
        <label className="check">
          <input type="checkbox" checked={proveedor} onChange={(e) => setProveedor(e.target.checked)} />
          Es pago a proveedor
        </label>
      )}
      {error && <div className="mensaje error">{error}</div>}
    </Modal>
  );
}
