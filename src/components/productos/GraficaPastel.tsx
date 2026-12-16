export interface Rebanada {
  nombre: string;
  valor: number;
  /** Variable CSS del color (ej. 'var(--serie-1)') */
  color: string;
  /** Valor ya formateado (unidades o pesos) para la leyenda */
  valorTexto: string;
  /** Cantidad, monto y ganancia ya formateados, para la linea de detalle */
  detalle: string;
}

interface Props {
  rebanadas: Rebanada[];
  /** Titulo accesible de la grafica */
  descripcion: string;
  activa: number | null;
  /** Cursor sobre una rebanada / fila de la leyenda (null al salir) */
  onHover: (i: number | null) => void;
  /** Clic: fija o libera la rebanada resaltada */
  onFijar: (i: number) => void;
  /** Texto del centro cuando no hay rebanada activa */
  etiquetaTotal: string;
  formatoPct: (n: number) => string;
}

const C = 110;
const R_EXT = 98;
const R_INT = 58;
const R_ACTIVA = 106;

const redondo = (n: number) => Math.round(n * 100) / 100;

function arco(a0: number, a1: number, rExt: number): string {
  const punto = (a: number, r: number) => `${redondo(C + r * Math.sin(a))} ${redondo(C - r * Math.cos(a))}`;
  const grande = a1 - a0 > Math.PI ? 1 : 0;
  return `M${punto(a0, rExt)}A${rExt} ${rExt} 0 ${grande} 1 ${punto(a1, rExt)}L${punto(a1, R_INT)}A${R_INT} ${R_INT} 0 ${grande} 0 ${punto(a0, R_INT)}Z`;
}

/**
 * Donut SVG nativo con leyenda interactiva. Pasar el cursor por una rebanada o una fila de la leyenda la resalta
 * (crece hacia afuera, sin animacion) y su detalle aparece bajo la grafica; el clic la deja fija.
 */
export default function GraficaPastel({ rebanadas, descripcion, activa, onHover, onFijar, etiquetaTotal, formatoPct }: Props) {
  const total = rebanadas.reduce((s, r) => s + Math.max(r.valor, 0), 0);
  const pct = (i: number) => (total > 0 ? (Math.max(rebanadas[i].valor, 0) / total) * 100 : 0);

  let angulo = 0;
  const trazos = rebanadas.map((r, i) => {
    const barrido = total > 0 ? (Math.max(r.valor, 0) / total) * Math.PI * 2 : 0;
    const a0 = angulo;
    angulo += barrido;
    // Una rebanada del 100% no se puede trazar como arco (inicio = fin): se recorta una fraccion imperceptible
    const a1 = Math.min(a0 + barrido, a0 + Math.PI * 2 - 0.0005);
    return { i, a0, a1, visible: barrido > 0, color: r.color };
  });

  return (
    <div className="pastel" onMouseLeave={() => onHover(null)}>
      <div className="pastel-grafica">
        <svg viewBox="0 0 220 220" role="img" aria-label={descripcion} className="pastel-svg">
          {total <= 0 && <circle cx={C} cy={C} r={(R_EXT + R_INT) / 2} className="pastel-vacio" />}
          {trazos
            .filter((t) => t.visible)
            .map((t) => (
              <path
                key={t.i}
                d={arco(t.a0, t.a1, activa === t.i ? R_ACTIVA : R_EXT)}
                style={{ fill: t.color }}
                className="pastel-rebanada"
                onMouseEnter={() => onHover(t.i)}
                onClick={() => onFijar(t.i)}
              />
            ))}
          <text x={C} y={C - 2} textAnchor="middle" className="pastel-centro-valor">
            {activa !== null ? formatoPct(pct(activa)) : etiquetaTotal}
          </text>
          <text x={C} y={C + 20} textAnchor="middle" className="pastel-centro-texto">
            {activa !== null ? 'del total' : total > 0 ? 'Top 6 + otros' : 'Sin ventas'}
          </text>
        </svg>
      </div>
      <div className="pastel-leyenda" role="list">
        {rebanadas.map((r, i) => (
          <button
            key={r.nombre}
            role="listitem"
            className={`pastel-item${activa === i ? ' activa' : ''}`}
            onMouseEnter={() => onHover(i)}
            onClick={() => onFijar(i)}
            title={r.nombre}
          >
            <span className="muestra" style={{ background: r.color }} />
            <span className="pastel-nombre">{r.nombre}</span>
            <span className="num pastel-valor">{r.valorTexto}</span>
            <span className="num pastel-pct tenue">{formatoPct(pct(i))}</span>
          </button>
        ))}
      </div>
      <div className="pastel-detalle" aria-live="polite">
        {activa !== null ? (
          <>
            <strong>{rebanadas[activa].nombre}</strong>
            <span>
              {rebanadas[activa].detalle} · {formatoPct(pct(activa))}
            </span>
          </>
        ) : (
          <span className="tenue">Pasa el cursor o haz clic en una rebanada para ver su detalle</span>
        )}
      </div>
    </div>
  );
}
