import { useState } from 'react';
import Modal from './Modal';
import CampoNumero from './CampoNumero';
import type { ProductoBusqueda } from '../types/pos';
import { formatoCantidad, formatoMoneda, pesosACentavos, textoACantidad } from '../utils/format';
import { CAPTURA_PIEZAS_VACIA, UNIDAD_PIEZA, editarPiezas, textoAPiezas } from '../utils/cantidades';

interface Props {
  producto: ProductoBusqueda;
  onAceptar: (cantidad: number) => void;
  onCerrar: () => void;
}

type Modo = 'peso' | 'importe';

/** Tope de una sola captura (kg, litros o piezas): frena un codigo escaneado dentro del campo */
const MAXIMO = 1000;

/** Ventana de cantidad de los productos a granel: por piezas enteras si la unidad es PZA, si no por peso o importe. */
export default function GranelModal(props: Props) {
  return props.producto.unidadClave === UNIDAD_PIEZA ? <CapturaPorPiezas {...props} /> : <CapturaPorPeso {...props} />;
}

/** Piezas enteras (cigarros sueltos, dulces). Sin captura por importe: daria fracciones de pieza. */
function CapturaPorPiezas({ producto, onAceptar, onCerrar }: Props) {
  const [captura, setCaptura] = useState(CAPTURA_PIEZAS_VACIA);
  const [error, setError] = useState<string | null>(null);
  const precio = producto.precioVentaCentavos;
  const piezas = textoAPiezas(captura.texto);
  const mensaje =
    error ??
    (captura.rechazo ? `Solo piezas enteras: sin punto, coma ni signos.${captura.bloqueada ? ' Borra para capturar de nuevo.' : ''}` : null);

  const aceptar = () => {
    if (captura.bloqueada) return setError('No se admiten decimales. Borra y captura las piezas de nuevo.');
    if (piezas === null) return setError('Captura cuántas piezas son: un número entero de 1 en adelante.');
    if (piezas > MAXIMO) return setError(`Máximo ${formatoCantidad(MAXIMO)} piezas por captura.`);
    onAceptar(piezas);
  };

  return (
    <Modal
      titulo={producto.nombreCompleto}
      ayuda={`${formatoMoneda(precio)} / pza · Enter agregar · Esc cancelar`}
      angosto
      onCerrar={onCerrar}
      pie={
        <>
          <button className="btn" onClick={onCerrar}>
            Cancelar
          </button>
          <button className="btn btn-ok" onClick={aceptar}>
            Agregar
          </button>
        </>
      }
    >
      <label className="campo">
        <span>Cantidad (piezas)</span>
        <input
          autoFocus
          className="granel-input"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          placeholder="0"
          value={captura.texto}
          onChange={(e) => {
            const nuevo = e.target.value;
            setCaptura((c) => editarPiezas(c, nuevo));
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              aceptar();
            }
          }}
        />
      </label>
      <div className="cobro-resumen">
        <div className="caja-dato">
          <div className="etiqueta">Piezas</div>
          <div className="valor">{piezas !== null ? formatoCantidad(piezas) : '—'}</div>
        </div>
        <div className="caja-dato">
          <div className="etiqueta">Importe</div>
          <div className="valor">{piezas !== null ? formatoMoneda(piezas * precio) : '—'}</div>
        </div>
      </div>
      {mensaje && (
        <div className="mensaje error" role="alert">
          {mensaje}
        </div>
      )}
    </Modal>
  );
}

/**
 * Captura de productos a granel por peso (kg) o por importe en pesos.
 * Por importe, la cantidad se guarda con 6 decimales para que
 * ROUND(cantidad x precio) reproduzca exactamente el importe pedido.
 */
function CapturaPorPeso({ producto, onAceptar, onCerrar }: Props) {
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
  const valido = cantidad !== null && cantidad > 0 && cantidad <= MAXIMO;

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
