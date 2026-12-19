import { useState } from 'react';
import type { FilaAnalitica } from '../../types/pos';
import { formatoCantidad, formatoMoneda, formatoPorcentaje } from '../../utils/format';

const W = 1280;
const FILA = 44;
const ETIQ = 330;
const TEXTO = 340;
const MAX_NOMBRE = 36;

const recortar = (t: string) => (t.length > MAX_NOMBRE ? `${t.slice(0, MAX_NOMBRE - 1)}…` : t);

/**
 * Productos que mas ganancia dejan: una barra horizontal por producto, proporcional a la ganancia en pesos,
 * con unidades vendidas y margen (ganancia / ingresos).
 */
export default function BarrasRentabilidad({ filas }: { filas: FilaAnalitica[] }) {
  const [activa, setActiva] = useState<number | null>(null);
  const maximo = Math.max(1, ...filas.map((f) => f.gananciaCentavos));
  const ancho = W - ETIQ - TEXTO;
  const alto = filas.length * FILA + 8;

  return (
    <div className="grafica" onMouseLeave={() => setActiva(null)}>
      <svg viewBox={`0 0 ${W} ${alto}`} role="img" aria-label="Productos con mayor ganancia" className="grafica-svg">
        {filas.map((f, i) => {
          const y = 4 + i * FILA;
          const margen = f.ingresosCentavos > 0 ? (f.gananciaCentavos / f.ingresosCentavos) * 100 : 0;
          const unidades = `${formatoCantidad(f.unidades, f.porPeso && f.unidades % 1 !== 0)} unid.`;
          return (
            <g key={f.productoId} onMouseEnter={() => setActiva(i)}>
              <rect x={0} y={y} width={W} height={FILA - 4} className={activa === i ? 'grafica-resalte' : 'grafica-zona'} />
              <text x={10} y={y + (FILA - 4) / 2 + 5} className="grafica-texto grande">
                {i + 1}. {recortar(f.nombre)}
              </text>
              <rect x={ETIQ} y={y + 10} width={ancho} height={FILA - 24} className="grafica-pista" />
              {f.gananciaCentavos > 0 && (
                <rect x={ETIQ} y={y + 10} width={Math.max((f.gananciaCentavos / maximo) * ancho, 2)} height={FILA - 24} style={{ fill: 'var(--cobro)' }} />
              )}
              <text x={ETIQ + ancho + 12} y={y + (FILA - 4) / 2 + 5} className="grafica-texto grande">
                {formatoMoneda(f.gananciaCentavos)} · {unidades} · {formatoPorcentaje(margen)}
              </text>
              <title>{`${f.nombre}: ganancia ${formatoMoneda(f.gananciaCentavos)}, ${unidades}, margen ${formatoPorcentaje(margen)}`}</title>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
