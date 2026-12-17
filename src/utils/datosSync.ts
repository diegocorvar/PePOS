// Refresco en segundo plano cuando `sync_pull` cambio datos locales (evento `sync:datos-actualizados`).
// Cada pantalla pide solo las categorias que le tocan y recarga LO INFORMATIVO (listas, existencias); nunca formularios
// con borrador ni el ticket abierto de Ventas: lo que el cajero ya escaneo no se altera en silencio.
import { useEffect, useRef } from 'react';
import type { CategoriaDatosSync, DatosActualizadosSync } from '../types/pos';

export function usarDatosSync(categorias: readonly CategoriaDatosSync[], alRecibir: (datos: DatosActualizadosSync) => void): void {
  const actual = useRef(alRecibir);
  actual.current = alRecibir;
  const clave = categorias.join('|');
  useEffect(() => {
    const interes = clave.split('|');
    return window.posAPI.sync.suscribirDatos((datos) => {
      if (datos.categorias.some((c) => interes.includes(c))) actual.current(datos);
    });
  }, [clave]);
}

/** Aviso discreto cuando cambia en la nube el precio de lineas que el ticket ya tiene (la venta conserva el precio escaneado). */
export function avisoPreciosCambiados(lineas: readonly { productoId: number; descripcion: string }[], productosConPrecioNuevo: readonly number[]): string | null {
  const afectadas = lineas.filter((l) => productosConPrecioNuevo.includes(l.productoId));
  if (afectadas.length === 0) return null;
  const nombres = [...new Set(afectadas.map((l) => l.descripcion))];
  const lista = nombres.length > 2 ? `${nombres.slice(0, 2).join(', ')} y ${nombres.length - 2} más` : nombres.join(' y ');
  return `Cambió en la nube el precio de ${lista}. Este ticket conserva el precio con que se agregó; los siguientes ya usan el nuevo.`;
}
