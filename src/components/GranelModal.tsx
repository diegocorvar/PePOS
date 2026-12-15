import { useState } from 'react';
import Modal from './Modal';
import CampoNumero from './CampoNumero';
import type { ProductoBusqueda } from '../types/pos';
import { formatoCantidad, formatoMoneda, pesosACentavos, textoACantidad } from '../utils/format';

interface Props {
  producto: ProductoBusqueda;
  onAceptar: (cantidad: number) => void;
  onCerrar: () => void;
}

type Modo = 'peso' | 'importe';

/**
 * Captura de productos a granel por peso (kg) o por importe en pesos.
 * Por importe, la cantidad se guarda con 6 decimales para que
 * ROUND(cantidad x precio) reproduzca exactamente el importe pedido.
 */
export default function GranelModal({ producto, onAceptar, onCerrar }: Props) {
  const [modo, setModo] = useState<Modo>('peso');
  const [valor, setValor] = useState('');
  const precio = producto.precioVentaCentavos;

  let cantidad: number | null = null;
  let importe: number | null = null;
  if (modo === 'peso') {
    cantidad = textoACantidad(valor);
    importe = cantidad !== null ? Math.round(cantidad * precio) : null;
  } else {
    importe = pesosACentavos(valor);
    cantidad = importe !== null && precio > 0 ? Math.round((importe / precio) * 1e6) / 1e6 : null;
  }
  const valido = cantidad !== null && cantidad > 0 && cantidad <= 1000;

  const aceptar = () => {
    if (valido && cantidad !== null) onAceptar(cantidad);
  };

  const cambiarModo = (m: Modo) => {
    setModo(m);
    setValor('');
  };

  return (
    <Modal
      titulo={producto.nombreCompleto}
      ayuda={`${formatoMoneda(precio)} / ${producto.unidadClave} · Tab cambia modo`}
      angosto
      onCerrar={onCerrar}
      pie={
        <>
          <button className="btn" onClick={onCerrar}>
            Cancelar
          </button>
          <button className="btn btn-ok" disabled={!valido} onClick={aceptar}>
            Agregar
          </button>
        </>
      }
    >
      <div className="granel-modo">
        <button className={`btn${modo === 'peso' ? ' activa' : ''}`} tabIndex={-1} onClick={() => cambiarModo('peso')}>
          Por peso ({producto.unidadClave})
        </button>
        <button className={`btn${modo === 'importe' ? ' activa' : ''}`} tabIndex={-1} onClick={() => cambiarModo('importe')}>
          Por importe ($)
        </button>
      </div>
      <CampoNumero
        key={modo}
        autoFocus
        className="granel-input"
        placeholder={modo === 'peso' ? '0.000' : '$0.00'}
        valor={valor}
        onValor={setValor}
        onKeyDown={(e) => {
          if (e.key === 'Tab') {
            e.preventDefault();
            cambiarModo(modo === 'peso' ? 'importe' : 'peso');
          } else if (e.key === 'Enter') {
            e.preventDefault();
            aceptar();
          }
        }}
      />
      <div className="cobro-resumen">
        <div className="caja-dato">
          <div className="etiqueta">Cantidad</div>
          <div className="valor">{cantidad !== null ? `${formatoCantidad(cantidad, true)} ${producto.unidadClave}` : '—'}</div>
        </div>
        <div className="caja-dato">
          <div className="etiqueta">Importe</div>
          <div className="valor">{importe !== null ? formatoMoneda(importe) : '—'}</div>
        </div>
      </div>
    </Modal>
  );
}
