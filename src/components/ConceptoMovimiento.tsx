import type { MovimientoCaja } from '../types/pos';

/** Concepto de un movimiento de caja; en un pago a proveedor antepone el nombre del proveedor. */
export default function ConceptoMovimiento({ movimiento }: { movimiento: Pick<MovimientoCaja, 'tipo' | 'concepto' | 'proveedorNombre'> }) {
  if (movimiento.tipo === 'pago_proveedor') {
    return (
      <>
        <strong>{movimiento.proveedorNombre ?? 'Sin proveedor'}</strong>
        <span className="tenue"> · {movimiento.concepto}</span>
      </>
    );
  }
  return <>{movimiento.concepto}</>;
}
