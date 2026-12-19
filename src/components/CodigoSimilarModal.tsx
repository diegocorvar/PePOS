import { useRef } from 'react';
import Modal from './Modal';
import type { SugerenciaCodigo } from '../types/pos';
import { esPorPeso } from '../utils/cantidades';
import { formatoCantidad, formatoMoneda } from '../utils/format';
import { separarCeros } from '../utils/codigoSinCeros';

interface Props {
  /** Lo que mando el escaner (sin el multiplicador cantidad*) */
  codigo: string;
  sugerencia: SugerenciaCodigo;
  /** Permiso productos.editar: sin el, solo se puede agregar al ticket */
  puedeEditar: boolean;
  onAgregar: (actualizarCodigo: boolean) => void;
  onCerrar: () => void;
}

/**
 * Un Enter que llega antes de esto tras abrir el modal es el de otro escaneo, no una decision del cajero:
 * se descarta para no confirmar la sugerencia por accidente.
 */
const ESPERA_ENTER_MS = 400;

const plural = (n: number, palabra: string) => `${n} ${palabra}${n === 1 ? '' : 's'}`;

/** Codigo alineado a la derecha: los ceros de mas se marcan y los que faltan dejan su hueco punteado. */
function CodigoComparado({ codigo, diferencia }: { codigo: string; diferencia: number }) {
  const { ceros, resto } = separarCeros(codigo);
  const extra = Math.max(0, diferencia);
  return (
    <span className="codigo-comparado num">
      {Array.from({ length: Math.max(0, -diferencia) }, (_, i) => (
        <span key={i} className="cero-falta" aria-hidden="true">
          0
        </span>
      ))}
      {extra > 0 && <mark className="cero-extra">{ceros.slice(0, extra)}</mark>}
      {ceros.slice(extra)}
      {resto}
    </span>
  );
}

/**
 * F1 Ventas: el codigo escaneado no existe tal cual, pero un unico producto activo tiene el mismo codigo con
 * otros ceros a la izquierda. El cajero confirma antes de agregarlo; con `productos.editar` tambien puede
 * guardar el codigo escaneado para que la proxima vez entre directo.
 */
export default function CodigoSimilarModal({ codigo, sugerencia, puedeEditar, onAgregar, onCerrar }: Props) {
  const abierto = useRef(performance.now());
  const { producto, codigoRegistrado, correccion } = sugerencia;
  // > 0: al registrado le faltan ceros; < 0: el escaneado llego sin ceros
  const diferencia = codigo.length - codigoRegistrado.length;
  const ceros = plural(Math.abs(diferencia), 'cero');

  const principal = () => onAgregar(puedeEditar);

  const atajos = {
    Enter: (e: KeyboardEvent | null) => {
      if (e?.repeat || performance.now() - abierto.current < ESPERA_ENTER_MS) return;
      // Enter sobre un boton enfocado (Tab) hace lo de ese boton
      if (e?.target instanceof HTMLButtonElement) return false;
      principal();
    },
  };

  return (
    <Modal
      titulo="¿Es este producto?"
      ayuda={puedeEditar ? 'Enter agregar y actualizar · Esc cancelar' : 'Enter agregar · Esc cancelar'}
      clase="codigo-similar"
      onCerrar={onCerrar}
      atajos={atajos}
      pie={
        <>
          <button className="btn pie-izquierda" onClick={onCerrar}>
            <kbd>Esc</kbd>
            Cancelar
          </button>
          {puedeEditar && (
            <button className="btn" onClick={() => onAgregar(false)}>
              Solo agregar al ticket
            </button>
          )}
          <button className="btn btn-ok" autoFocus onClick={principal}>
            <kbd>Enter</kbd>
            {puedeEditar ? 'Agregar y actualizar código' : 'Agregar al ticket'}
          </button>
        </>
      }
    >
      <div className="similar-producto">
        <strong className="similar-nombre">{producto.nombreCompleto}</strong>
        {sugerencia.presentacion && <span className="tenue">{sugerencia.presentacion}</span>}
      </div>

      <div className="cobro-resumen">
        <div className="caja-dato">
          <div className="etiqueta">Precio de venta</div>
          <div className="valor">{formatoMoneda(sugerencia.precioCentavos)}</div>
        </div>
        <div className="caja-dato">
          <div className="etiqueta">Existencia</div>
          <div className="valor">
            {producto.tipoVenta === 'paquete' ? '—' : `${formatoCantidad(producto.stock, esPorPeso(producto.tipoVenta, producto.unidadClave))} ${producto.unidadClave}`}
          </div>
        </div>
      </div>

      <div className="similar-codigos" role="group" aria-label="Comparación de códigos">
        <span className="etiqueta">Escaneado:</span>
        <CodigoComparado codigo={codigo} diferencia={diferencia} />
        <span className="etiqueta">Registrado:</span>
        <CodigoComparado codigo={codigoRegistrado} diferencia={-diferencia} />
      </div>

      <p className="similar-nota tenue">
        {diferencia > 0
          ? `Al código registrado le ${Math.abs(diferencia) === 1 ? 'falta' : 'faltan'} ${ceros} a la izquierda.`
          : `El código escaneado llegó sin ${ceros} a la izquierda.`}{' '}
        {puedeEditar &&
          (correccion === 'reemplazar'
            ? `Al actualizar, ${codigoRegistrado} se corrige a ${codigo} en el catálogo.`
            : `Al actualizar, ${codigo} se guarda como código adicional y ${codigoRegistrado} se conserva.`)}
      </p>
    </Modal>
  );
}
