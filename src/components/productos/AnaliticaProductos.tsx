import { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { AnaliticaProductos as Analitica, EvolucionProducto, FilaAnalitica, OpcionCatalogo, ProductoBusqueda } from '../../types/pos';
import { formatoCantidad, formatoDecimal1, formatoMoneda, formatoPorcentaje, formatoFecha } from '../../utils/format';
import {
  clavesIntervalo,
  diasEntre,
  etiquetaClave,
  granularidadPara,
  hoyISO,
  rangoPeriodo,
  sumarDias,
  type Rango,
} from '../../utils/periodos';
import { mensajeError } from '../../utils/ui';
import BuscadorModal from '../BuscadorModal';
import Icono from '../Icono';
import BarrasRentabilidad from './BarrasRentabilidad';
import GraficaLinea, { type PuntoLinea } from './GraficaLinea';
import GraficaPastel, { type Rebanada } from './GraficaPastel';

type Periodo = 'hoy' | '7dias' | 'mes' | 'anio' | 'personalizado';
type Metrica = 'unidades' | 'ganancia';
type Ranking = 'mas' | 'menos';

const PERIODOS: { id: Periodo; etiqueta: string }[] = [
  { id: 'hoy', etiqueta: 'Hoy' },
  { id: '7dias', etiqueta: 'Últimos 7 días' },
  { id: 'mes', etiqueta: 'Este mes' },
  { id: 'anio', etiqueta: 'Este año' },
  { id: 'personalizado', etiqueta: 'Intervalo personalizado' },
];

const COLORES = ['var(--serie-1)', 'var(--serie-2)', 'var(--serie-3)', 'var(--serie-4)', 'var(--serie-5)', 'var(--serie-6)'];
const TOP_PASTEL = 6;
const TOP_RENTABLES = 8;

const cantidad = (f: { unidades: number; porPeso: boolean }) => formatoCantidad(f.unidades, f.porPeso && f.unidades % 1 !== 0);
const existenciaTexto = (n: number | null, porPeso: boolean) => (n === null ? '—' : formatoCantidad(n, porPeso && n % 1 !== 0));

function Kpi({ etiqueta, valor, detalle, clase }: { etiqueta: string; valor: string; detalle?: string; clase?: string }) {
  return (
    <div className="caja-dato panel kpi">
      <div className="etiqueta">{etiqueta}</div>
      <div className={`valor${clase ? ` ${clase}` : ''}`} title={valor}>
        {valor}
      </div>
      {detalle !== undefined && <div className="tenue kpi-detalle">{detalle}</div>}
    </div>
  );
}

function detalleCobertura(e: EvolucionProducto): string | undefined {
  if (e.existencia === null) return undefined;
  if (e.existencia >= 0) return `Existencia actual: ${existenciaTexto(e.existencia, e.porPeso)}`;
  return `Déficit: ${existenciaTexto(-e.existencia, e.porPeso)} (existencia ${existenciaTexto(e.existencia, e.porPeso)})`;
}

/** Texto de cobertura: existencia actual / velocidad diaria de venta. Nunca muestra dias negativos. */
function textoCobertura(existencia: number | null, velocidad: number): string {
  if (existencia === null) return 'No lleva inventario';
  if (existencia <= 0) return 'Sin existencia';
  if (velocidad <= 0) return 'Sin movimiento';
  const dias = Math.round(existencia / velocidad);
  if (dias > 365) return 'Alcanza para más de un año';
  if (dias < 1) return 'Alcanza para menos de 1 día';
  return `Alcanza para ~${formatoCantidad(dias)} ${dias === 1 ? 'día' : 'días'}`;
}

/**
 * F3 > Graficas y analisis: KPIs del periodo, pastel con rankings, evolucion de un producto y top de rentabilidad,
 * todo en SVG nativo sobre tickets cerrados. Las ventas futuras no existen: el intervalo se recorta a hoy.
 */
export default function AnaliticaProductos() {
  const [periodo, setPeriodo] = useState<Periodo>('7dias');
  const [personalizado, setPersonalizado] = useState<Rango>(() => {
    const hoy = hoyISO();
    return { desde: sumarDias(hoy, -29), hasta: hoy };
  });
  const [departamentos, setDepartamentos] = useState<OpcionCatalogo[]>([]);
  const [departamentoId, setDepartamentoId] = useState<number | null>(null);
  const [datos, setDatos] = useState<Analitica | null>(null);
  const [metrica, setMetrica] = useState<Metrica>('unidades');
  const [ranking, setRanking] = useState<Ranking>('mas');
  const [hover, setHover] = useState<number | null>(null);
  const [fija, setFija] = useState<number | null>(null);
  // Producto de la evolucion: null = el mas vendido del periodo hasta que el usuario elija uno
  const [elegido, setElegido] = useState<{ id: number; nombre: string } | null>(null);
  const [buscando, setBuscando] = useState(false);
  const [evolucion, setEvolucion] = useState<EvolucionProducto | null>(null);
  const [error, setError] = useState<string | null>(null);

  const hoy = hoyISO();
  const nominal: Rango = periodo === 'personalizado' ? personalizado : rangoPeriodo(periodo);
  const valido = nominal.desde !== '' && nominal.hasta !== '' && nominal.desde <= nominal.hasta;
  const desde = nominal.desde;
  // Sin ventas en el futuro: el tope es hoy (afecta la velocidad promedio y el eje de "Este mes" / "Este año")
  const hasta = nominal.hasta > hoy ? hoy : nominal.hasta;
  const futuro = valido && desde > hasta;
  const consultar = valido && !futuro;
  const gran = consultar ? granularidadPara(desde, hasta) : 'dia';

  useEffect(() => {
    window.posAPI.productos
      .catalogos()
      .then((c) => setDepartamentos(c.departamentos))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!consultar) return;
    let vigente = true;
    window.posAPI.analitica
      .productos({ desde, hasta, departamentoId })
      .then((r) => {
        if (!vigente) return;
        setDatos(r);
        setError(null);
        setHover(null);
        setFija(null);
      })
      .catch((e) => vigente && setError(mensajeError(e)));
    return () => {
      vigente = false;
    };
  }, [consultar, desde, hasta, departamentoId]);

  const productoId = elegido?.id ?? datos?.masVendidos[0]?.productoId ?? null;

  useEffect(() => {
    if (!consultar || productoId === null) {
      setEvolucion(null);
      return;
    }
    let vigente = true;
    window.posAPI.analitica
      .evolucion(productoId, desde, hasta, gran)
      .then((r) => vigente && setEvolucion(r))
      .catch((e) => vigente && setError(mensajeError(e)));
    return () => {
      vigente = false;
    };
  }, [consultar, productoId, desde, hasta, gran]);

  const totales = datos?.totales;
  const estrella = datos?.masVendidos[0];
  const rentable = datos?.masRentables[0];

  // Pastel: top 6 de la metrica elegida + "Otros" (lo que resta del total del periodo)
  const rebanadas = useMemo<Rebanada[]>(() => {
    if (!datos || datos.totales.productosVendidos === 0) return [];
    const base = metrica === 'unidades' ? datos.masVendidos : datos.masRentables.filter((f) => f.gananciaCentavos > 0);
    const top = base.slice(0, TOP_PASTEL);
    const valorDe = (f: FilaAnalitica) => (metrica === 'unidades' ? f.unidades : f.gananciaCentavos);
    const texto = (v: number) => (metrica === 'unidades' ? formatoCantidad(v) : formatoMoneda(v));
    const lista: Rebanada[] = top.map((f, i) => ({
      nombre: f.nombre,
      valor: valorDe(f),
      color: COLORES[i],
      valorTexto: texto(valorDe(f)),
      detalle: `${cantidad(f)} unid. · ${formatoMoneda(f.ingresosCentavos)} ingresos · ${formatoMoneda(f.gananciaCentavos)} ganancia`,
    }));
    const t = datos.totales;
    const resto = {
      unidades: t.unidades - top.reduce((s, f) => s + f.unidades, 0),
      ingresos: t.ingresosCentavos - top.reduce((s, f) => s + f.ingresosCentavos, 0),
      ganancia: t.gananciaCentavos - top.reduce((s, f) => s + f.gananciaCentavos, 0),
    };
    const valorResto = metrica === 'unidades' ? resto.unidades : resto.ganancia;
    if (valorResto > 0.0005) {
      lista.push({
        nombre: 'Otros',
        valor: valorResto,
        color: 'var(--serie-otros)',
        valorTexto: texto(valorResto),
        detalle: `${formatoCantidad(resto.unidades)} unid. · ${formatoMoneda(resto.ingresos)} ingresos · ${formatoMoneda(resto.ganancia)} ganancia`,
      });
    }
    return lista;
  }, [datos, metrica]);

  const activa = hover ?? fija;
  const activaValida = activa !== null && activa < rebanadas.length ? activa : null;

  // Evolucion: un punto por hora / dia / mes del intervalo, con ceros donde no hubo ventas
  const puntosLinea = useMemo<PuntoLinea[]>(() => {
    if (!evolucion || evolucion.granularidad !== gran || !consultar) return [];
    const porClave = new Map(evolucion.puntos.map((p) => [p.clave, p]));
    const claves = clavesIntervalo(desde, hasta, gran);
    const compacta = claves.length > 12;
    return claves.map((k) => {
      const e = etiquetaClave(k, gran, compacta);
      const p = porClave.get(k);
      return {
        eje: e.eje,
        titulo: gran === 'hora' ? `${formatoFecha(desde)} · ${e.titulo}` : e.titulo,
        unidades: p?.unidades ?? 0,
        gananciaCentavos: p?.gananciaCentavos ?? 0,
      };
    });
  }, [evolucion, gran, consultar, desde, hasta]);

  const unidadesProd = evolucion ? evolucion.puntos.reduce((s, p) => s + p.unidades, 0) : 0;
  const gananciaProd = evolucion ? evolucion.puntos.reduce((s, p) => s + p.gananciaCentavos, 0) : 0;
  const dias = consultar ? Math.max(diasEntre(desde, hasta), 1) : 1;
  const velocidad = unidadesProd / dias;

  const elegir = (p: ProductoBusqueda) => {
    setElegido({ id: p.productoId, nombre: p.nombreCompleto });
    setBuscando(false);
  };

  const filasRanking = ranking === 'mas' ? (datos?.masVendidos ?? []) : (datos?.rezago ?? []);

  return (
    <div className="pagina-scroll corte-vista">
      <div className="panel filtros-corte">
        <div className="filtros-fila">
          <div className="grupo-botones" role="group" aria-label="Intervalo">
            {PERIODOS.map((p) => (
              <button key={p.id} className={`btn btn-tecla${periodo === p.id ? ' activa' : ''}`} onClick={() => setPeriodo(p.id)}>
                {p.etiqueta}
              </button>
            ))}
          </div>
          {periodo === 'personalizado' && (
            <>
              <label className="campo campo-fecha">
                <span>Desde</span>
                <input type="date" value={personalizado.desde} max={personalizado.hasta || undefined} onChange={(e) => setPersonalizado({ ...personalizado, desde: e.target.value })} />
              </label>
              <label className="campo campo-fecha">
                <span>Hasta</span>
                <input type="date" value={personalizado.hasta} min={personalizado.desde || undefined} onChange={(e) => setPersonalizado({ ...personalizado, hasta: e.target.value })} />
              </label>
            </>
          )}
          <label className="campo campo-depto">
            <span>Departamento</span>
            <select value={departamentoId ?? ''} onChange={(e) => setDepartamentoId(e.target.value === '' ? null : Number(e.target.value))}>
              <option value="">Todos los departamentos</option>
              {departamentos.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.nombre}
                </option>
              ))}
            </select>
          </label>
        </div>
        {!valido && <div className="mensaje aviso">Elige un intervalo válido: “Desde” y “Hasta”, con “Desde” igual o anterior.</div>}
        {futuro && <div className="mensaje aviso">El intervalo es posterior a hoy: aún no hay ventas que analizar.</div>}
      </div>

      {error && <div className="mensaje error">{error}</div>}

      <div className="kpis">
        <Kpi etiqueta="Unidades vendidas" valor={formatoCantidad(totales?.unidades ?? 0)} detalle={`${totales?.productosVendidos ?? 0} productos distintos`} />
        <Kpi etiqueta="Ingresos por productos" valor={formatoMoneda(totales?.ingresosCentavos ?? 0)} />
        <Kpi etiqueta="Utilidad bruta (ganancia)" valor={formatoMoneda(totales?.gananciaCentavos ?? 0)} clase="verde-texto" />
        <Kpi etiqueta="Producto estrella" valor={estrella?.nombre ?? '—'} detalle={estrella ? `${cantidad(estrella)} unidades` : 'Sin ventas'} clase="kpi-texto" />
        <Kpi etiqueta="Producto más rentable" valor={rentable?.nombre ?? '—'} detalle={rentable ? `${formatoMoneda(rentable.gananciaCentavos)} de ganancia` : 'Sin ventas'} clase="kpi-texto" />
      </div>

      {/* Bloque A: distribucion de ventas */}
      <div className="panel bloque-analitica">
        <div className="bloque-cabecera">
          <h2>Distribución de ventas</h2>
          <div className="grupo-botones" role="tablist" aria-label="Métrica del pastel">
            <button role="tab" aria-selected={metrica === 'unidades'} className={`btn btn-tecla${metrica === 'unidades' ? ' activa' : ''}`} onClick={() => setMetrica('unidades')}>
              Unidades vendidas
            </button>
            <button role="tab" aria-selected={metrica === 'ganancia'} className={`btn btn-tecla${metrica === 'ganancia' ? ' activa' : ''}`} onClick={() => setMetrica('ganancia')}>
              Ganancia ($)
            </button>
          </div>
        </div>
        <div className="bloque-doble">
          <GraficaPastel
            rebanadas={rebanadas}
            descripcion={`Top ${TOP_PASTEL} productos por ${metrica === 'unidades' ? 'unidades vendidas' : 'ganancia'}`}
            activa={activaValida}
            onHover={setHover}
            onFijar={(i) => setFija((f) => (f === i ? null : i))}
            etiquetaTotal={metrica === 'unidades' ? formatoCantidad(totales?.unidades ?? 0) : formatoMoneda(totales?.gananciaCentavos ?? 0)}
            formatoPct={formatoPorcentaje}
          />
          <div className="ranking">
            <div className="grupo-botones" role="tablist" aria-label="Ranking">
              <button role="tab" aria-selected={ranking === 'mas'} className={`btn btn-tecla${ranking === 'mas' ? ' activa' : ''}`} onClick={() => setRanking('mas')}>
                Más vendidos
              </button>
              <button role="tab" aria-selected={ranking === 'menos'} className={`btn btn-tecla${ranking === 'menos' ? ' activa' : ''}`} onClick={() => setRanking('menos')}>
                Menos vendidos / Rezago
              </button>
            </div>
            <div className="ranking-tabla scroll">
              <table className="tabla">
                <thead>
                  {ranking === 'mas' ? (
                    <tr>
                      <th>#</th>
                      <th>Producto</th>
                      <th className="num">Unid.</th>
                      <th className="num">Ingresos</th>
                      <th className="num">Ganancia</th>
                    </tr>
                  ) : (
                    <tr>
                      <th>#</th>
                      <th>Producto</th>
                      <th className="num">Vendidas</th>
                      <th className="num">Existencia</th>
                      <th className="num">Ganancia</th>
                    </tr>
                  )}
                </thead>
                <tbody>
                  {datos && filasRanking.length === 0 && (
                    <tr>
                      <td colSpan={5} className="tenue">
                        {ranking === 'mas' ? 'Sin ventas en este periodo' : 'No hay productos activos'}
                      </td>
                    </tr>
                  )}
                  {filasRanking.map((f, i) => (
                    <tr key={f.productoId} className={ranking === 'menos' && f.unidades === 0 && (f.existencia ?? 0) > 0 ? 'estancado' : undefined}>
                      <td className="tenue">{i + 1}</td>
                      <td className="ranking-nombre" title={f.nombre}>
                        {f.nombre}
                      </td>
                      <td className="num">{cantidad(f)}</td>
                      {ranking === 'mas' ? <td className="num">{formatoMoneda(f.ingresosCentavos)}</td> : <td className={`num${(f.existencia ?? 0) < 0 ? ' error-texto' : ''}`}>{existenciaTexto(f.existencia, f.porPeso)}</td>}
                      <td className="num">{formatoMoneda(f.gananciaCentavos)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {ranking === 'menos' && <p className="tenue nota-lista">Productos activos con menor venta en el periodo; con 0 ventas, primero los de más existencia (inventario estancado).</p>}
          </div>
        </div>
      </div>

      {/* Bloque B: evolucion de un producto */}
      <div className="panel bloque-analitica">
        <div className="bloque-cabecera">
          <h2>Evolución del producto</h2>
          <button className="btn selector-producto" onClick={() => setBuscando(true)} title="Elegir otro producto">
            <Icono de={Search} />
            <span className="selector-producto-nombre">{evolucion?.nombre ?? elegido?.nombre ?? 'Elegir producto…'}</span>
          </button>
        </div>
        {productoId === null ? (
          <p className="tenue">{datos ? 'Sin ventas en el periodo: elige un producto para ver su evolución.' : 'Cargando…'}</p>
        ) : (
          <>
            <div className="mini-metricas">
              <Kpi etiqueta="Unidades vendidas" valor={formatoCantidad(unidadesProd, evolucion?.porPeso && unidadesProd % 1 !== 0)} />
              <Kpi etiqueta="Ganancia generada" valor={formatoMoneda(gananciaProd)} clase="verde-texto" />
              <Kpi etiqueta="Velocidad promedio" valor={`${formatoDecimal1(velocidad)} unid/día`} />
              <Kpi
                etiqueta="Cobertura estimada de stock"
                valor={evolucion ? textoCobertura(evolucion.existencia, velocidad) : '—'}
                detalle={evolucion ? detalleCobertura(evolucion) : undefined}
                clase="kpi-texto"
              />
            </div>
            {puntosLinea.length > 0 ? (
              <GraficaLinea puntos={puntosLinea} porPeso={evolucion?.porPeso ?? false} descripcion={`Unidades vendidas de ${evolucion?.nombre ?? 'producto'}`} />
            ) : (
              <p className="tenue">Cargando…</p>
            )}
          </>
        )}
      </div>

      {/* Bloque C: rentabilidad */}
      <div className="panel bloque-analitica">
        <div className="bloque-cabecera">
          <h2>Top rentabilidad</h2>
          <span className="tenue">Barra = ganancia en pesos · unidades vendidas · margen (ganancia ÷ ingresos)</span>
        </div>
        {datos && datos.masRentables.length === 0 ? <p className="tenue">Sin ventas en este periodo</p> : <BarrasRentabilidad filas={(datos?.masRentables ?? []).slice(0, TOP_RENTABLES)} />}
      </div>

      {buscando && <BuscadorModal titulo="Elegir producto" verbo="seleccionar" onElegir={elegir} onCerrar={() => setBuscando(false)} />}
    </div>
  );
}
