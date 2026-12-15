import { useRef, useState } from 'react';
import Modal from './Modal';
import CampoNumero from './CampoNumero';
import { formatoMoneda, pesosACentavos, textoACantidad } from '../utils/format';
import { mensajeError } from '../utils/ui';

interface Props {
  onAceptar: (descripcion: string, precioCentavos: number, cantidad: number) => Promise<void>;
  onCerrar: () => void;
}

/** Ctrl+P: venta rapida de un producto sin codigo (descripcion libre + precio). */
export default function ArticuloComunModal({ onAceptar, onCerrar }: Props) {
  const [descripcion, setDescripcion] = useState('');
  const [precio, setPrecio] = useState('');
  const [cantidad, setCantidad] = useState('1');
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const refPrecio = useRef<HTMLInputElement>(null);
  const refCantidad = useRef<HTMLInputElement>(null);

  const centavos = pesosACentavos(precio);
  const unidades = textoACantidad(cantidad);
  const valido = centavos !== null && centavos > 0 && unidades !== null && unidades > 0 && Number.isInteger(unidades);

  const aceptar = async () => {
    if (!valido || centavos === null || unidades === null || ocupado) return;
    setOcupado(true);
    try {
      await onAceptar(descripcion.trim() || 'Artículo común', centavos, unidades);
    } catch (e) {
      setError(mensajeError(e));
      setOcupado(false);
    }
  };

  return (
    <Modal
      titulo="Artículo común"
      ayuda="Enter siguiente campo · Esc cancelar"
      angosto
      onCerrar={onCerrar}
      pie={
        <>
          <button className="btn" onClick={onCerrar}>
            Cancelar
          </button>
          <button className="btn btn-ok" disabled={!valido || ocupado} onClick={() => void aceptar()}>
            Agregar
          </button>
        </>
      }
    >
      <label className="campo">
        <span>Descripción</span>
        <input
          autoFocus
          maxLength={80}
          placeholder="Artículo común"
          value={descripcion}
          onChange={(e) => setDescripcion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              refPrecio.current?.focus();
            }
          }}
        />
      </label>
      <div className="rejilla-2">
        <label className="campo">
          <span>Precio (MXN)</span>
          <CampoNumero
            ref={refPrecio}
            placeholder="$0.00"
            valor={precio}
            onValor={(v) => {
              setPrecio(v);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (valido) void aceptar();
                else refCantidad.current?.focus();
              }
            }}
          />
        </label>
        <label className="campo">
          <span>Cantidad</span>
          <CampoNumero
            ref={refCantidad}
            valor={cantidad}
            onValor={setCantidad}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void aceptar();
              }
            }}
          />
        </label>
      </div>
      <div className="cobro-resumen">
        <div className="caja-dato">
          <div className="etiqueta">Importe</div>
          <div className="valor">{valido && centavos !== null && unidades !== null ? formatoMoneda(centavos * unidades) : '—'}</div>
        </div>
      </div>
      {error && <div className="mensaje error">{error}</div>}
    </Modal>
  );
}
