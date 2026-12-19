import { useState } from 'react';
import Modal from './Modal';
import CampoNumero from './CampoNumero';
import type { LineaTicket } from '../types/pos';
import { formatoCantidad, textoACantidad } from '../utils/format';
import { esPorPeso } from '../utils/cantidades';

interface Props {
  /** Linea seleccionada del ticket (null si no hay) */
  linea: LineaTicket | null;
  /** El siguiente producto que se escanee se agrega multiplicado por esta cantidad */
  onSiguiente: (cantidad: number) => void;
  /** Fija la cantidad (o peso, si es granel) de la linea seleccionada */
  onLinea: (cantidad: number) => void;
  onCerrar: () => void;
}

type Destino = 'siguiente' | 'linea';

/**
 * INS "Varios": captura una cantidad multiple o un peso. Antes de escanear
 * (el siguiente producto se multiplica) o despues (corrige la linea seleccionada).
 */
export default function VariosModal({ linea, onSiguiente, onLinea, onCerrar }: Props) {
  const [destino, setDestino] = useState<Destino>('siguiente');
  const [valor, setValor] = useState('');
  const cantidad = textoACantidad(valor);
  const valido = cantidad !== null && cantidad > 0 && cantidad <= 10000;
  const porPeso = destino === 'linea' && linea !== null && esPorPeso(linea.tipoVenta, linea.unidadClave);

  const aceptar = () => {
    if (!valido || cantidad === null) return;
    if (destino === 'linea' && linea) onLinea(cantidad);
    else onSiguiente(cantidad);
  };

  const alternar = () => {
    if (linea) setDestino((d) => (d === 'siguiente' ? 'linea' : 'siguiente'));
  };

  return (
    <Modal
      titulo="Varios"
      ayuda="Tab cambia destino · Enter aceptar · Esc cancelar"
      angosto
      onCerrar={onCerrar}
      pie={
        <>
          <button className="btn" onClick={onCerrar}>
            Cancelar
          </button>
          <button className="btn btn-ok" disabled={!valido} onClick={aceptar}>
            Aceptar
          </button>
        </>
      }
    >
      <div className="granel-modo">
        <button className={`btn${destino === 'siguiente' ? ' activa' : ''}`} tabIndex={-1} onClick={() => setDestino('siguiente')}>
          Siguiente producto
        </button>
        <button
          className={`btn${destino === 'linea' ? ' activa' : ''}`}
          tabIndex={-1}
          disabled={!linea}
          onClick={() => setDestino('linea')}
        >
          Línea seleccionada
        </button>
      </div>
      <p className="tenue" style={{ margin: 0 }}>
        {destino === 'linea' && linea
          ? `Nueva ${porPeso ? `cantidad (${linea.unidadClave})` : 'cantidad'} de: ${linea.descripcion} (ahora ${formatoCantidad(linea.cantidad / linea.factor, porPeso)})`
          : 'Captura la cantidad o el peso y escanea después el producto.'}
      </p>
      <CampoNumero
        key={destino}
        autoFocus
        className="granel-input"
        placeholder="0"
        valor={valor}
        onValor={setValor}
        onKeyDown={(e) => {
          if (e.key === 'Tab') {
            e.preventDefault();
            alternar();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            aceptar();
          }
        }}
      />
    </Modal>
  );
}
