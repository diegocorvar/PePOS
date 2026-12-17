import { useEffect, useState } from 'react';
import { Cloud, CloudAlert, CloudCheck, CloudOff, CloudUpload } from 'lucide-react';
import Icono from './Icono';
import type { ResumenSync } from '../types/pos';
import { detalleSync, presentarSync } from '../utils/sync';

interface Props {
  /** Quien puede configurar ve tambien el icono gris de «desactivada» */
  puedeConfigurar: boolean;
  onAbrir: () => void;
}

const ICONOS = { nube: Cloud, 'nube-ok': CloudCheck, 'nube-subiendo': CloudUpload, 'nube-apagada': CloudOff, 'nube-alerta': CloudAlert } as const;

/** Indicador compacto de la nube en la barra superior: sin animaciones, se refresca con un sondeo barato. */
export default function SyncIndicador({ puedeConfigurar, onAbrir }: Props) {
  const [resumen, setResumen] = useState<ResumenSync | null>(null);
  const [, setReloj] = useState(0);

  useEffect(() => {
    let vivo = true;
    const leer = () =>
      window.posAPI.sync
        .resumen()
        .then((r) => vivo && setResumen(r))
        .catch(() => undefined);
    void leer();
    const t = window.setInterval(() => {
      void leer();
      setReloj((n) => n + 1); // «hace X min» avanza aunque el estado no cambie
    }, 15_000);
    return () => {
      vivo = false;
      window.clearInterval(t);
    };
  }, []);

  if (!resumen) return null;
  if (!resumen.habilitado && !puedeConfigurar) return null;
  const p = presentarSync(resumen);
  const detalle = detalleSync(resumen);
  return (
    <button
      className={`btn btn-barra btn-sync sync-${p.tono}`}
      tabIndex={-1}
      title={detalle}
      aria-label={p.texto}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onAbrir}
    >
      <Icono de={ICONOS[p.icono]} />
      {p.insignia && <span className="sync-insignia">{p.insignia}</span>}
    </button>
  );
}
