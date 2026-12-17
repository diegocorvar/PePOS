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
