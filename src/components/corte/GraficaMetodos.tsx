import { useState } from 'react';
import { formatoMoneda, formatoPorcentaje } from '../../utils/format';

export interface BarraMetodo {
  nombre: string;
  color: string;
  centavos: number;
}

const W = 920;
const FILA = 62;
const ETIQ = 150;
const TEXTO = 230;

/** Distribucion de las ventas por metodo de pago: una barra horizontal por metodo con monto y porcentaje. */
export default function GraficaMetodos({ barras }: { barras: BarraMetodo[] }) {
  const [activa, setActiva] = useState<number | null>(null);
  const total = barras.reduce((s, b) => s + b.centavos, 0);
  const maximo = Math.max(1, ...barras.map((b) => b.centavos));
  const ancho = W - ETIQ - TEXTO;
  const alto = barras.length * FILA + 10;

  return (
    <div className="grafica" onMouseLeave={() => setActiva(null)}>
      <svg viewBox={`0 0 ${W} ${alto}`} role="img" aria-label="Ventas por método de pago" className="grafica-svg">
        {barras.map((b, i) => {
          const y = 5 + i * FILA;
          const pct = total > 0 ? (b.centavos / total) * 100 : 0;
          return (
            <g key={b.nombre} onMouseEnter={() => setActiva(i)}>
              <rect x={0} y={y} width={W} height={FILA - 6} className={activa === i ? 'grafica-resalte' : 'grafica-zona'} />
              <text x={12} y={y + (FILA - 6) / 2 + 5} className="grafica-texto grande">
                {b.nombre}
              </text>
              <rect x={ETIQ} y={y + 12} width={ancho} height={FILA - 30} className="grafica-pista" />
              {b.centavos > 0 && (
                <rect x={ETIQ} y={y + 12} width={Math.max((b.centavos / maximo) * ancho, 2)} height={FILA - 30} style={{ fill: b.color }} />
              )}
              <text x={ETIQ + ancho + 14} y={y + (FILA - 6) / 2 + 5} className="grafica-texto grande">
                {formatoMoneda(b.centavos)} · {formatoPorcentaje(pct)}
              </text>
              <title>{`${b.nombre}: ${formatoMoneda(b.centavos)} (${formatoPorcentaje(pct)})`}</title>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
