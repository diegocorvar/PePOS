import { useState } from 'react';
import { formatoMoneda, formatoMonedaEntera } from '../../utils/format';

export interface SerieGrafica {
  nombre: string;
  /** Variable CSS del color (ej. 'var(--acento)') */
  color: string;
  /** Centavos, uno por categoria */
  valores: number[];
}

export interface CategoriaGrafica {
  eje: string;
  titulo: string;
}

interface Props {
  categorias: CategoriaGrafica[];
  series: SerieGrafica[];
  descripcion: string;
}

const W = 920;
const H = 250;
const MARGEN = { izq: 74, der: 10, sup: 10, inf: 30 };

/** Escala "bonita": hasta 5 marcas con paso 1, 2, 2.5, 5 o 10 x 10^k pesos. Devuelve centavos. */
function escalaY(maxCentavos: number): { tope: number; marcas: number[] } {
  const maxPesos = Math.max(maxCentavos / 100, 1);
  const bruto = maxPesos / 4;
  const pot = 10 ** Math.floor(Math.log10(bruto));
  const f = bruto / pot;
  const paso = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * pot;
  const n = Math.ceil(maxPesos / paso - 1e-9);
  return { tope: Math.round(n * paso * 100), marcas: Array.from({ length: n + 1 }, (_, i) => Math.round(i * paso * 100)) };
}

/**
 * Barras agrupadas en SVG nativo, sin librerias ni animaciones. Pasar el cursor sobre una categoria la
 * resalta y muestra un tooltip anclado a ella (solo cambia el estado al cruzar de una barra a otra).
 */
export default function GraficaBarras({ categorias, series, descripcion }: Props) {
  const [activa, setActiva] = useState<number | null>(null);
  const n = categorias.length;
  const anchoPlot = W - MARGEN.izq - MARGEN.der;
  const altoPlot = H - MARGEN.sup - MARGEN.inf;
  const maximo = Math.max(0, ...series.flatMap((s) => s.valores));
  const { tope, marcas } = escalaY(maximo);
  const banda = anchoPlot / n;
  const grupo = Math.min(banda * 0.8, 120);
  const barra = grupo / series.length;
  const cadaN = Math.ceil(n / 31);
  const y = (v: number) => MARGEN.sup + altoPlot - (v / tope) * altoPlot;
  const xBanda = (i: number) => MARGEN.izq + i * banda;

  const centroPct = activa === null ? 0 : ((xBanda(activa) + banda / 2) / W) * 100;
  const alineacion = centroPct > 70 ? '-100%' : centroPct < 30 ? '0%' : '-50%';

  return (
    <div className="grafica" onMouseLeave={() => setActiva(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={descripcion} className="grafica-svg">
        {marcas.map((m) => (
          <g key={m}>
            <line x1={MARGEN.izq} x2={W - MARGEN.der} y1={y(m)} y2={y(m)} className="grafica-linea" />
            <text x={MARGEN.izq - 8} y={y(m) + 4} textAnchor="end" className="grafica-texto">
              {formatoMonedaEntera(m)}
            </text>
          </g>
        ))}
        {categorias.map((c, i) => (
          <g key={i}>
            {activa === i && <rect x={xBanda(i)} y={MARGEN.sup} width={banda} height={altoPlot} className="grafica-resalte" />}
            {series.map((s, j) => {
              const alto = (s.valores[i] / tope) * altoPlot;
              return alto > 0 ? (
                <rect
                  key={s.nombre}
                  x={xBanda(i) + (banda - grupo) / 2 + j * barra}
                  y={MARGEN.sup + altoPlot - alto}
                  width={Math.max(barra - 1, 1)}
                  height={alto}
                  style={{ fill: s.color }}
                />
              ) : null;
            })}
            {i % cadaN === 0 && (
              <text x={xBanda(i) + banda / 2} y={H - 10} textAnchor="middle" className="grafica-texto">
                {c.eje}
              </text>
            )}
            <rect x={xBanda(i)} y={MARGEN.sup} width={banda} height={altoPlot} className="grafica-zona" onMouseEnter={() => setActiva(i)} />
          </g>
        ))}
        <line x1={MARGEN.izq} x2={W - MARGEN.der} y1={y(0)} y2={y(0)} className="grafica-eje" />
      </svg>
      {activa !== null && (
        <div className="grafica-tooltip" style={{ left: `${centroPct}%`, transform: `translateX(${alineacion})` }}>
          <strong>{categorias[activa].titulo}</strong>
          {series.map((s) => (
            <div key={s.nombre} className="tooltip-fila">
              <span className="muestra" style={{ background: s.color }} />
              <span>{s.nombre}</span>
              <span className="num">{formatoMoneda(s.valores[activa])}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
