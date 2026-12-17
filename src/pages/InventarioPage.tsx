import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usarDatosSync } from '../utils/datosSync';
import { PackagePlus, Save, Tag } from 'lucide-react';
import BarraFiltrosProductos, { EstadoFiltros } from '../components/BarraFiltrosProductos';
import CampoNumero from '../components/CampoNumero';
import Icono from '../components/Icono';
import RapidPriceModal from '../components/RapidPriceModal';
import RapidStockEntryModal from '../components/RapidStockEntryModal';
import type { Catalogos, FiltrosFamilias, MovimientoKardex, ProductoDetalle, ProductoListado, Sesion } from '../types/pos';
import { centavosATexto, formatoCantidad, formatoFechaHora, formatoMoneda, pesosACentavos, textoACantidad } from '../utils/format';
import { FILTROS_INICIALES, hayFiltrosActivos, sinFiltros } from '../utils/filtrosProductos';
import { claseExistencia, existenciaPrevia } from '../utils/existencia';
import { calcularGanancia } from '../utils/ganancia';
import { mensajeError } from '../utils/ui';

interface Props {
  sesion: Sesion;
}

const TIPOS_KARDEX: Record<string, string> = {
  inventario_inicial: 'Inventario inicial',
  entrada_compra: 'Entrada de compra',
  venta: 'Venta',
  cancelacion_venta: 'Cancelación',
  devolucion: 'Devolución',
  ajuste_manual: 'Ajuste manual',
  merma: 'Merma',
};

type ModalRapido = 'precios' | 'entrada';

/** F4 Inventario: entradas de compra, ajustes de existencia y kardex por producto. */
export default function InventarioPage({ sesion }: Props) {
  const puedeAjustar = sesion.permisos.includes('inventario.ajustar');
  const puedeEditar = sesion.permisos.includes('productos.editar');
  const [filtros, setFiltros] = useState<FiltrosFamilias>(FILTROS_INICIALES);
  const [catalogos, setCatalogos] = useState<Catalogos | null>(null);
  const [lista, setLista] = useState<ProductoListado[]>([]);
  const [conteo, setConteo] = useState({ coinciden: 0, total: 0 });
  const [sel, setSel] = useState(0);
  /** Texto al que corresponde `lista` (Enter no debe elegir un resultado de una busqueda anterior) */
  const [consultado, setConsultado] = useState('');
  const [modal, setModal] = useState<ModalRapido | null>(null);
  const [detalle, setDetalle] = useState<ProductoDetalle | null>(null);
  const [kardex, setKardex] = useState<MovimientoKardex[]>([]);
  const [cantidad, setCantidad] = useState('');
  const [costo, setCosto] = useState('');
  const [notaEntrada, setNotaEntrada] = useState('');
  const [existencia, setExistencia] = useState('');
  const [notaAjuste, setNotaAjuste] = useState('');
  /** Tarjeta "Actualizar precios": se sincroniza con el producto abierto */
  const [precioCosto, setPrecioCosto] = useState('');
  const [precioVenta, setPrecioVenta] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const buscador = useRef<HTMLInputElement>(null);
  const campoCantidad = useRef<HTMLInputElement>(null);
  const consulta = useRef(0);
  const filtrosActuales = useRef(filtros);
  filtrosActuales.current = filtros;
  const texto = filtros.texto;
  /** Producto abierto en la ficha: tras recargar la lista el resaltado lo sigue aunque cambie de posicion */
  const detalleId = useRef<number | null>(null);

  useEffect(() => {
    window.posAPI.productos.catalogos().then(setCatalogos).catch((e) => setError(mensajeError(e)));
  }, []);

  useEffect(() => {
    const id = ++consulta.current;
    const t = window.setTimeout(() => {
      window.posAPI.productos
        .listar(filtros)
        .then((r) => {
          if (id !== consulta.current) return;
          setLista(r.productos);
          setConteo({ coinciden: r.coinciden, total: r.total });
          setConsultado(filtros.texto);
          setSel(0);
        })
        .catch((e) => setError(mensajeError(e)));
    }, 150);
    return () => window.clearTimeout(t);
  }, [filtros]);

  /** Recarga la lista conservando la seleccion (tras una entrada, un ajuste o un modal de captura rapida) */
  const refrescarLista = useCallback(async () => {
    try {
      const r = await window.posAPI.productos.listar(filtrosActuales.current);
      setLista(r.productos);
      setConteo({ coinciden: r.coinciden, total: r.total });
      setSel((actual) => {
        const i = r.productos.findIndex((p) => p.id === detalleId.current);
        return i >= 0 ? i : Math.min(actual, Math.max(r.productos.length - 1, 0));
      });
    } catch (e) {
      setError(mensajeError(e));
    }
  }, []);

  // Cambios bajados de otras cajas (existencias, precios, catalogo): se recarga la lista sin perder la seleccion
  usarDatosSync(['catalogo', 'existencias'], () => {
    void refrescarLista();
    window.posAPI.productos.catalogos().then(setCatalogos).catch(() => undefined);
  });

  const fijarFiltro = <K extends keyof FiltrosFamilias>(campo: K, valor: FiltrosFamilias[K]) =>
    setFiltros((f) => ({ ...f, [campo]: valor }));
  const hayFiltros = hayFiltrosActivos(filtros);

  const abrir = useCallback(async (id: number) => {
    try {
      const [d, k] = await Promise.all([window.posAPI.productos.obtener(id), window.posAPI.productos.kardex(id)]);
      setDetalle(d);
      detalleId.current = d.id;
      setKardex(k);
      // El conteo fisico nunca es negativo: con saldo en deficit se propone 0 (igual que en F3)
      setExistencia(String(Math.max(d.inventarioActual, 0)));
      setCosto(d.precioCostoCentavos > 0 ? centavosATexto(d.precioCostoCentavos) : '');
      setPrecioCosto(d.precioCostoCentavos > 0 ? centavosATexto(d.precioCostoCentavos) : '');
      setPrecioVenta(centavosATexto(d.precioVentaCentavos));
      setCantidad('');
      setNotaEntrada('');
      setNotaAjuste('');
      setError(null);
    } catch (e) {
      setError(mensajeError(e));
    }
  }, []);

  const ejecutar = async (fn: () => Promise<ProductoDetalle>, mensaje: string | ((d: ProductoDetalle) => string)) => {
    setError(null);
    setInfo(null);
    try {
      const d = await fn();
      setInfo(typeof mensaje === 'string' ? mensaje : mensaje(d));
      await abrir(d.id);
      void refrescarLista();
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  const cerrarModal = (huboCambios: boolean) => {
    setModal(null);
    if (huboCambios) {
      setError(null);
      setInfo(null);
      void refrescarLista();
      if (detalle) void abrir(detalle.id);
    }
    window.setTimeout(() => buscador.current?.focus(), 0);
  };

  const registrarEntrada = () => {
    if (!detalle) return;
    const n = textoACantidad(cantidad);
    if (n === null || n <= 0) return setError('Captura la cantidad que entra');
    const nuevoCosto = costo.trim() === '' ? null : pesosACentavos(costo);
    if (costo.trim() !== '' && nuevoCosto === null) return setError('Costo inválido');
    void ejecutar(
      () => window.posAPI.productos.entradaCompra(detalle.id, n, nuevoCosto, notaEntrada),
      (d) => {
        const granel = d.tipoVenta === 'granel';
        const antes = formatoCantidad(existenciaPrevia(d.inventarioActual, n), granel);
        return `Entrada registrada: +${formatoCantidad(n, granel)} ${d.nombreCompleto} · Existencia: ${antes} → ${formatoCantidad(d.inventarioActual, granel)}`;
      },
    );
  };

  const costoNuevo = precioCosto.trim() === '' ? 0 : pesosACentavos(precioCosto);
  const ventaNueva = precioVenta.trim() === '' ? null : pesosACentavos(precioVenta);
  const ganancia = useMemo(
    () => (costoNuevo === null ? null : calcularGanancia(costoNuevo, ventaNueva)),
    [costoNuevo, ventaNueva],
  );

  const actualizarPrecios = () => {
    if (!detalle) return;
    if (costoNuevo === null) return setError('Costo inválido');
    if (ventaNueva === null || ventaNueva <= 0) return setError('Captura el precio de venta');
    if (costoNuevo === detalle.precioCostoCentavos && ventaNueva === detalle.precioVentaCentavos) {
      setError(null);
      return setInfo('Sin cambios en los precios');
    }
    void ejecutar(
      () => window.posAPI.productos.cambiarPrecios(detalle.id, costoNuevo, ventaNueva),
      `Precios actualizados: ${detalle.nombreCompleto} (${formatoMoneda(ventaNueva)})`,
    );
  };

  const ajustar = () => {
    if (!detalle) return;
    const n = textoACantidad(existencia);
    if (n === null) return setError('Existencia inválida');
    void ejecutar(() => window.posAPI.productos.ajustarInventario(detalle.id, n, notaAjuste), 'Inventario ajustado');
  };

  return (
    <div className="dos-columnas">
      <section className="columna">
        {(puedeEditar || puedeAjustar) && (
          <div className="fila acciones-rapidas">
            {puedeEditar && (
              <button className="btn btn-grande" onClick={() => setModal('precios')}>
                <Icono de={Tag} tono="acento" />
                Cambiar precios
              </button>
            )}
            {puedeAjustar && (
              <button className="btn btn-grande" onClick={() => setModal('entrada')}>
                <Icono de={PackagePlus} tono="acento" />
                Entrada rápida
              </button>
            )}
          </div>
        )}
        <input
          ref={buscador}
          autoFocus
          placeholder="Buscar producto por marca, nombre, presentación o código…"
          value={filtros.texto}
          onChange={(e) => fijarFiltro('texto', e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setSel((s) => Math.min(s + 1, lista.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSel((s) => Math.max(s - 1, 0));
            } else if (e.key === 'Enter' && lista[sel] && consultado === texto) {
              e.preventDefault();
              void abrir(lista[sel].id).then(() => campoCantidad.current?.focus());
            }
          }}
        />
        <BarraFiltrosProductos filtros={filtros} catalogos={catalogos} onFijar={fijarFiltro} />
        {hayFiltros && (
          <EstadoFiltros
            mostrados={lista.length}
            coinciden={conteo.coinciden}
            total={conteo.total}
            onLimpiar={() => setFiltros(sinFiltros)}
          />
        )}
        <div className="panel scroll" style={{ flex: 1, padding: 0 }}>
          <table className="tabla">
            <thead>
              <tr>
                <th>Producto</th>
                <th className="num">Precio</th>
                <th className="num">Existencia</th>
                <th className="num">Mínimo</th>
              </tr>
            </thead>
            <tbody>
              {lista.length === 0 && (
                <tr className="fila-vacia">
                  <td colSpan={4} className="vacio">
                    {hayFiltros ? 'Sin coincidencias' : 'Todavía no hay productos'}
                  </td>
                </tr>
              )}
              {lista.map((p, i) => (
                <tr
                  key={p.id}
                  className={i === sel ? 'sel' : undefined}
                  onMouseDown={() => {
                    setSel(i);
                    setInfo(null);
                    void abrir(p.id);
                  }}
                >
                  <td className={p.activo ? undefined : 'tenue'}>
                    {p.nombreCompleto}
                    {!p.activo && <span className="insignia">inactivo</span>}
                    <div className="sub">{p.codigoPrincipal ?? 'sin código'}</div>
                  </td>
                  <td className="num">
                    {formatoMoneda(p.precioVentaCentavos)}
                    {p.tipoVenta === 'granel' ? `/${p.unidadClave}` : ''}
                  </td>
                  {p.controlaInventario ? (
                    <td className={`num${claseExistencia(p.inventarioActual, p.inventarioMinimo)}`}>
                      {formatoCantidad(p.inventarioActual, p.tipoVenta === 'granel')}
                    </td>
                  ) : (
                    <td className="num tenue">—</td>
                  )}
                  <td className="num tenue">{formatoCantidad(p.inventarioMinimo)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="columna scroll">
        {!detalle ? (
          <div className="panel vacio">Elige un producto para registrar entradas, ajustar su existencia o ver su kardex.</div>
        ) : (
          <>
            <div className="panel seccion">
              <h2>{detalle.nombreCompleto}</h2>
              <div className="cobro-resumen tres">
                <div className="caja-dato">
                  <div className="etiqueta">Existencia</div>
                  <div className={`valor${detalle.inventarioActual < 0 ? ' error-texto' : ''}`}>
                    {formatoCantidad(detalle.inventarioActual, detalle.tipoVenta === 'granel')}
                  </div>
                </div>
                <div className="caja-dato">
                  <div className="etiqueta">Costo actual</div>
                  <div className="valor">{formatoMoneda(detalle.precioCostoCentavos)}</div>
                </div>
                <div className="caja-dato">
                  <div className="etiqueta">Precio de venta</div>
                  <div className="valor">{formatoMoneda(detalle.precioVentaCentavos)}</div>
                </div>
              </div>
            </div>

            {puedeEditar && (
              <div className="panel seccion">
                <h3>Actualizar precios</h3>
                <div className="fila precios-linea">
                  <label className="campo">
                    <span>Costo</span>
                    <div className="campo-precio">
                      <span className="prefijo">$</span>
                      <CampoNumero
                        placeholder="0.00"
                        valor={precioCosto}
                        onValor={setPrecioCosto}
                        onFocus={(e) => e.currentTarget.select()}
                        onKeyDown={(e) => e.key === 'Enter' && actualizarPrecios()}
                      />
                    </div>
                  </label>
                  <label className="campo">
                    <span className="etiqueta-venta">
                      Precio de venta{detalle.tipoVenta === 'granel' ? ` por ${catalogos?.unidades.find((u) => u.id === detalle.unidadMedidaId)?.clave ?? 'unidad'}` : ''}
                    </span>
                    <div className="campo-precio">
                      <span className="prefijo">$</span>
                      <CampoNumero
                        className="venta"
                        placeholder="0.00"
                        valor={precioVenta}
                        onValor={setPrecioVenta}
                        onFocus={(e) => e.currentTarget.select()}
                        onKeyDown={(e) => e.key === 'Enter' && actualizarPrecios()}
                      />
                    </div>
                  </label>
                </div>
                <div className="fila">
                  <div className={`ganancia compacta${!ganancia ? ' neutra' : ganancia.perdida ? ' perdida' : ''}`} aria-live="polite">
                    {!ganancia ? (
                      'Captura el precio de venta'
                    ) : (
                      <>
                        {ganancia.texto}
                        <span className="ganancia-pct">
                          {ganancia.perdida
                            ? '· vende al costo o por debajo'
                            : ganancia.porcentaje
                              ? `· ${ganancia.porcentaje}`
                              : '· sin costo capturado'}
                        </span>
                      </>
                    )}
                  </div>
                  <button className="btn btn-ok fijo" onClick={actualizarPrecios}>
                    <Icono de={Save} />
                    Actualizar precios
                  </button>
                </div>
              </div>
            )}

            {puedeAjustar && detalle.controlaInventario ? (
              <>
                <div className="panel seccion">
                  <h3>Entrada de compra</h3>
                  <div className="fila envuelve">
                    <CampoNumero ref={campoCantidad} placeholder="Cantidad que entra" valor={cantidad} onValor={setCantidad} onKeyDown={(e) => e.key === 'Enter' && registrarEntrada()} />
                    <CampoNumero placeholder="Nuevo costo (opcional)" valor={costo} onValor={setCosto} onKeyDown={(e) => e.key === 'Enter' && registrarEntrada()} />
                  </div>
                  <div className="fila envuelve">
                    <input placeholder="Nota (proveedor, factura…)" maxLength={200} value={notaEntrada} onChange={(e) => setNotaEntrada(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && registrarEntrada()} />
                    <button className="btn btn-ok fijo" onClick={registrarEntrada}>
                      Registrar entrada
                    </button>
                  </div>
                </div>
                <div className="panel seccion">
                  <h3>Ajuste de existencia</h3>
                  <div className="fila envuelve">
                    <CampoNumero placeholder="Existencia real" valor={existencia} onValor={setExistencia} onFocus={(e) => e.currentTarget.select()} onKeyDown={(e) => e.key === 'Enter' && ajustar()} />
                    <input placeholder="Motivo (conteo físico, merma…)" maxLength={200} value={notaAjuste} onChange={(e) => setNotaAjuste(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && ajustar()} />
                    <button className="btn fijo" onClick={ajustar}>
                      Ajustar
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <div className="mensaje aviso">
                {detalle.controlaInventario ? 'No tienes permiso para registrar entradas ni ajustes.' : 'Este producto no controla inventario.'}
              </div>
            )}
            {error && <div className="mensaje error">{error}</div>}
            {info && <div className="mensaje info">{info}</div>}

            <div className="panel tabla-ancha" style={{ padding: 0 }}>
              <table className="tabla">
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Movimiento</th>
                    <th className="num">Cantidad</th>
                    <th className="num">Existencia</th>
                    <th>Nota</th>
                  </tr>
                </thead>
                <tbody>
                  {kardex.slice(0, 40).map((k) => (
                    <tr key={k.id}>
                      <td>{formatoFechaHora(k.creadoEn)}</td>
                      <td>{TIPOS_KARDEX[k.tipoMovimiento] ?? k.tipoMovimiento}</td>
                      <td className={`num ${k.cantidad > 0 ? 'ok-texto' : 'error-texto'}`}>
                    {k.cantidad > 0 ? '+' : ''}
                        {formatoCantidad(k.cantidad)}
                      </td>
                      <td className={`num${k.stockResultante < 0 ? ' error-texto' : ''}`}>{formatoCantidad(k.stockResultante)}</td>
                      <td className="tenue">{k.nota ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {!detalle && error && <div className="mensaje error">{error}</div>}
      </section>
      {modal === 'precios' && <RapidPriceModal onCerrar={cerrarModal} />}
      {modal === 'entrada' && <RapidStockEntryModal onCerrar={cerrarModal} />}
    </div>
  );
}
