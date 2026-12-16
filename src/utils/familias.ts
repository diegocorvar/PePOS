// Reglas para convertir un producto en variante de otra familia. Las usan el repositorio (autoridad)
// y el modal de F3 (aviso previo), para que ambos digan lo mismo.
import type { TipoVenta } from '../types/pos';

export interface FamiliaForma {
  tipoVenta: TipoVenta;
  unidadClave: string;
  permiteDecimales: boolean;
}

/** Motivo por el que el producto no puede pasar a la familia destino; null si es compatible. */
export function motivoIncompatible(
  producto: { tipoVenta: TipoVenta; inventarioActual: number },
  destino: FamiliaForma,
): string | null {
  if ((producto.tipoVenta === 'paquete') !== (destino.tipoVenta === 'paquete')) {
    return producto.tipoVenta === 'paquete'
      ? 'Un paquete (combo) solo puede ser variante de otro paquete.'
      : 'La familia destino es un paquete (combo): solo admite paquetes.';
  }
  if (producto.tipoVenta === 'granel' && destino.tipoVenta !== 'granel') {
    return 'Este producto se vende a granel y la familia destino no.';
  }
  const fraccionario = Math.abs(producto.inventarioActual - Math.round(producto.inventarioActual)) > 1e-9;
  if (fraccionario && (destino.tipoVenta === 'unidad' || !destino.permiteDecimales)) {
    return `Este producto tiene una existencia con decimales y la familia destino se maneja en ${destino.unidadClave} por unidad.`;
  }
  return null;
}
