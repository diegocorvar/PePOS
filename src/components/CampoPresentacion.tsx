import type { Ref } from 'react';
import type { ProductoDetalle } from '../types/pos';
import { UNIDADES_PRESENTACION, UNIDAD_TEXTO_LIBRE, construirPresentacion, parsearPresentacion } from '../utils/presentacion';

/** Presentacion en captura: cantidad numerica + unidad estandarizada, o descripcion libre (unidad = UNIDAD_TEXTO_LIBRE) */
export interface ValorPresentacion {
  presCantidad: string;
  presUnidad: string;
  presTexto: string;
}

export function presentacionDesdeDetalle(d: ProductoDetalle): ValorPresentacion {
  const unidad = UNIDADES_PRESENTACION.find((u) => u === d.presentacionUnidad);
  if (d.presentacionCantidad !== null && unidad) {
    return { presCantidad: String(d.presentacionCantidad), presUnidad: unidad, presTexto: '' };
  }
  if (d.presentacion) return { presCantidad: '', presUnidad: UNIDAD_TEXTO_LIBRE, presTexto: d.presentacion };
  return { presCantidad: '', presUnidad: 'pza', presTexto: '' };
}

/** Texto canonico que se guardara ("600 ml", "1.5 L", "Familiar"); null si no hay presentacion */
export function presentacionVista(f: ValorPresentacion): string | null {
  if (f.presUnidad === UNIDAD_TEXTO_LIBRE) {
    const t = f.presTexto.trim().replace(/\s+/g, ' ');
    if (t === '') return null;
    const p = parsearPresentacion(t);
    return (p && construirPresentacion(p.cantidad, p.unidad)) ?? t;
  }
  const n = Number(f.presCantidad);
  return f.presCantidad.trim() === '' || !Number.isFinite(n) ? null : construirPresentacion(n, f.presUnidad);
}

/** Lo que se envia al proceso main. Lanza si la cantidad capturada no es valida. */
export function presentacionEntrada(f: ValorPresentacion): { cantidad: number | null; unidad: string | null; texto: string | null } {
  const estructurada = f.presUnidad !== UNIDAD_TEXTO_LIBRE && f.presCantidad.trim() !== '';
  const cantidad = estructurada ? Number(f.presCantidad) : null;
  if (estructurada && !(cantidad !== null && cantidad > 0 && construirPresentacion(cantidad, f.presUnidad))) {
    throw new Error('La cantidad de la presentación debe ser un número mayor que 0');
  }
  return {
    cantidad,
    unidad: estructurada ? f.presUnidad : null,
    texto: f.presUnidad === UNIDAD_TEXTO_LIBRE ? f.presTexto.trim() || null : null,
  };
}

interface Props {
  valor: ValorPresentacion;
  onCambiar: (campo: keyof ValorPresentacion, valor: string) => void;
  refEntrada?: Ref<HTMLInputElement>;
  /** id del <datalist> con las presentaciones que ya existen */
  sugerencias?: string;
  autoFocus?: boolean;
}

/** Control estructurado de presentacion: cantidad + unidad unidos, o texto libre. */
export default function CampoPresentacion({ valor, onCambiar, refEntrada, sugerencias, autoFocus }: Props) {
  const vista = presentacionVista(valor);
  return (
    <div className="campo">
      <span>Presentación</span>
      <div className="grupo-union">
        {valor.presUnidad === UNIDAD_TEXTO_LIBRE ? (
          <input
            ref={refEntrada}
            autoFocus={autoFocus}
            list={sugerencias}
            maxLength={60}
            placeholder="Familiar, Chico…"
            aria-label="Presentación (texto libre)"
            value={valor.presTexto}
            onChange={(e) => onCambiar('presTexto', e.target.value)}
          />
        ) : (
          <input
            ref={refEntrada}
            autoFocus={autoFocus}
            type="number"
            step="any"
            min="0"
            className="input-pres-cantidad"
            placeholder="Ej. 600"
            aria-label="Cantidad de la presentación"
            value={valor.presCantidad}
            onChange={(e) => onCambiar('presCantidad', e.target.value)}
            onWheel={(e) => e.currentTarget.blur()}
          />
        )}
        <select aria-label="Unidad de la presentación" value={valor.presUnidad} onChange={(e) => onCambiar('presUnidad', e.target.value)}>
          {UNIDADES_PRESENTACION.map((u) => (
            <option key={u} value={u}>
              {u}
            </option>
          ))}
          <option value={UNIDAD_TEXTO_LIBRE}>Texto libre</option>
        </select>
      </div>
      <span className="vista-previa">
        {vista ? (
          <>
            Se guardará como <strong>{vista}</strong>
          </>
        ) : (
          'Sin presentación'
        )}
      </span>
    </div>
  );
}
