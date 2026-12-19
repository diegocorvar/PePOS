import { useRef, useState } from 'react';
import Modal from './Modal';
import CampoNumero from './CampoNumero';
import type { OpcionCatalogo, TipoMovimientoCaja } from '../types/pos';
import SelectorProveedor from './SelectorProveedor';
import { pesosACentavos } from '../utils/format';
import { mensajeError } from '../utils/ui';

interface Props {
  /** F7 = entrada, F8 = salida / pago a proveedor */
  tipo: 'entrada' | 'salida';
  onRegistrado: (mensaje: string, avisoCajon: string | null) => void;
  onCerrar: () => void;
}

/** F7 / F8: entradas y salidas de efectivo del turno (libro de movimientos de caja). */
export default function MovimientoEfectivoModal({ tipo, onRegistrado, onCerrar }: Props) {
  const [monto, setMonto] = useState('');
  const [concepto, setConcepto] = useState('');
  const [esPago, setEsPago] = useState(false);
  const [proveedor, setProveedor] = useState<OpcionCatalogo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const refConcepto = useRef<HTMLInputElement>(null);

  const centavos = pesosACentavos(monto);
  const entrada = tipo === 'entrada';

  const registrar = async () => {
    if (ocupado) return;
    if (!centavos) return setError('Captura un monto válido');
    if (esPago && !proveedor) return setError('Elige el proveedor al que se le paga');
    if (!esPago && concepto.trim() === '') return setError('Escribe el concepto del movimiento');
    setOcupado(true);
    try {
      const movimiento: TipoMovimientoCaja = entrada ? 'entrada' : esPago ? 'pago_proveedor' : 'salida';
      const r = await window.posAPI.turnos.registrarMovimiento(movimiento, centavos, concepto, esPago ? proveedor?.id : null);
      onRegistrado(
        entrada ? 'Entrada de efectivo registrada' : esPago ? 'Pago a proveedor registrado' : 'Salida de efectivo registrada',
        r.avisoCajon,
      );
    } catch (e) {
      setError(mensajeError(e));
      setOcupado(false);
    }
  };

  return (
    <Modal
      titulo={entrada ? 'Entrada de efectivo' : esPago ? 'Pago a proveedor' : 'Salida de efectivo'}
      ayuda="Enter siguiente · Esc cancelar"
      angosto
      // Mientras se registra no se puede cancelar: el movimiento ya va en camino
      onCerrar={() => !ocupado && onCerrar()}
      pie={
        <>
          <button className="btn" disabled={ocupado} onClick={onCerrar}>
            Cancelar
          </button>
          <button className={`btn ${entrada ? 'btn-ok' : 'btn-peligro'}`} disabled={ocupado} onClick={() => void registrar()}>
            Registrar {entrada ? 'entrada' : esPago ? 'pago a proveedor' : 'salida'}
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
      {esPago && <SelectorProveedor valor={proveedor} onCambiar={(p) => { setProveedor(p); setError(null); }} />}
      <label className="campo">
        <span>{esPago ? 'Concepto (opcional)' : 'Concepto'}</span>
        <input
          ref={refConcepto}
          maxLength={200}
          placeholder={entrada ? 'ej. cambio para la caja' : esPago ? 'Nota o folio de factura (opcional)' : 'ej. pago de garrafones'}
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
          <input type="checkbox" checked={esPago} onChange={(e) => setEsPago(e.target.checked)} />
          Es pago a proveedor
        </label>
      )}
      {error && <div className="mensaje error">{error}</div>}
    </Modal>
  );
}
