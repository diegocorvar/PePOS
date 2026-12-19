import { useState, type FocusEvent, type KeyboardEvent, type MouseEvent } from 'react';
import Modal from './Modal';
import CampoNumero from './CampoNumero';
import type { ProductoBusqueda } from '../types/pos';
import { formatoCantidad, formatoMoneda } from '../utils/format';
import {
  CAPTURA_PESO_VACIA,
  CAPTURA_PIEZAS_VACIA,
  MAXIMO_CAPTURA_GRANEL,
  UNIDAD_PIEZA,
  calcularCapturaPeso,
  editarCapturaPeso,
  editarPiezas,
  textoAPiezas,
} from '../utils/cantidades';

interface Props {
  producto: ProductoBusqueda;
  /** Se reemplaza la cantidad de una linea que ya esta en el ticket */
  reemplaza?: boolean;
  onAceptar: (cantidad: number) => void;
  onCerrar: () => void;
}

/** Ventana de cantidad de los productos a granel: por piezas enteras si la unidad es PZA, si no por peso o importe. */
export default function GranelModal(props: Props) {
  return props.producto.unidadClave === UNIDAD_PIEZA ? <CapturaPorPiezas {...props} /> : <CapturaPorPeso {...props} />;
}

/** Piezas enteras (cigarros sueltos, dulces). Sin captura por importe: daria fracciones de pieza. */
function CapturaPorPiezas({ producto, reemplaza, onAceptar, onCerrar }: Props) {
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
    if (piezas > MAXIMO_CAPTURA_GRANEL) return setError(`Máximo ${formatoCantidad(MAXIMO_CAPTURA_GRANEL)} piezas por captura.`);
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
            {reemplaza ? 'Cambiar' : 'Agregar'}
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

/** Propiedades de los campos de la ventana de peso: al entrar se selecciona todo, para sobrescribir el valor calculado. */
const SELECCIONAR_AL_ENTRAR = {
  onFocus: (e: FocusEvent<HTMLInputElement>) => e.currentTarget.select(),
  onMouseDown: (e: MouseEvent<HTMLInputElement>) => {
    if (document.activeElement === e.currentTarget) return;
    e.preventDefault(); // sin esto el clic coloca el cursor y deshace la seleccion
    e.currentTarget.focus();
  },
};

/** Productos a granel por peso o volumen: cantidad e importe lado a lado; cada uno calcula al otro. */
function CapturaPorPeso({ producto, reemplaza, onAceptar, onCerrar }: Props) {
  const [captura, setCaptura] = useState(CAPTURA_PESO_VACIA);
  const precio = producto.precioVentaCentavos;
  const { cantidad, textoCantidad, textoImporte, valida } = calcularCapturaPeso(captura, precio);
  const etiqueta = producto.unidadClave === 'LT' ? 'Volumen' : 'Peso';

  const aceptar = () => {
    if (valida && cantidad !== null) onAceptar(cantidad);
  };

  const alPresionar = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      aceptar();
    }
  };

  return (
    <Modal
      titulo={producto.nombreCompleto}
      ayuda={`${formatoMoneda(precio)} / ${producto.unidadClave}`}
      angosto
      onCerrar={onCerrar}
      pie={
        <>
          <button className="btn" onClick={onCerrar}>
            Cancelar
          </button>
          <button className="btn btn-ok" disabled={!valida} onClick={aceptar}>
            {reemplaza ? 'Cambiar' : 'Agregar'}
          </button>
        </>
      }
    >
      <div className="rejilla-2">
        <label className="campo">
          <span>
            {etiqueta} ({producto.unidadClave})
          </span>
          <CampoNumero
            {...SELECCIONAR_AL_ENTRAR}
            autoFocus
            className="granel-input"
            placeholder="0.000"
            valor={textoCantidad}
            onValor={(texto) => setCaptura((c) => editarCapturaPeso(c, 'cantidad', texto))}
            onKeyDown={alPresionar}
          />
        </label>
        <label className="campo">
          <span>Importe ($)</span>
          <CampoNumero
            {...SELECCIONAR_AL_ENTRAR}
            className="granel-input"
            placeholder="0.00"
            valor={textoImporte}
            onValor={(texto) => setCaptura((c) => editarCapturaPeso(c, 'importe', texto))}
            onKeyDown={alPresionar}
          />
        </label>
      </div>
    </Modal>
  );
}
