import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usarDatosSync } from '../utils/datosSync';
import { PackagePlus, Save, Tag, Undo2 } from 'lucide-react';
import BarraFiltrosProductos, { BotonFiltros, EstadoFiltros, usarPanelFiltros } from '../components/BarraFiltrosProductos';
import CampoNumero from '../components/CampoNumero';
import Icono from '../components/Icono';
import RapidPriceModal from '../components/RapidPriceModal';
import RapidStockEntryModal from '../components/RapidStockEntryModal';
import { usarConfirmacion } from '../components/ConfirmModal';
import type { Catalogos, FiltrosFamilias, MovimientoKardex, ProductoDetalle, ProductoListado, Sesion } from '../types/pos';
import { centavosATexto, formatoCantidad, formatoFechaHora, formatoMoneda, pesosACentavos, textoACantidad } from '../utils/format';
import { FILTROS_BAJO_STOCK, FILTROS_INICIALES, contarFiltros, hayFiltrosActivos, sinFiltros } from '../utils/filtrosProductos';
import { esPorPeso } from '../utils/cantidades';
import { claseExistencia, existenciaPrevia } from '../utils/existencia';
import { calcularGanancia } from '../utils/ganancia';
import { usarAtajos } from '../utils/atajos';
import { claveFila, type FilaNav } from '../utils/navegacionLista';
import { enfocarBuscador } from '../utils/buscadorPantalla';
import { usarFlechasLista } from '../utils/usarFlechasLista';
import { PREGUNTA_DESCARTAR, accionEscape, enDesplegable } from '../utils/edicionProducto';
import { avisar, avisarFalla, limpiarToasts } from '../utils/toasts';
import { mensajeError } from '../utils/ui';

interface Props {
  sesion: Sesion;
  /** > 0: se llego desde el indicador «Bajo stock» de la barra (se aplica una vez y se avisa) */
  pedidoBajoStock?: number;
  onPedidoAtendido?: () => void;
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

/** Error de una de las tres capturas: se queda en su panel hasta corregir el campo o reintentar */
interface ErrorPanel {
  panel: 'precios' | 'entrada' | 'ajuste';
  campo?: 'precioCosto' | 'precioVenta' | 'cantidad' | 'costo' | 'existencia';
  mensaje: string;
}

/** Lo que muestran las capturas al abrir un producto; distinto de esto = pendiente sin aplicar */
function capturaInicial(d: ProductoDetalle) {
  const costo = d.precioCostoCentavos > 0 ? centavosATexto(d.precioCostoCentavos) : '';
  // El conteo fisico nunca es negativo: con saldo en deficit se propone 0 (igual que en F3)
  return { existencia: String(Math.max(d.inventarioActual, 0)), costo, precioCosto: costo, precioVenta: centavosATexto(d.precioVentaCentavos) };
}

/** F4 Inventario: entradas de compra, ajustes de existencia y kardex por producto. */
export default function InventarioPage({ sesion, pedidoBajoStock = 0, onPedidoAtendido }: Props) {
  const puedeAjustar = sesion.permisos.includes('inventario.ajustar');
  const puedeEditar = sesion.permisos.includes('productos.editar');
  const [filtros, setFiltros] = useState<FiltrosFamilias>(() => (pedidoBajoStock > 0 ? FILTROS_BAJO_STOCK : FILTROS_INICIALES));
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
  const [errorPanel, setErrorPanel] = useState<ErrorPanel | null>(null);
  const refFicha = useRef<HTMLElement>(null);
  const { confirmar, dialogo } = usarConfirmacion();
  const buscador = useRef<HTMLInputElement>(null);
  const panelFiltros = usarPanelFiltros(buscador);
  const campoCantidad = useRef<HTMLInputElement>(null);
  const consulta = useRef(0);
  /** Ultima apertura pedida: una respuesta vieja (↓ repetida) no pisa a la mas reciente */
  const aperturas = useRef(0);
  const filtrosActuales = useRef(filtros);
  filtrosActuales.current = filtros;
  const texto = filtros.texto;
  /** Producto abierto en la ficha: tras recargar la lista el resaltado lo sigue aunque cambie de posicion */
  const detalleId = useRef<number | null>(null);

  useEffect(() => {
    window.posAPI.productos.catalogos().then(setCatalogos).catch((e) => avisarFalla('cargar marcas y departamentos', e));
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
          const buscado = filtros.texto.trim();
          if (buscado !== '' && r.productos.length === 0) avisar('info', `No se encontró ningún producto con «${buscado}»`, 'sin-resultados');
          else limpiarToasts('sin-resultados');
        })
        .catch((e) => avisarFalla('cargar la lista de productos', e));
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
      avisarFalla('cargar la lista de productos', e);
    }
  }, []);

  // Cambios bajados de otras cajas (existencias, precios, catalogo): se recarga la lista sin perder la seleccion
  usarDatosSync(['catalogo', 'existencias'], () => {
    void refrescarLista();
    window.posAPI.productos.catalogos().then(setCatalogos).catch(() => undefined);
  });

  // Clic en «Bajo stock» (al llegar o estando ya aqui): solo esos, la existencia mas baja primero
  useEffect(() => {
    if (pedidoBajoStock <= 0) return;
    setFiltros(FILTROS_BAJO_STOCK);
    onPedidoAtendido?.();
    buscador.current?.focus();
  }, [pedidoBajoStock, onPedidoAtendido]);

  const fijarFiltro = <K extends keyof FiltrosFamilias>(campo: K, valor: FiltrosFamilias[K]) =>
    setFiltros((f) => ({ ...f, [campo]: valor }));
  const hayFiltros = hayFiltrosActivos(filtros);
  // El boton que se pulso desaparece: el foco vuelve al buscador para que el lector siga teniendo donde escribir
  const reponerFiltros = (nuevos: (f: FiltrosFamilias) => FiltrosFamilias) => {
    setFiltros(nuevos);
    buscador.current?.focus();
  };

  const reponerCapturas = useCallback((d: ProductoDetalle) => {
    const inicial = capturaInicial(d);
    setExistencia(inicial.existencia);
    setCosto(inicial.costo);
    setPrecioCosto(inicial.precioCosto);
    setPrecioVenta(inicial.precioVenta);
    setCantidad('');
    setNotaEntrada('');
    setNotaAjuste('');
    setErrorPanel(null);
  }, []);

  const abrir = useCallback(async (id: number) => {
    const turno = ++aperturas.current;
    try {
      const [d, k] = await Promise.all([window.posAPI.productos.obtener(id), window.posAPI.productos.kardex(id)]);
      if (turno !== aperturas.current) return;
      setDetalle(d);
      detalleId.current = d.id;
      setKardex(k);
      reponerCapturas(d);
    } catch (e) {
      avisarFalla('abrir el producto', e);
    }
  }, []);

  const ejecutar = async (
    panel: ErrorPanel['panel'],
    fn: () => Promise<ProductoDetalle>,
    mensaje: string | ((d: ProductoDetalle) => string),
  ) => {
    setErrorPanel(null);
    try {
      const d = await fn();
      avisar('exito', typeof mensaje === 'string' ? mensaje : mensaje(d));
      await abrir(d.id);
      void refrescarLista();
    } catch (e) {
      setErrorPanel({ panel, mensaje: mensajeError(e) });
    }
  };

  /** Marca el campo, lo enfoca y lo deja seleccionado */
  const fallar = (panel: ErrorPanel['panel'], campo: NonNullable<ErrorPanel['campo']>, mensaje: string) => {
    setErrorPanel({ panel, campo, mensaje });
    const el = refFicha.current?.querySelector<HTMLInputElement>(`[data-campo="${campo}"]`);
    el?.scrollIntoView({ block: 'center' });
    el?.focus({ preventScroll: true });
    el?.select();
  };
  const editar = (campo: ErrorPanel['campo'], fijar: (v: string) => void) => (v: string) => {
    fijar(v);
    setErrorPanel((e) => (e && e.campo === campo ? null : e));
  };
  const claseError = (campo: ErrorPanel['campo']) => (errorPanel?.campo === campo ? 'con-error' : undefined);
  const franja = (panel: ErrorPanel['panel']) =>
    errorPanel?.panel === panel && (
      <div className="mensaje error" role="alert">
        {errorPanel.mensaje}
      </div>
    );

  const inicial = detalle && capturaInicial(detalle);
  const pendiente =
    inicial !== null &&
    (cantidad !== '' ||
      notaEntrada !== '' ||
      notaAjuste !== '' ||
      existencia !== inicial.existencia ||
      costo !== inicial.costo ||
      precioCosto !== inicial.precioCosto ||
      precioVenta !== inicial.precioVenta);

  const cerrarProducto = () => {
    aperturas.current++; // lo que venga en camino ya no se muestra
    setDetalle(null);
    detalleId.current = null;
    setKardex([]);
    setErrorPanel(null);
    buscador.current?.focus();
  };

  const alEscape = (evento: KeyboardEvent | null): false | void => {
    const foco = document.activeElement;
    const accion = accionEscape({
      enDesplegable: enDesplegable(foco),
      panelFiltros: panelFiltros.abierto,
      busqueda: filtros.texto,
      hayProducto: detalle !== null,
      sucio: pendiente,
    });
    if (accion === 'nada') return false;
    if (evento?.repeat) return;
    if (accion === 'soltar-foco') (foco as HTMLElement).blur();
    else if (accion === 'cerrar-filtros') panelFiltros.cerrar();
    else if (accion === 'limpiar-busqueda') fijarFiltro('texto', '');
    else if (accion === 'cerrar') cerrarProducto();
    else {
      const anterior = foco instanceof HTMLElement ? foco : null;
      void confirmar({ ...PREGUNTA_DESCARTAR, foco: (ok) => (ok ? buscador.current : anterior) }).then((ok) => ok && cerrarProducto());
    }
  };

  // ↑/↓ en la lista, igual que en F3 (aqui cada variante es su propia fila, no hay grupos que plegar)
  const filasNav = useMemo<FilaNav[]>(() => lista.map((p) => ({ tipo: 'variante', id: p.id })), [lista]);
  const alFlecha = usarFlechasLista({
    filas: filasNav,
    tabla: '.tabla-inventario',
    buscador,
    panelFiltros: panelFiltros.abierto,
    abiertoId: detalle?.id ?? null,
    sucio: pendiente,
    confirmar,
    abrir: (id) => void abrir(id),
  });
  // Los modales de captura rapida y los dialogos estan un nivel arriba; al salir de F4 la pagina se desmonta
  const irAlBuscador = () => void enfocarBuscador(buscador.current);
  usarAtajos({ Escape: alEscape, ArrowDown: alFlecha(1), ArrowUp: alFlecha(-1), 'Ctrl+E': irAlBuscador }, { nivel: 1 });

  const cerrarModal = (huboCambios: boolean) => {
    setModal(null);
    if (huboCambios) {
      void refrescarLista();
      if (detalle) void abrir(detalle.id);
    }
    window.setTimeout(() => buscador.current?.focus(), 0);
  };

  const registrarEntrada = () => {
    if (!detalle) return;
    const n = textoACantidad(cantidad);
    if (n === null || n <= 0) return fallar('entrada', 'cantidad', 'Captura la cantidad que entra');
    const nuevoCosto = costo.trim() === '' ? null : pesosACentavos(costo);
    if (costo.trim() !== '' && nuevoCosto === null) return fallar('entrada', 'costo', 'Costo inválido');
    void ejecutar(
      'entrada',
      () => window.posAPI.productos.entradaCompra(detalle.id, n, nuevoCosto, notaEntrada),
      (d) => {
        const porPeso = esPorPeso(d.tipoVenta, catalogos?.unidades.find((u) => u.id === d.unidadMedidaId)?.clave ?? '');
        const antes = formatoCantidad(existenciaPrevia(d.inventarioActual, n), porPeso);
        return `Entrada registrada: +${formatoCantidad(n, porPeso)} ${d.nombreCompleto} · Existencia: ${antes} → ${formatoCantidad(d.inventarioActual, porPeso)}`;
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
    if (costoNuevo === null) return fallar('precios', 'precioCosto', 'Costo inválido');
    if (ventaNueva === null || ventaNueva <= 0) return fallar('precios', 'precioVenta', 'Captura el precio de venta');
    if (costoNuevo === detalle.precioCostoCentavos && ventaNueva === detalle.precioVentaCentavos) {
      setErrorPanel(null);
      return avisar('info', 'Sin cambios en los precios');
    }
    void ejecutar(
      'precios',
      () => window.posAPI.productos.cambiarPrecios(detalle.id, costoNuevo, ventaNueva),
      `Precios actualizados: ${detalle.nombreCompleto} (${formatoMoneda(ventaNueva)})`,
    );
  };

  const ajustar = () => {
    if (!detalle) return;
    const n = textoACantidad(existencia);
    if (n === null) return fallar('ajuste', 'existencia', 'Existencia inválida');
    void ejecutar('ajuste', () => window.posAPI.productos.ajustarInventario(detalle.id, n, notaAjuste), 'Inventario ajustado');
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
        <div className="fila">
          <input
            ref={buscador}
            autoFocus
            placeholder="Buscar por marca, nombre o código…"
            title="Buscar por marca, nombre, presentación o código"
            value={filtros.texto}
            onChange={(e) => fijarFiltro('texto', e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && lista[sel] && consultado === texto) {
                e.preventDefault();
                void abrir(lista[sel].id).then(() => campoCantidad.current?.focus());
              } else if (e.key === 'Enter') {
                // Sin resultado que abrir: lo siguiente que se escanee reemplaza el texto
                e.currentTarget.select();
              }
            }}
          />
          <BotonFiltros filtros={filtros} abierto={panelFiltros.abierto} onAlternar={panelFiltros.alternar} />
        </div>
        {panelFiltros.abierto && (
          <BarraFiltrosProductos
            filtros={filtros}
            catalogos={catalogos}
            onFijar={fijarFiltro}
            onLimpiar={() => reponerFiltros(sinFiltros)}
            refPanel={panelFiltros.refPanel}
            conBajoStock
          />
        )}
        {filtros.bajoStock && (
          <div className="franja-bajo-stock" role="status">
            <span title="Controla inventario, tiene mínimo capturado y su existencia está en el mínimo o por debajo">
              Solo bajo stock, la existencia más baja primero.
            </span>
            <button type="button" className="btn" onClick={() => reponerFiltros(() => FILTROS_INICIALES)}>
              Ver todo el inventario
            </button>
          </div>
        )}
        {hayFiltros && (
          <EstadoFiltros
            conBoton={!panelFiltros.abierto || contarFiltros(filtros) === 0}
            mostrados={lista.length}
            coinciden={conteo.coinciden}
            total={conteo.total}
            onLimpiar={() => reponerFiltros(sinFiltros)}
          />
        )}
        <div className="panel scroll lista-nav" style={{ flex: 1, padding: 0 }}>
          <table className="tabla tabla-inventario">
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
                  data-nav={claveFila({ tipo: 'variante', id: p.id })}
                  tabIndex={-1}
                  aria-selected={i === sel}
                  onFocus={() => setSel(i)}
                  onMouseDown={() => {
                    setSel(i);
                    void abrir(p.id);
                  }}
                  onKeyDown={(e) => {
                    // Enter en la fila: a capturar la entrada, sin recargar (ni borrar) lo que ya hay en la ficha
                    if (e.key !== 'Enter' || e.repeat) return;
                    e.preventDefault();
                    if (detalle?.id === p.id) campoCantidad.current?.focus();
                    else void abrir(p.id).then(() => campoCantidad.current?.focus());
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
                      {formatoCantidad(p.inventarioActual, esPorPeso(p.tipoVenta, p.unidadClave))}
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

      <section className="columna scroll" ref={refFicha}>
        {!detalle ? (
          <div className="panel vacio">Elige un producto para registrar entradas, ajustar su existencia o ver su kardex.</div>
        ) : (
          <>
            <div className="panel seccion">
              <div className="fila cabecera-ficha">
                <h2>{detalle.nombreCompleto}</h2>
                <button type="button" className="btn fijo" disabled={!pendiente} onClick={() => reponerCapturas(detalle)}>
                  <Icono de={Undo2} />
                  Cancelar cambios
                </button>
              </div>
              <div className="cobro-resumen tres">
                <div className="caja-dato">
                  <div className="etiqueta">Existencia</div>
                  <div className={`valor${detalle.inventarioActual < 0 ? ' error-texto' : ''}`}>
                    {formatoCantidad(
                      detalle.inventarioActual,
                      esPorPeso(detalle.tipoVenta, catalogos?.unidades.find((u) => u.id === detalle.unidadMedidaId)?.clave ?? ''),
                    )}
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
                        data-campo="precioCosto"
                        className={claseError('precioCosto')}
                        placeholder="0.00"
                        valor={precioCosto}
                        onValor={editar('precioCosto', setPrecioCosto)}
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
                        data-campo="precioVenta"
                        className={`venta${errorPanel?.campo === 'precioVenta' ? ' con-error' : ''}`}
                        placeholder="0.00"
                        valor={precioVenta}
                        onValor={editar('precioVenta', setPrecioVenta)}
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
                {franja('precios')}
              </div>
            )}

            {puedeAjustar && detalle.controlaInventario ? (
              <>
                <div className="panel seccion">
                  <h3>Entrada de compra</h3>
                  <div className="fila envuelve">
                    <CampoNumero ref={campoCantidad} data-campo="cantidad" className={claseError('cantidad')} placeholder="Cantidad que entra" valor={cantidad} onValor={editar('cantidad', setCantidad)} onKeyDown={(e) => e.key === 'Enter' && registrarEntrada()} />
                    <CampoNumero data-campo="costo" className={claseError('costo')} placeholder="Nuevo costo (opcional)" valor={costo} onValor={editar('costo', setCosto)} onKeyDown={(e) => e.key === 'Enter' && registrarEntrada()} />
                  </div>
                  <div className="fila envuelve">
                    <input placeholder="Nota (proveedor, factura…)" maxLength={200} value={notaEntrada} onChange={(e) => setNotaEntrada(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && registrarEntrada()} />
                    <button className="btn btn-ok fijo" onClick={registrarEntrada}>
                      Registrar entrada
                    </button>
                  </div>
                  {franja('entrada')}
                </div>
                <div className="panel seccion">
                  <h3>Ajuste de existencia</h3>
                  <div className="fila envuelve">
                    <CampoNumero data-campo="existencia" className={claseError('existencia')} placeholder="Existencia real" valor={existencia} onValor={editar('existencia', setExistencia)} onFocus={(e) => e.currentTarget.select()} onKeyDown={(e) => e.key === 'Enter' && ajustar()} />
                    <input placeholder="Motivo (conteo físico, merma…)" maxLength={200} value={notaAjuste} onChange={(e) => setNotaAjuste(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && ajustar()} />
                    <button className="btn fijo" onClick={ajustar}>
                      Ajustar
                    </button>
                  </div>
                  {franja('ajuste')}
                </div>
              </>
            ) : (
              <div className="mensaje aviso">
                {detalle.controlaInventario ? 'No tienes permiso para registrar entradas ni ajustes.' : 'Este producto no controla inventario.'}
              </div>
            )}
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
      </section>
      {modal === 'precios' && <RapidPriceModal onCerrar={cerrarModal} />}
      {modal === 'entrada' && <RapidStockEntryModal onCerrar={cerrarModal} />}
      {dialogo}
    </div>
  );
}
