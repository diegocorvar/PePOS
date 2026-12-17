// Textos de aviso de la sincronizacion (sin dependencias de la ventana: tambien los usan las pruebas).

/** Aviso discreto cuando cambia en la nube el precio de lineas que el ticket ya tiene (la venta conserva el precio escaneado). */
export function avisoPreciosCambiados(lineas: readonly { productoId: number; descripcion: string }[], productosConPrecioNuevo: readonly number[]): string | null {
  const afectadas = lineas.filter((l) => productosConPrecioNuevo.includes(l.productoId));
  if (afectadas.length === 0) return null;
  const nombres = [...new Set(afectadas.map((l) => l.descripcion))];
  const lista = nombres.length > 2 ? `${nombres.slice(0, 2).join(', ')} y ${nombres.length - 2} más` : nombres.join(' y ');
  return `Cambió en la nube el precio de ${lista}. Este ticket conserva el precio con que se agregó; los siguientes ya usan el nuevo.`;
}
