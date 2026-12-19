import { useState } from 'react';
import { formatoCantidad, formatoMoneda } from '../../utils/format';

export interface PuntoLinea {
  /** Rotulo bajo el punto */
  eje: string;
  /** Encabezado del tooltip (fecha u hora) */
  titulo: string;
  unidades: number;
  gananciaCentavos: number;
}

interface Props {
  puntos: PuntoLinea[];
  descripcion: string;
  porPeso: boolean;
}

const W = 1280;
const H = 250;
const MARGEN = { izq: 56, der: 14, sup: 12, inf: 30 };

/** Escala "bonita" de hasta 4 intervalos con paso 1, 2, 2.5, 5 o 10 x 10^k unidades. */
function escala(maximo: number): { tope: number; marcas: number[] } {
  const bruto = Math.max(maximo, 1) / 4;
  const pot = 10 ** Math.floor(Math.log10(bruto));
  const f = bruto / pot;
  const paso = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * pot;
  const n = Math.ceil(Math.max(maximo, 1) / paso - 1e-9);
  return { tope: n * paso, marcas: Array.from({ length: n + 1 }, (_, i) => i * paso) };
}

/**
 * Evolucion de unidades vendidas de un producto en SVG nativo, sin animaciones. Cada punto es interactivo:
 * al pasar el cursor se resalta y el tooltip muestra el rotulo, las unidades y la ganancia de ese punto.
 */
export default function GraficaLinea({ puntos, descripcion, porPeso }: Props) {
  const [activo, setActivo] = useState<number | null>(null);
  const n = puntos.length;
  const anchoPlot = W - MARGEN.izq - MARGEN.der;
  const altoPlot = H - MARGEN.sup - MARGEN.inf;
  const maximo = Math.max(0, ...puntos.map((p) => p.unidades));
  const { tope, marcas } = escala(maximo);
  const banda = anchoPlot / Math.max(n, 1);
  const cadaN = Math.ceil(n / 24);
  const x = (i: number) => MARGEN.izq + (i + 0.5) * banda;
  const y = (v: number) => MARGEN.sup + altoPlot - (v / tope) * altoPlot;
  const linea = puntos.map((p, i) => `${Math.round(x(i) * 10) / 10},${Math.round(y(p.unidades) * 10) / 10}`).join(' ');
  const fmt = (v: number) => formatoCantidad(v, false);

  const centroPct = activo === null ? 0 : (x(activo) / W) * 100;
  const alineacion = centroPct > 70 ? '-100%' : centroPct < 30 ? '0%' : '-50%';

  return (
    <div className="grafica" onMouseLeave={() => setActivo(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={descripcion} className="grafica-svg ancha">
        {marcas.map((m) => (
          <g key={m}>
            <line x1={MARGEN.izq} x2={W - MARGEN.der} y1={y(m)} y2={y(m)} className="grafica-linea" />
            <text x={MARGEN.izq - 8} y={y(m) + 4} textAnchor="end" className="grafica-texto">
              {fmt(m)}
            </text>
          </g>
        ))}
        {activo !== null && <rect x={MARGEN.izq + activo * banda} y={MARGEN.sup} width={banda} height={altoPlot} className="grafica-resalte" />}
        {n > 1 && <polyline points={linea} className="linea-serie" />}
        {puntos.map((p, i) => (
          <g key={i}>
            <circle cx={x(i)} cy={y(p.unidades)} r={activo === i ? 6 : p.unidades > 0 ? 4 : 3} className={`linea-punto${p.unidades > 0 ? '' : ' cero'}${activo === i ? ' activo' : ''}`} />
            {i % cadaN === 0 && (
              <text x={x(i)} y={H - 10} textAnchor="middle" className="grafica-texto">
                {p.eje}
              </text>
            )}
            <rect x={MARGEN.izq + i * banda} y={MARGEN.sup} width={banda} height={altoPlot} className="grafica-zona" onMouseEnter={() => setActivo(i)} />
          </g>
        ))}
        <line x1={MARGEN.izq} x2={W - MARGEN.der} y1={y(0)} y2={y(0)} className="grafica-eje" />
      </svg>
      {activo !== null && (
        <div className="grafica-tooltip" style={{ left: `${centroPct}%`, transform: `translateX(${alineacion})` }}>
          <strong>{puntos[activo].titulo}</strong>
          <div className="tooltip-fila">
            <span className="muestra" style={{ background: 'var(--acento)' }} />
            <span>Unidades vendidas</span>
            <span className="num">{formatoCantidad(puntos[activo].unidades, porPeso && puntos[activo].unidades % 1 !== 0)}</span>
          </div>
          <div className="tooltip-fila">
            <span className="muestra" style={{ background: 'var(--cobro)' }} />
            <span>Ganancia</span>
            <span className="num">{formatoMoneda(puntos[activo].gananciaCentavos)}</span>
          </div>
        </div>
      )}
    </div>
  );
}
