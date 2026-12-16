import { useEffect, useMemo, useState } from 'react';
import type { ReporteFinanzas } from '../../types/pos';
import { formatoMoneda } from '../../utils/format';
import { clavesIntervalo, etiquetaClave, fechaISO, granularidadPara, rangoPeriodo, sumarDias, type Rango } from '../../utils/periodos';
import { mensajeError } from '../../utils/ui';
import GraficaBarras, { type CategoriaGrafica, type SerieGrafica } from './GraficaBarras';
import GraficaMetodos from './GraficaMetodos';

type Periodo = 'hoy' | '7dias' | 'mes' | 'anio' | 'personalizado';
type Vista = 'ventas' | 'flujo' | 'metodos';

const PERIODOS: { id: Periodo; etiqueta: string }[] = [
  { id: 'hoy', etiqueta: 'Hoy (por hora)' },
  { id: '7dias', etiqueta: 'Últimos 7 días' },
  { id: 'mes', etiqueta: 'Este mes (por día)' },
  { id: 'anio', etiqueta: 'Este año (por mes)' },
  { id: 'personalizado', etiqueta: 'Intervalo personalizado' },
];

const VISTAS: { id: Vista; etiqueta: string }[] = [
  { id: 'ventas', etiqueta: 'Ventas vs. Ganancia' },
  { id: 'flujo', etiqueta: 'Flujo de efectivo (Ingresos vs. Proveedores y Gastos)' },
  { id: 'metodos', etiqueta: 'Métodos de pago' },
];

function Kpi({ etiqueta, valor, clase }: { etiqueta: string; valor: string; clase?: string }) {
  return (
    <div className="caja-dato panel kpi">
      <div className="etiqueta">{etiqueta}</div>
      <div className={`valor${clase ? ` ${clase}` : ''}`}>{valor}</div>
    </div>
  );
}

/** Graficas financieras del periodo en SVG nativo: ventas vs. ganancia, flujo de efectivo y metodos de pago. */
export default function GraficasCorte() {
  const [periodo, setPeriodo] = useState<Periodo>('7dias');
  const [vista, setVista] = useState<Vista>('ventas');
  const [personalizado, setPersonalizado] = useState<Rango>(() => {
    const hoy = fechaISO(new Date());
    return { desde: sumarDias(hoy, -29), hasta: hoy };
  });
  const [reporte, setReporte] = useState<ReporteFinanzas | null>(null);
  const [error, setError] = useState<string | null>(null);

  const rango: Rango = periodo === 'personalizado' ? personalizado : rangoPeriodo(periodo);
  const valido = rango.desde !== '' && rango.hasta !== '' && rango.desde <= rango.hasta;
  const gran = valido ? granularidadPara(rango.desde, rango.hasta) : 'dia';

  useEffect(() => {
    if (!valido) return;
    let vigente = true;
    window.posAPI.reportes
      .finanzas(rango.desde, rango.hasta, gran)
      .then((r) => {
        if (!vigente) return;
        setReporte(r);
        setError(null);
      })
      .catch((e) => vigente && setError(mensajeError(e)));
    return () => {
      vigente = false;
    };
  }, [valido, rango.desde, rango.hasta, gran]);

  // Un punto por cada hora/dia/mes del intervalo, con ceros donde no hubo movimiento
  const { categorias, columnas } = useMemo(() => {
    if (!valido || !reporte || reporte.granularidad !== gran) return { categorias: [] as CategoriaGrafica[], columnas: [] };
    const claves = clavesIntervalo(rango.desde, rango.hasta, gran);
    const porClave = new Map(reporte.puntos.map((p) => [p.clave, p]));
    const compacta = claves.length > 12;
    return {
      categorias: claves.map((k) => etiquetaClave(k, gran, compacta)),
      columnas: claves.map((k) => porClave.get(k)),
    };
  }, [valido, reporte, gran, rango.desde, rango.hasta]);

  const t = reporte?.totales;
  const ticketPromedio = t && t.tickets > 0 ? Math.round(t.ventasCentavos / t.tickets) : 0;

  const series: SerieGrafica[] = useMemo(() => {
    const valores = (f: (p: NonNullable<(typeof columnas)[number]>) => number) => columnas.map((p) => (p ? f(p) : 0));
    if (vista === 'ventas') {
      return [
        { nombre: 'Total vendido', color: 'var(--acento)', valores: valores((p) => p.ventasCentavos) },
        { nombre: 'Ganancia bruta', color: 'var(--cobro)', valores: valores((p) => p.gananciaCentavos) },
      ];
    }
    return [
      { nombre: 'Ingresos en caja', color: 'var(--acento)', valores: valores((p) => p.ingresosCentavos) },
      { nombre: 'Pagos a proveedores', color: 'var(--aviso)', valores: valores((p) => p.proveedoresCentavos) },
      { nombre: 'Salidas operativas', color: 'var(--peligro)', valores: valores((p) => p.gastosCentavos) },
    ];
  }, [vista, columnas]);

  const totalSerie = (nombre: string): number => {
    if (!t) return 0;
    switch (nombre) {
      case 'Total vendido':
        return t.ventasCentavos;
      case 'Ganancia bruta':
        return t.gananciaCentavos;
      case 'Ingresos en caja':
        return t.ingresosCentavos;
      case 'Pagos a proveedores':
        return t.proveedoresCentavos;
      default:
        return t.gastosCentavos;
    }
  };

  const m = reporte?.metodos;
  const barrasMetodos = [
    { nombre: 'Efectivo', color: 'var(--cobro)', centavos: m?.efectivo ?? 0 },
    { nombre: 'Tarjeta', color: 'var(--acento)', centavos: m?.tarjeta ?? 0 },
    { nombre: 'Transferencia', color: 'var(--violeta)', centavos: m?.transferencia ?? 0 },
    ...(m && m.vales > 0 ? [{ nombre: 'Vales', color: 'var(--texto-3)', centavos: m.vales }] : []),
    { nombre: 'Crédito (fiado)', color: 'var(--aviso)', centavos: m?.credito ?? 0 },
  ];

  return (
    <div className="pagina-scroll corte-vista">
      <div className="panel filtros-corte">
        <div className="filtros-fila">
          <div className="grupo-botones" role="group" aria-label="Intervalo">
            {PERIODOS.map((p) => (
              <button
                key={p.id}
                className={`btn btn-tecla${periodo === p.id ? ' activa' : ''}`}
                onClick={() => setPeriodo(p.id)}
              >
                {p.etiqueta}
              </button>
            ))}
          </div>
          {periodo === 'personalizado' && (
            <>
              <label className="campo campo-fecha">
                <span>Desde</span>
                <input
                  type="date"
                  value={personalizado.desde}
                  max={personalizado.hasta || undefined}
                  onChange={(e) => setPersonalizado({ ...personalizado, desde: e.target.value })}
                />
              </label>
              <label className="campo campo-fecha">
                <span>Hasta</span>
                <input
                  type="date"
                  value={personalizado.hasta}
                  min={personalizado.desde || undefined}
                  onChange={(e) => setPersonalizado({ ...personalizado, hasta: e.target.value })}
                />
              </label>
            </>
          )}
        </div>
        {!valido && <div className="mensaje aviso">Elige un intervalo válido: “Desde” y “Hasta”, con “Desde” igual o anterior.</div>}
      </div>

      <div className="kpis">
        <Kpi etiqueta="Ventas totales" valor={formatoMoneda(t?.ventasCentavos ?? 0)} />
        <Kpi etiqueta="Utilidad bruta (ganancia)" valor={formatoMoneda(t?.gananciaCentavos ?? 0)} clase="verde-texto" />
        <Kpi etiqueta="Pagos a proveedores" valor={formatoMoneda(t?.proveedoresCentavos ?? 0)} clase="ambar-texto" />
        <Kpi etiqueta="Gastos / salidas operativas" valor={formatoMoneda(t?.gastosCentavos ?? 0)} clase="error-texto" />
        <Kpi etiqueta="Ticket promedio" valor={formatoMoneda(ticketPromedio)} />
      </div>

      {error && <div className="mensaje error">{error}</div>}

      <div className="panel grafica-panel">
        <div className="grupo-botones" role="tablist" aria-label="Gráfica">
          {VISTAS.map((v) => (
            <button
              key={v.id}
              role="tab"
              aria-selected={vista === v.id}
              className={`btn btn-tecla${vista === v.id ? ' activa' : ''}`}
              onClick={() => setVista(v.id)}
            >
              {v.etiqueta}
            </button>
          ))}
        </div>
        {vista === 'metodos' ? (
          <GraficaMetodos barras={barrasMetodos} />
        ) : (
          <>
            <div className="leyenda">
              {series.map((s) => (
                <span key={s.nombre} className="leyenda-item">
                  <span className="muestra" style={{ background: s.color }} />
                  {s.nombre}
                  <strong className="num">{formatoMoneda(totalSerie(s.nombre))}</strong>
                </span>
              ))}
            </div>
            {categorias.length > 0 ? (
              <GraficaBarras categorias={categorias} series={series} descripcion={VISTAS.find((v) => v.id === vista)?.etiqueta ?? ''} />
            ) : (
              <p className="tenue">{valido ? 'Cargando…' : ''}</p>
            )}
            {vista === 'flujo' && (
              <p className="tenue nota-lista">
                Ingresos en caja: ventas cobradas (sin fiado) y abonos de clientes. Los pagos a proveedores (inventario) se separan de las
                salidas operativas (gastos del local).
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
