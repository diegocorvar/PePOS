import { useEffect, useMemo, useState } from 'react';
import type { CorteListado, OrdenCortes } from '../../types/pos';
import { formatoFechaHora, formatoMoneda } from '../../utils/format';
import { rangoPeriodo, type PeriodoRapido } from '../../utils/periodos';
import { mensajeError } from '../../utils/ui';
import DetalleCorteModal from '../DetalleCorteModal';

const PERIODOS: { id: PeriodoRapido; etiqueta: string }[] = [
  { id: 'todos', etiqueta: 'Todos' },
  { id: 'hoy', etiqueta: 'Hoy' },
  { id: '7dias', etiqueta: 'Últimos 7 días' },
  { id: 'mes', etiqueta: 'Este mes' },
];

const ORDENES: { id: OrdenCortes; etiqueta: string }[] = [
  { id: 'reciente', etiqueta: 'Más reciente' },
  { id: 'antiguo', etiqueta: 'Más antiguo' },
  { id: 'ventas', etiqueta: 'Mayor venta' },
  { id: 'diferencia', etiqueta: 'Con diferencia (faltante/sobrante)' },
];

const claseDiferencia = (d: number | null) => (d === null || d === 0 ? '' : d < 0 ? 'error-texto' : 'ok-texto');

function Tarjeta({ etiqueta, valor, clase }: { etiqueta: string; valor: string; clase?: string }) {
  return (
    <div className="caja-dato panel">
      <div className="etiqueta">{etiqueta}</div>
      <div className={`valor${clase ? ` ${clase}` : ''}`}>{valor}</div>
    </div>
  );
}

/** Historial completo de cortes cerrados: periodo rapido, dia, rango y orden; clic en una fila abre el detalle. */
export default function HistorialCortes({ recarga = 0 }: { recarga?: number }) {
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [orden, setOrden] = useState<OrdenCortes>('reciente');
  const [cortes, setCortes] = useState<CorteListado[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detalleId, setDetalleId] = useState<number | null>(null);

  useEffect(() => {
    let vigente = true;
    window.posAPI.turnos
      .listarCerrados({ desde, hasta, orden, limite: 1000 })
      .then((c) => {
        if (!vigente) return;
        setCortes(c);
        setError(null);
      })
      .catch((e) => vigente && setError(mensajeError(e)));
    return () => {
      vigente = false;
    };
  }, [desde, hasta, orden, recarga]);

  const aplicarPeriodo = (p: PeriodoRapido) => {
    const r = rangoPeriodo(p);
    setDesde(r.desde);
    setHasta(r.hasta);
  };
  const periodoActivo = PERIODOS.find((p) => {
    const r = rangoPeriodo(p.id);
    return r.desde === desde && r.hasta === hasta;
  })?.id;
  const dia = desde !== '' && desde === hasta ? desde : '';
  const hayFiltros = desde !== '' || hasta !== '' || orden !== 'reciente';
  const rangoInvertido = desde !== '' && hasta !== '' && desde > hasta;

  const totales = useMemo(() => {
    const lista = cortes ?? [];
    return {
      cantidad: lista.length,
      ventas: lista.reduce((s, c) => s + c.totalVentasCentavos, 0),
      diferencia: lista.reduce((s, c) => s + (c.diferenciaCentavos ?? 0), 0),
    };
  }, [cortes]);

  const conCaja = (cortes ?? []).some((c) => c.caja);
  return (
    <div className="pagina-scroll corte-vista">
      <div className="panel filtros-corte">
        <div className="filtros-fila">
          <div className="grupo-botones" role="group" aria-label="Periodo">
            {PERIODOS.map((p) => (
              <button
                key={p.id}
                className={`btn btn-tecla${periodoActivo === p.id ? ' activa' : ''}`}
                onClick={() => aplicarPeriodo(p.id)}
              >
                {p.etiqueta}
              </button>
            ))}
          </div>
          <label className="campo campo-fecha">
            <span>Día específico</span>
            <input
              type="date"
              value={dia}
              onChange={(e) => {
                setDesde(e.target.value);
                setHasta(e.target.value);
              }}
            />
          </label>
          <label className="campo campo-fecha">
            <span>Desde</span>
            <input type="date" value={desde} max={hasta || undefined} onChange={(e) => setDesde(e.target.value)} />
          </label>
          <label className="campo campo-fecha">
            <span>Hasta</span>
            <input type="date" value={hasta} min={desde || undefined} onChange={(e) => setHasta(e.target.value)} />
          </label>
          <label className="campo campo-orden">
            <span>Ordenar por</span>
            <select value={orden} onChange={(e) => setOrden(e.target.value as OrdenCortes)}>
              {ORDENES.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.etiqueta}
                </option>
              ))}
            </select>
          </label>
          <button
            className="btn"
            disabled={!hayFiltros}
            onClick={() => {
              setDesde('');
              setHasta('');
              setOrden('reciente');
            }}
          >
            Limpiar filtros
          </button>
        </div>
        {rangoInvertido && <div className="mensaje aviso">“Desde” es posterior a “Hasta”: no habrá resultados.</div>}
      </div>

      <div className="tarjetas-3">
        <Tarjeta etiqueta="Cortes encontrados" valor={String(totales.cantidad)} />
        <Tarjeta etiqueta="Ventas totales" valor={formatoMoneda(totales.ventas)} />
        <Tarjeta
          etiqueta="Diferencia acumulada"
          valor={formatoMoneda(totales.diferencia)}
          clase={claseDiferencia(totales.diferencia)}
        />
      </div>

      {error && <div className="mensaje error">{error}</div>}

      {/* Corte compartido: columna con la caja que cerro cada corte */}
      <div className="panel tabla-historial tabla-ancha">
        <table className="tabla">
          <thead>
            <tr>
              <th>Turno</th>
              {conCaja && <th title="Caja que cerró el corte">Caja</th>}
              <th>Apertura</th>
              <th>Cierre</th>
              <th>Cajero</th>
              <th className="num">Tickets</th>
              <th className="num">Ventas</th>
              <th className="num">Esperado</th>
              <th className="num">Contado</th>
              <th className="num">Diferencia</th>
            </tr>
          </thead>
          <tbody>
            {cortes && cortes.length === 0 && (
              <tr>
                <td colSpan={conCaja ? 10 : 9} className="tenue">
                  No hay cortes que coincidan con el filtro
                </td>
              </tr>
            )}
            {(cortes ?? []).map((c) => (
              <tr
                key={c.turnoId}
                className="fila-corte"
                tabIndex={0}
                onClick={() => setDetalleId(c.turnoId)}
                onKeyDown={(e) => e.key === 'Enter' && setDetalleId(c.turnoId)}
              >
                <td>#{c.turnoId}</td>
                {conCaja && <td>{c.caja ?? ''}</td>}
                <td>{formatoFechaHora(c.abiertoEn)}</td>
                <td>{formatoFechaHora(c.cerradoEn)}</td>
                <td>{c.usuarioCierreNombre ?? c.usuarioAperturaNombre}</td>
                <td className="num">{c.numeroTickets}</td>
                <td className="num">{formatoMoneda(c.totalVentasCentavos)}</td>
                <td className="num">{formatoMoneda(c.efectivoEsperadoCentavos)}</td>
                <td className="num">{c.efectivoContadoCentavos === null ? '—' : formatoMoneda(c.efectivoContadoCentavos)}</td>
                <td className={`num ${claseDiferencia(c.diferenciaCentavos)}`}>
                  {c.diferenciaCentavos === null ? '—' : formatoMoneda(c.diferenciaCentavos)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {detalleId !== null && <DetalleCorteModal turnoId={detalleId} onCerrar={() => setDetalleId(null)} />}
    </div>
  );
}
