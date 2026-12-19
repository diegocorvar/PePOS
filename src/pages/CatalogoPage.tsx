import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usarDatosSync } from '../utils/datosSync';
import {
  Barcode,
  ChevronDown,
  ChevronRight,
  CircleDollarSign,
  GitMerge,
  Layers,
  Package,
  PackagePlus,
  Plus,
  RotateCcw,
  Save,
  Star,
  Trash2,
  Truck,
  Undo2,
  X,
} from 'lucide-react';
import CampoNumero from '../components/CampoNumero';
import CampoPresentacion, { presentacionDesdeDetalle, presentacionEntrada, presentacionVista } from '../components/CampoPresentacion';
import { usarConfirmacion } from '../components/ConfirmModal';
import BarraFiltrosProductos, { BotonFiltros, EstadoFiltros, usarPanelFiltros } from '../components/BarraFiltrosProductos';
import Icono from '../components/Icono';
import MoverAFamiliaModal from '../components/MoverAFamiliaModal';
import NuevoDesdeBusquedaModal from '../components/productos/NuevoDesdeBusquedaModal';
import ProveedoresModal from '../components/productos/ProveedoresModal';
import SelectorCatalogo from '../components/SelectorCatalogo';
import type {
  Catalogos,
  DuenoCodigo,
  FamiliaListado,
  FiltrosFamilias,
  MovimientoKardex,
  OpcionCatalogo,
  ProductoDetalle,
  ProductoGuardarInput,
  ResultadoMover,
  Sesion,
  TipoVenta,
  VarianteResumen,
} from '../types/pos';
import {
  centavosATexto,
  compararTexto,
  formatoCantidad,
  formatoFechaHora,
  formatoMoneda,
  pesosACentavos,
  porcentajeATexto,
  textoACantidad,
  textoAPorcentaje,
} from '../utils/format';
import { FILTROS_INICIALES, contarFiltros, hayFiltrosActivos, sinFiltros } from '../utils/filtrosProductos';
import { claseExistencia } from '../utils/existencia';
import { UNIDAD_PIEZA, unidadValidaGranel } from '../utils/cantidades';
import { calcularGanancia } from '../utils/ganancia';
import {
  ETIQUETA_MODO,
  errorPorcentaje,
  porcentajeDesdePrecio,
  precioDesdePorcentaje,
  tasaIncluidaBp,
  type ModoPorcentaje,
} from '../utils/precioPorcentaje';
import { hacerPrincipal, quitarProveedor, type ProveedorEnFicha } from '../utils/proveedoresFicha';
import { usarAtajos } from '../utils/atajos';
import { claveFila, destinoFlecha, filasVisibles, type FilaNav } from '../utils/navegacionLista';
import { detectarCaptura, restoDeNombre } from '../utils/deteccionCaptura';
import {
  PREGUNTA_DESCARTAR,
  accionEscape,
  destinoCancelar,
  enDesplegable,
  filtrosParaVer,
  puedeGuardarConAtajo,
  estaEnIdentidad,
  identidadAlCargar,
  resumenIdentidad,
} from '../utils/edicionProducto';
import { avisar, avisarFalla, limpiarToasts } from '../utils/toasts';
import { mensajeError, normalizarBusqueda } from '../utils/ui';
import { validarFicha, valorDeCampo } from '../utils/validacionProducto';

interface Props {
  sesion: Sesion;
  /** La pantalla permanece montada al cambiar de modulo: conserva borrador, seleccion y filtros. */
  activa: boolean;
  /** Avisa si hay cambios sin guardar (punto indicador en la pestana) */
  onBorrador: (hayBorrador: boolean) => void;
}

interface FilaCodigo {
  id?: number;
  codigo: string;
  presentacion: string;
  factor: string;
  precio: string;
  principal: boolean;
}

/**
 * Formulario de una variante. Los campos de "Identidad" pertenecen al producto
 * base (familia) y al guardar se aplican a todas sus variantes; el resto es
 * propio de la variante (SKU).
 */
interface Formulario {
  id?: number;
  familiaId?: number;
  /** Nuevo sabor: variante de la que se copian los proveedores al guardar */
  proveedoresDe?: number;
  nombre: string;
  marca: OpcionCatalogo | null;
  departamento: OpcionCatalogo | null;
  tipoVenta: TipoVenta;
  unidadMedidaId: number;
  /** Presentacion: cantidad numerica + unidad estandarizada, o descripcion libre (unidad = UNIDAD_TEXTO_LIBRE) */
  presCantidad: string;
  presUnidad: string;
  presTexto: string;
  sabor: string;
  costo: string;
  venta: string;
  mayoreo: string;
  cantidadMayoreo: string;
  minimo: string;
  controla: boolean;
  rapido: boolean;
  activo: boolean;
  impuestoIds: number[];
  /** Proveedores de la variante, el principal primero */
  proveedores: ProveedorEnFicha[];
  codigos: FilaCodigo[];
  inicial: string;
}

/** Error de guardado: se queda sobre el boton Guardar hasta corregir el campo, reintentar o cambiar de producto */
interface ErrorFicha {
  mensaje: string;
  /** data-campo del control con el problema */
  campo?: string;
  /** Texto corto bajo ese control */
  corto?: string;
  /** Valor del campo al fallar: al cambiar, el error se limpia */
  valor?: string;
  /** Producto que ya usa el codigo */
  dueno?: DuenoCodigo;
  /** Productos deshabilitados cuyo codigo ya se confirmo desvincular */
  liberar: number[];
}

/** El conteo fisico nunca es negativo: con saldo en deficit se propone 0 */
const existenciaContable = (d: ProductoDetalle) => String(Math.max(d.inventarioActual, 0));

const codigoVacio = (): FilaCodigo => ({ codigo: '', presentacion: 'Pieza', factor: '1', precio: '', principal: true });

function formularioVacio(c: Catalogos): Formulario {
  return {
    nombre: '',
    marca: null,
    departamento: null,
    tipoVenta: 'unidad',
    unidadMedidaId: c.unidades[0]?.id ?? 1,
    presCantidad: '',
    presUnidad: 'pza',
    presTexto: '',
    sabor: '',
    costo: '',
    venta: '',
    mayoreo: '',
    cantidadMayoreo: '',
    minimo: '',
    controla: true,
    rapido: false,
    activo: true,
    impuestoIds: c.impuestos.filter((i) => i.tasaBp === 0).map((i) => i.id).slice(0, 1),
    proveedores: [],
    codigos: [codigoVacio()],
    inicial: '',
  };
}

function desdeDetalle(d: ProductoDetalle): Formulario {
  return {
    id: d.id,
    familiaId: d.familiaId,
    nombre: d.nombre,
    marca: d.marcaId !== null ? { id: d.marcaId, nombre: d.marca ?? '' } : null,
    departamento: d.departamentoId !== null ? { id: d.departamentoId, nombre: d.departamento ?? '' } : null,
    tipoVenta: d.tipoVenta,
    unidadMedidaId: d.unidadMedidaId,
    ...presentacionDesdeDetalle(d),
    sabor: d.sabor ?? '',
    costo: centavosATexto(d.precioCostoCentavos),
    venta: centavosATexto(d.precioVentaCentavos),
    mayoreo: d.precioMayoreoCentavos ? centavosATexto(d.precioMayoreoCentavos) : '',
    cantidadMayoreo: d.cantidadMayoreo ? String(d.cantidadMayoreo) : '',
    minimo: d.inventarioMinimo ? String(d.inventarioMinimo) : '',
    controla: d.controlaInventario,
    rapido: d.esAccesoRapido,
    activo: d.activo,
    impuestoIds: d.impuestoIds,
    proveedores: d.proveedores.map(({ proveedorId, nombre, telefono, esPrincipal }) => ({ proveedorId, nombre, telefono, esPrincipal })),
    codigos: d.codigos.map((c) => ({
      id: c.id,
      codigo: c.codigoBarras,
      presentacion: c.descripcionPresentacion ?? '',
      factor: String(c.factorConversion),
      precio: c.precioVentaCentavos !== null ? centavosATexto(c.precioVentaCentavos) : '',
      principal: c.esPrincipal,
    })),
    inicial: '',
  };
}

function importe(texto: string, campo: string, obligatorio = false): number {
  if (texto.trim() === '') {
    if (obligatorio) throw new Error(`${campo} es obligatorio`);
    return 0;
  }
  const c = pesosACentavos(texto);
  if (c === null) throw new Error(`${campo}: importe inválido`);
  return c;
}

function cantidad(texto: string, campo: string): number {
  if (texto.trim() === '') return 0;
  const n = textoACantidad(texto);
  if (n === null) throw new Error(`${campo}: cantidad inválida`);
  return n;
}

function aEntrada(f: Formulario): ProductoGuardarInput {
  const pres = presentacionEntrada(f);
  return {
    id: f.id,
    familiaId: f.familiaId,
    nombre: f.nombre,
    marcaId: f.marca?.id ?? null,
    departamentoId: f.departamento?.id ?? null,
    tipoVenta: f.tipoVenta,
    unidadMedidaId: f.unidadMedidaId,
    controlaInventario: f.controla,
    presentacionCantidad: pres.cantidad,
    presentacionUnidad: pres.unidad,
    presentacion: pres.texto,
    sabor: f.sabor.trim() || null,
    precioCostoCentavos: importe(f.costo, 'Precio de costo'),
    precioVentaCentavos: importe(f.venta, 'Precio de venta', true),
    precioMayoreoCentavos: importe(f.mayoreo, 'Precio de mayoreo'),
    cantidadMayoreo: cantidad(f.cantidadMayoreo, 'Cantidad de mayoreo'),
    inventarioMinimo: cantidad(f.minimo, 'Inventario mínimo'),
    esAccesoRapido: f.rapido,
    activo: f.activo,
    impuestoIds: f.impuestoIds,
    proveedores: f.proveedores.map((p) => ({ proveedorId: p.proveedorId, esPrincipal: p.esPrincipal })),
    codigos: f.codigos
      .filter((c) => c.codigo.trim() !== '')
      .map((c) => {
        const factor = textoACantidad(c.factor);
        if (!factor) throw new Error(`Factor inválido en el código ${c.codigo}`);
        return {
          id: c.id,
          codigoBarras: c.codigo,
          descripcionPresentacion: c.presentacion || null,
          factorConversion: factor,
          precioVentaCentavos: c.precio.trim() === '' ? null : importe(c.precio, `Precio del código ${c.codigo}`),
          esPrincipal: c.principal,
        };
      }),
    inventarioInicial: f.id ? undefined : cantidad(f.inicial, 'Existencia inicial'),
    proveedoresDe: f.id ? undefined : f.proveedoresDe,
  };
}

/** "250 ml · Mango" (o "Única" si la variante no tiene presentación ni sabor) */
function etiquetaVariante(presentacion: string | null, sabor: string | null): string {
  return [presentacion, sabor].filter(Boolean).join(' · ') || 'Única';
}

/** Valores distintos (sin importar mayúsculas/acentos) para las sugerencias de la familia */
function distintos(valores: (string | null)[]): string[] {
  const vistos = new Map<string, string>();
  for (const v of valores) {
    if (v && !vistos.has(normalizarBusqueda(v))) vistos.set(normalizarBusqueda(v), v);
  }
  return [...vistos.values()].sort(compararTexto);
}

/** "14 ventas", "14 ventas y 16 movimientos", "1 venta, 2 movimientos y 3 combos" */
function enumerar(partes: string[]): string {
  return partes.length <= 1 ? (partes[0] ?? '') : `${partes.slice(0, -1).join(', ')} y ${partes[partes.length - 1]}`;
}

function insertarOrdenado(lista: OpcionCatalogo[], nueva: OpcionCatalogo): OpcionCatalogo[] {
  if (lista.some((o) => o.id === nueva.id)) return lista;
  return [...lista, nueva].sort((a, b) => compararTexto(a.nombre, b.nombre));
}

export default function CatalogoPage({ sesion, activa, onBorrador }: Props) {
  const puedeEditar = sesion.permisos.includes('productos.editar');
  const puedeAjustar = sesion.permisos.includes('inventario.ajustar');
  const soloLectura = !puedeEditar;

  const [catalogos, setCatalogos] = useState<Catalogos | null>(null);
  const [filtros, setFiltros] = useState<FiltrosFamilias>(FILTROS_INICIALES);
  const [familias, setFamilias] = useState<FamiliaListado[]>([]);
  const [conteo, setConteo] = useState({ coinciden: 0, total: 0 });
  const [expandidas, setExpandidas] = useState<Set<number>>(() => new Set());
  const [form, setForm] = useState<Formulario | null>(null);
  const [base, setBase] = useState('');
  const [detalle, setDetalle] = useState<ProductoDetalle | null>(null);
  const [variantes, setVariantes] = useState<VarianteResumen[]>([]);
  const [kardex, setKardex] = useState<MovimientoKardex[]>([]);
  const [verKardex, setVerKardex] = useState(false);
  const [nuevaExistencia, setNuevaExistencia] = useState('');
  const [notaAjuste, setNotaAjuste] = useState('');
  /** data-campo que recibe el foco tras el siguiente render */
  const [enfocar, setEnfocar] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [errorFicha, setErrorFicha] = useState<ErrorFicha | null>(null);
  const [errorAjuste, setErrorAjuste] = useState<string | null>(null);
  /** Texto sin resultados con el que se ofrece crear (modal abierto) */
  const [altaDesde, setAltaDesde] = useState<string | null>(null);
  const [quitando, setQuitando] = useState(false);
  /** Producto que se esta convirtiendo en variante de otra familia (modal abierto) */
  const [moviendo, setMoviendo] = useState<ProductoDetalle | null>(null);
  const [eligiendoProveedores, setEligiendoProveedores] = useState(false);
  /** Bloque Identidad desplegado (ver identidadAlCargar) */
  const [identidadAbierta, setIdentidadAbierta] = useState(false);
  /** Como se lee el % de ganancia (se recuerda mientras la pantalla siga montada) */
  const [modoPct, setModoPct] = useState<ModoPorcentaje>('costo');
  /** Lo que se esta escribiendo en el %; null = se muestra el % que dan costo y venta */
  const [textoPct, setTextoPct] = useState<string | null>(null);

  const refBusqueda = useRef<HTMLInputElement>(null);
  const refFicha = useRef<HTMLDivElement>(null);
  const consulta = useRef(0);
  /** Ultima apertura pedida: una respuesta vieja (↓ repetida) no pisa a la mas reciente */
  const aperturas = useRef(0);
  const panelFiltros = usarPanelFiltros(refBusqueda);
  const ultimoCampo = useRef<HTMLElement | null>(null);
  const { confirmar, dialogo } = usarConfirmacion();

  const filtrosActuales = useRef(filtros);
  filtrosActuales.current = filtros;

  const listar = useCallback(async (f: FiltrosFamilias, desplegar = true): Promise<FamiliaListado[] | null> => {
    const id = ++consulta.current;
    try {
      const r = await window.posAPI.productos.listarFamilias(f);
      if (id !== consulta.current) return null; // llego tarde: ya hay una busqueda mas nueva
      setFamilias(r.familias);
      setConteo({ coinciden: r.coinciden, total: r.total });
      // Al buscar ("mango") se despliegan las familias para ver la variante que coincide
      if (desplegar && f.texto.trim() !== '') {
        setExpandidas(new Set(r.familias.filter((x) => x.variantes.length > 1).slice(0, 12).map((x) => x.familiaId)));
      }
      return r.familias;
    } catch (e) {
      avisarFalla('cargar la lista de productos', e);
      return null;
    }
  }, []);

  /** Solo tras buscar o escanear: las recargas en segundo plano no avisan */
  const avisarSinResultados = (texto: string, halladas: FamiliaListado[] | null) => {
    if (halladas === null) return;
    const limpio = texto.trim();
    if (limpio !== '' && halladas.length === 0) avisar('info', `No se encontró ningún producto con «${limpio}»`, 'sin-resultados');
    else limpiarToasts('sin-resultados');
  };

  useEffect(() => {
    window.posAPI.productos.catalogos().then(setCatalogos).catch((e) => avisarFalla('cargar marcas y departamentos', e));
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => void listar(filtros).then((r) => avisarSinResultados(filtros.texto, r)), 180);
    return () => window.clearTimeout(t);
  }, [filtros, listar]);

  // Catalogo y existencias bajados de otras cajas: solo lo informativo (lista y catalogos); `form` y su borrador no se tocan
  usarDatosSync(['catalogo', 'existencias'], () => {
    void listar(filtrosActuales.current, false);
    window.posAPI.productos.catalogos().then(setCatalogos).catch(() => undefined);
  });

  /** El control marcado con data-campo (o el primero dentro del contenedor marcado) */
  const campoDe = (campo: string): HTMLElement | null => {
    const el = refFicha.current?.querySelector<HTMLElement>(`[data-campo="${campo}"]`);
    if (!el) return null;
    return el.matches('input, select') ? el : el.querySelector<HTMLElement>('input, select');
  };

  const enfocarCampo = (campo: string) => {
    const el = campoDe(campo);
    el?.scrollIntoView({ block: 'center' });
    el?.focus({ preventScroll: true });
    if (el instanceof HTMLInputElement) el.select();
  };

  useEffect(() => {
    if (!enfocar) return;
    enfocarCampo(enfocar);
    setEnfocar(null);
  }, [enfocar]);

  useEffect(() => {
    if (!errorFicha?.campo) return;
    // Un campo plegado no se puede enfocar: primero se despliega Identidad y se enfoca en el siguiente render
    if (estaEnIdentidad(errorFicha.campo)) setIdentidadAbierta(true);
    setEnfocar(errorFicha.campo);
  }, [errorFicha]);

  // Al corregir el campo marcado, el error desaparece
  useEffect(() => {
    if (errorFicha?.campo && form && valorDeCampo(form, errorFicha.campo) !== errorFicha.valor) setErrorFicha(null);
  }, [form, errorFicha]);

  const sucio = form !== null && JSON.stringify(form) !== base;

  useEffect(() => {
    onBorrador(sucio);
  }, [sucio, onBorrador]);

  // Esta pagina sigue montada al cambiar de modulo (App solo la oculta), asi que el borrador no se pierde
  const detalleActual = useRef(detalle);
  detalleActual.current = detalle;
  const yaActiva = useRef(activa);
  useEffect(() => {
    if (!activa) {
      yaActiva.current = false;
      return;
    }
    if (yaActiva.current) return;
    yaActiva.current = true;
    // Al volver: se refresca lo informativo (lista, catalogos, existencia) sin tocar `form`
    void listar(filtrosActuales.current, false);
    window.posAPI.productos.catalogos().then(setCatalogos).catch(() => undefined);
    const previo = detalleActual.current;
    if (previo) {
      void Promise.all([window.posAPI.productos.obtener(previo.id), window.posAPI.productos.kardex(previo.id)])
        .then(([d, k]) => {
          if (detalleActual.current?.id !== d.id) return; // ya abrio otro producto
          setDetalle(d);
          setVariantes(d.variantes);
          setKardex(k);
          // El conteo fisico en captura solo se actualiza si el usuario no lo habia tocado
          setNuevaExistencia((n) => (n === existenciaContable(previo) ? existenciaContable(d) : n));
        })
        .catch(() => undefined); // p. ej. variante eliminada: se conserva lo que habia
    }
    // El foco regresa al ultimo campo que se editaba (al buscador si no habia ninguno)
    window.setTimeout(() => {
      const el = ultimoCampo.current;
      (el?.isConnected && !el.closest('[hidden]') ? el : refBusqueda.current)?.focus();
    }, 0);
  }, [activa, listar]);
  /**
   * Pide confirmacion si hay cambios sin guardar. Al cerrar el dialogo el foco vuelve a un campo de texto:
   * al cancelar, al ultimo que se estaba editando; al descartar, a `destino` (o al mismo campo, que sigue
   * montado con los datos nuevos).
   */
  const descartar = async (destino?: () => HTMLElement | null) =>
    !sucio ||
    confirmar({ ...PREGUNTA_DESCARTAR, foco: (ok) => (ok ? destino?.() ?? ultimoCampo.current : ultimoCampo.current) });

  const cargar = (f: Formulario) => {
    setIdentidadAbierta((abierta) => identidadAlCargar(f.id, form?.id, abierta));
    setForm(f);
    setBase(JSON.stringify(f));
  };

  const limpiarErrores = () => {
    setErrorFicha(null);
    setErrorAjuste(null);
  };

  const abrir = async (id: number, preguntar = true) => {
    if (preguntar && form?.id === id) return;
    if (preguntar && !(await descartar())) return;
    const turno = ++aperturas.current;
    limpiarErrores();
    try {
      const [d, k] = await Promise.all([window.posAPI.productos.obtener(id), window.posAPI.productos.kardex(id)]);
      if (turno !== aperturas.current) return;
      setDetalle(d);
      setVariantes(d.variantes);
      cargar(desdeDetalle(d));
      setKardex(k);
      setNuevaExistencia(existenciaContable(d));
      setNotaAjuste('');
      setExpandidas((s) => (s.has(d.familiaId) ? s : new Set(s).add(d.familiaId)));
    } catch (e) {
      avisarFalla('abrir el producto', e);
    }
  };

  /** Ficha en blanco; `cambios` es lo que llega prellenado desde la busqueda (cuenta como sin guardar) */
  const abrirNuevo = (cambios: Partial<Formulario> = {}, foco = 'nombre') => {
    if (!catalogos) return;
    const vacio = formularioVacio(catalogos);
    setDetalle(null);
    setVariantes([]);
    setKardex([]);
    setForm({ ...vacio, ...cambios });
    setIdentidadAbierta(true);
    setBase(JSON.stringify(vacio));
    limpiarErrores();
    setEnfocar(foco);
  };

  const nuevo = async () => {
    if (!catalogos || !(await descartar(() => campoDe('nombre')))) return;
    abrirNuevo();
  };

  /** Variante en blanco del producto base de `d`; codigo, acceso rapido y existencia no se heredan */
  const varianteDesde = (d: ProductoDetalle): Formulario => ({
    ...desdeDetalle(d),
    id: undefined,
    familiaId: d.familiaId,
    codigos: [codigoVacio()],
    rapido: false,
    activo: true,
    inicial: '',
  });
  const sinPrecios = {
    presCantidad: '',
    presTexto: '',
    costo: '',
    venta: '',
    mayoreo: '',
    cantidadMayoreo: '',
    proveedoresDe: undefined,
    proveedores: [],
  };

  /**
   * Nueva variante a partir de la variante guardada que se esta viendo.
   *  - Sabor: misma presentacion, costos, precios, mayoreo, impuestos y proveedores.
   *  - Presentacion: mismo sabor e impuestos; precios y codigo en blanco.
   */
  const nuevaVariante = async (tipo: 'sabor' | 'presentacion') => {
    if (!detalle || !(await descartar(() => campoDe(tipo)))) return;
    const comun = varianteDesde(detalle);
    cargar(tipo === 'sabor' ? { ...comun, sabor: '', proveedoresDe: detalle.id } : { ...comun, ...sinPrecios });
    limpiarErrores();
    setEnfocar(tipo);
  };

  /** «Variante de otro producto» desde una busqueda sin resultados: como «Nueva presentacion», con lo buscado puesto */
  const varianteDeFamilia = async (familia: FamiliaListado) => {
    const texto = altaDesde ?? '';
    setAltaDesde(null);
    const referencia = familia.variantes.find((v) => v.activo) ?? familia.variantes[0];
    if (!referencia) return;
    try {
      const [d, k] = await Promise.all([window.posAPI.productos.obtener(referencia.id), window.posAPI.productos.kardex(referencia.id)]);
      const vacio: Formulario = { ...varianteDesde(d), ...sinPrecios, sabor: '' };
      const captura = detectarCaptura(texto);
      let lleno = vacio;
      if (captura?.tipo === 'codigo') {
        lleno = { ...vacio, codigos: [{ ...codigoVacio(), codigo: captura.codigo }] };
      } else if (captura) {
        const resto = restoDeNombre(captura.nombre, familia.nombre);
        lleno = {
          ...vacio,
          sabor: resto.sabor.slice(0, 120),
          ...(resto.presentacion && { presCantidad: String(resto.presentacion.cantidad), presUnidad: resto.presentacion.unidad }),
        };
      }
      setDetalle(d);
      setVariantes(d.variantes);
      setKardex(k);
      setNuevaExistencia(existenciaContable(d));
      setForm(lleno);
      setIdentidadAbierta(true);
      setBase(JSON.stringify(vacio));
      limpiarErrores();
      setEnfocar(captura?.tipo === 'codigo' ? 'presentacion' : 'codigo:0');
    } catch (e) {
      avisarFalla('abrir el producto base', e);
    }
  };

  /** Boton «Crear con…» de la lista vacia */
  const ofrecerAlta = async () => {
    const texto = filtros.texto.trim();
    if (!(await descartar())) return;
    // Lo descartado no debe quedarse a medias detras del modal
    if (sucio) {
      if (detalle) {
        cargar(desdeDetalle(detalle));
        limpiarErrores();
      } else limpiarEditor();
    }
    setAltaDesde(texto);
  };

  const nuevoConTexto = () => {
    const captura = detectarCaptura(altaDesde ?? '');
    setAltaDesde(null);
    if (captura?.tipo === 'codigo') abrirNuevo({ codigos: [{ ...codigoVacio(), codigo: captura.codigo }] }, 'nombre');
    else abrirNuevo({ nombre: captura?.nombre.slice(0, 160) ?? '' }, captura ? 'codigo:0' : 'nombre');
  };

  const mostrarError = (e: Omit<ErrorFicha, 'valor' | 'liberar'>, liberar: number[] = []) =>
    setErrorFicha({ ...e, liberar, valor: e.campo && form ? valorDeCampo(form, e.campo) : undefined });

  /** `liberar`: productos deshabilitados cuyo codigo el cajero ya confirmo pasar a este */
  const guardar = async (liberar: number[] = []) => {
    if (!form || !catalogos || guardando) return;
    setErrorFicha(null);
    let presentacionInvalida = false;
    try {
      presentacionEntrada(form);
    } catch {
      presentacionInvalida = true;
    }
    const unidadElegida = catalogos.unidades.find((u) => u.id === form.unidadMedidaId);
    const problema = validarFicha(form, {
      unidadDecimales: unidadElegida?.permiteDecimales === true,
      unidadGranel: unidadElegida !== undefined && unidadValidaGranel(unidadElegida),
      presentacion: presentacionVista(form),
      presentacionInvalida,
      variantes,
    });
    if (problema) return mostrarError(problema, liberar);
    let entrada: ProductoGuardarInput;
    try {
      entrada = aEntrada(form);
    } catch (e) {
      return mostrarError({ mensaje: mensajeError(e) }, liberar);
    }
    setGuardando(true);
    try {
      const duenos = await window.posAPI.productos.duenosDeCodigos(
        entrada.codigos.map((c) => c.codigoBarras),
        form.id,
      );
      const ocupado = duenos.find((d) => d.activo) ?? duenos.find((d) => !liberar.includes(d.productoId));
      if (ocupado) {
        const estado = ocupado.activo ? 'activo' : 'deshabilitado';
        mostrarError(
          {
            campo: `codigo:${form.codigos.findIndex((c) => c.codigo.trim() === ocupado.codigo)}`,
            mensaje: `El código ${ocupado.codigo} ya lo usa «${ocupado.nombreCompleto}» (${estado}).`,
            corto: `Ya lo usa «${ocupado.nombreCompleto}» (${estado})`,
            dueno: ocupado,
          },
          liberar,
        );
        return;
      }
      const d = await window.posAPI.productos.guardar(liberar.length > 0 ? { ...entrada, desvincularDe: liberar } : entrada);
      await abrir(d.id, false);
      avisar('exito', form.id ? 'Cambios guardados' : form.familiaId ? `Variante creada: ${d.nombreCompleto}` : `Producto creado: ${d.nombreCompleto}`);
      void listar(filtrosActuales.current);
      // Si el control que tenia el foco desaparecio al recargar la ficha, el lector debe seguir teniendo donde escribir
      window.setTimeout(() => document.activeElement === document.body && refBusqueda.current?.focus(), 0);
    } catch (e) {
      mostrarError({ mensaje: mensajeError(e) }, liberar);
    } finally {
      setGuardando(false);
    }
  };

  const desvincular = async () => {
    const dueno = errorFicha?.dueno;
    if (!errorFicha || !dueno || dueno.activo) return;
    const ok = await confirmar({
      titulo: 'Desvincular código',
      mensaje: `Este código pertenece al producto deshabilitado «${dueno.nombreCompleto}». ¿Desvincularlo de «${dueno.nombreCompleto}» y asignarlo aquí?`,
      confirmar: 'Desvincular y asignar',
      peligro: true,
      foco: () => ultimoCampo.current,
    });
    if (ok) await guardar([...errorFicha.liberar, dueno.productoId]);
  };

  /** Abre el producto que ya usa el codigo, aunque este deshabilitado o fuera de la busqueda actual */
  const verProducto = async (dueno: DuenoCodigo) => {
    if (!(await descartar())) return;
    setFiltros((f) => filtrosParaVer(f, dueno.codigo, dueno.activo));
    await abrir(dueno.productoId, false);
    refBusqueda.current?.focus();
    window.setTimeout(() => document.querySelector('.tabla-familias tr.sel')?.scrollIntoView({ block: 'nearest' }), 400);
  };

  const ajustar = async () => {
    if (!detalle) return;
    setErrorAjuste(null);
    const n = textoACantidad(nuevaExistencia);
    if (n === null) return setErrorAjuste('Captura la existencia física contada (número positivo)');
    try {
      await window.posAPI.productos.ajustarInventario(detalle.id, n, notaAjuste);
      await abrir(detalle.id, false);
      avisar('exito', 'Inventario ajustado');
      void listar(filtrosActuales.current);
    } catch (e) {
      setErrorAjuste(mensajeError(e));
    }
  };

  /** Deja el editor vacio (ya no queda ningun producto que mostrar) */
  const limpiarEditor = () => {
    setForm(null);
    setBase('');
    setDetalle(null);
    setVariantes([]);
    setKardex([]);
    setNotaAjuste('');
    limpiarErrores();
  };

  /** Vuelve a «Selecciona un producto», listo para escanear */
  const cerrarProducto = () => {
    limpiarEditor();
    ultimoCampo.current = null;
    refBusqueda.current?.focus();
  };

  const cancelarCambios = () => {
    if (!form) return;
    const destino = destinoCancelar(form, detalle);
    if (destino.tipo === 'recargar') void abrir(destino.id, false);
    else cerrarProducto();
  };

  const alEscape = (evento: KeyboardEvent | null): false | void => {
    const foco = document.activeElement;
    const ajustePendiente =
      detalle !== null && form?.id === detalle.id && (notaAjuste !== '' || nuevaExistencia !== existenciaContable(detalle));
    const accion = accionEscape({
      enDesplegable: enDesplegable(foco),
      panelFiltros: panelFiltros.abierto,
      busqueda: filtros.texto,
      hayProducto: form !== null,
      sucio: sucio || ajustePendiente,
    });
    if (accion === 'nada') return false;
    if (evento?.repeat) return; // mantener la tecla no debe recorrer toda la jerarquia
    if (accion === 'soltar-foco') (foco as HTMLElement).blur();
    else if (accion === 'cerrar-filtros') panelFiltros.cerrar();
    else if (accion === 'limpiar-busqueda') fijarFiltro('texto', '');
    else if (accion === 'cerrar') cerrarProducto();
    else {
      void confirmar({ ...PREGUNTA_DESCARTAR, foco: (ok) => (ok ? refBusqueda.current : ultimoCampo.current) }).then(
        (ok) => ok && cerrarProducto(),
      );
    }
  };
  // Los modales y dialogos estan un nivel arriba y consumen antes su propio Escape
  const alGuardar = (evento: KeyboardEvent | null): false | void => {
    const permitido = puedeGuardarConAtajo({
      hayFicha: form !== null && catalogos !== null,
      puedeEditar,
      guardando,
      repetida: evento?.repeat === true,
    });
    if (!permitido) return false;
    void guardar();
  };

  // ↑/↓ en la lista: desde el buscador o desde una fila, en el orden en que se ven (las variantes plegadas se saltan).
  // No actuan en los campos de la ficha ni con el panel de filtros abierto; los modales y dialogos bloquean este nivel.
  const filasNav = useMemo(() => filasVisibles(familias, expandidas), [familias, expandidas]);
  const filaDom = (f: FilaNav) => document.querySelector<HTMLElement>(`.tabla-familias tr[data-nav="${claveFila(f)}"]`);
  const navegando = useRef(false);
  const irAFila = async (f: FilaNav) => {
    if (f.tipo === 'variante' && form?.id !== f.id) {
      if (sucio) {
        // Al cancelar, el foco vuelve a donde estaba (la fila o el buscador); al descartar, a la fila nueva
        navegando.current = true;
        const ok = await confirmar({ ...PREGUNTA_DESCARTAR, foco: (si) => (si ? filaDom(f) : null) }).finally(() => {
          navegando.current = false;
        });
        if (!ok) return;
      }
      void abrir(f.id, false);
    }
    const el = filaDom(f);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: 'nearest' });
  };
  const alFlecha =
    (delta: 1 | -1) =>
    (evento: KeyboardEvent | null): false | void => {
      if (!evento || panelFiltros.abierto) return false;
      const destino = evento.target instanceof HTMLElement ? evento.target : null;
      const enBuscador = destino !== null && destino === refBusqueda.current;
      const fila = destino?.closest<HTMLElement>('.tabla-familias tr[data-nav]') ?? null;
      if (!enBuscador && !fila) return false;
      if (navegando.current) return;
      const actual = enBuscador ? null : filasNav.findIndex((f) => claveFila(f) === fila!.dataset.nav);
      const r = destinoFlecha(filasNav.length, actual, delta);
      if (r.tipo === 'ninguno') return enBuscador ? false : undefined;
      if (r.tipo === 'buscador') refBusqueda.current?.focus();
      else void irAFila(filasNav[r.indice]);
    };
  /** En una fila de producto base: Enter, Espacio o → la despliegan; ← la pliega */
  const teclaFamilia = (familiaId: number, abierta: boolean) => (e: React.KeyboardEvent) => {
    if (e.repeat) return;
    const desplegar = e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight';
    if (!(desplegar || e.key === 'ArrowLeft')) return;
    e.preventDefault();
    if (e.key === 'ArrowRight' && abierta) return;
    if (e.key === 'ArrowLeft' && !abierta) return;
    alternarFamilia(familiaId);
  };
  usarAtajos({ Escape: alEscape, 'Ctrl+Enter': alGuardar, ArrowDown: alFlecha(1), ArrowUp: alFlecha(-1) }, { nivel: 1, activo: activa });

  /**
   * Elimina la variante o el producto completo. Sin historial se borra; si el backend responde
   * `requiere_desactivar` (ventas, kardex o combos) se explica el motivo y se ofrece desactivar.
   */
  const quitar = async (alcance: 'variante' | 'familia') => {
    if (!detalle || quitando) return;
    const ultima = variantes.length <= 1;
    const productoBase = [detalle.marca, detalle.nombre].filter(Boolean).join(' ');
    const completo = alcance === 'familia';
    const sujeto = completo
      ? `el producto completo «${productoBase}» con sus ${variantes.length} variantes`
      : ultima
        ? `el producto «${detalle.nombreCompleto}»`
        : `la variante «${detalle.nombreCompleto}»`;
    const llamar = (forzar: boolean) =>
      completo
        ? window.posAPI.productos.eliminarFamilia(detalle.familiaId, forzar)
        : window.posAPI.productos.eliminarVariante(detalle.id, forzar);

    // Orden de la lista antes de borrar: de ahi sale el siguiente producto a mostrar
    const orden = familias.flatMap((f) => f.variantes.map((v) => v.id));
    const posicion = orden.indexOf(detalle.id);
    const quitados = new Set(completo ? variantes.map((v) => v.id) : [detalle.id]);
    const idxVariante = variantes.findIndex((v) => v.id === detalle.id);
    const hermanos = completo ? [] : [...variantes.slice(idxVariante + 1), ...variantes.slice(0, idxVariante).reverse()].map((v) => v.id);

    limpiarErrores();
    if (
      !(await confirmar({
        titulo: completo ? 'Eliminar producto completo' : ultima ? 'Eliminar producto' : 'Eliminar variante',
        mensaje: `¿Eliminar ${sujeto}? Esta acción no se puede deshacer.`,
        confirmar: 'Eliminar',
      }))
    ) {
      return;
    }

    setQuitando(true);
    try {
      let r = await llamar(false);
      if (r.resultado === 'requiere_desactivar') {
        const motivo = enumerar(
          [
            r.ventas > 0 && `${r.ventas} ${r.ventas === 1 ? 'venta' : 'ventas'}`,
            r.movimientos > 0 && `${r.movimientos} ${r.movimientos === 1 ? 'movimiento' : 'movimientos'} en kardex`,
            r.combos > 0 && `${r.combos} ${r.combos === 1 ? 'combo' : 'combos'}`,
          ].filter((x): x is string => typeof x === 'string'),
        );
        const ok = await confirmar({
          titulo: 'No se puede eliminar',
          mensaje: `${completo || ultima ? 'Este producto' : 'Esta variante'} ya tiene ${motivo}, por lo que no puede borrarse del historial. ¿Deseas desactivarlo para ocultarlo de ventas?`,
          confirmar: 'Desactivar producto',
        });
        if (!ok) return;
        r = await llamar(true);
      }

      const frescas = await listar(filtrosActuales.current, false);
      const vivos = new Set((frescas ?? []).flatMap((f) => f.variantes.map((v) => v.id)));
      const candidatos = [...hermanos, ...orden.slice(posicion + 1), ...orden.slice(0, Math.max(posicion, 0)).reverse()];
      const siguiente = candidatos.find((id) => !quitados.has(id) && vivos.has(id));
      if (siguiente !== undefined) await abrir(siguiente, false);
      else limpiarEditor();

      avisar(
        'exito',
        r.resultado === 'desactivado'
          ? `Producto desactivado: ${completo ? productoBase : detalle.nombreCompleto}`
          : completo
            ? `Producto eliminado: ${productoBase}`
            : r.resultado === 'eliminado' && r.familiaEliminada
              ? `Producto eliminado: ${detalle.nombreCompleto}`
              : `Variante eliminada: ${detalle.nombreCompleto}`,
      );
    } catch (e) {
      avisarFalla('eliminar el producto', e);
    } finally {
      setQuitando(false);
    }
  };

  const reactivar = async () => {
    if (!detalle || quitando || !(await descartar())) return;
    limpiarErrores();
    setQuitando(true);
    try {
      const d = await window.posAPI.productos.reactivar(detalle.id);
      await abrir(d.id, false);
      void listar(filtrosActuales.current, false);
      avisar('exito', `Producto reactivado: ${d.nombreCompleto}`);
    } catch (e) {
      avisarFalla('reactivar el producto', e);
    } finally {
      setQuitando(false);
    }
  };

  /** Abre "Hacer variante de..."; los cambios sin guardar se descartan antes, con confirmacion. */
  const abrirMover = async () => {
    if (!detalle || !(await descartar(() => document.querySelector<HTMLElement>('.modal.mover input')))) return;
    cargar(desdeDetalle(detalle));
    limpiarErrores();
    setMoviendo(detalle);
  };

  const alMovido = async (r: ResultadoMover) => {
    setMoviendo(null);
    const d = r.producto;
    const frescas = await listar(filtrosActuales.current);
    // Si la busqueda o los filtros ya no la muestran, se busca por el nombre de la nueva familia
    if (frescas && !frescas.some((f) => f.familiaId === d.familiaId)) {
      setFiltros((f) => ({ ...sinFiltros(f), texto: [d.marca, d.nombre].filter(Boolean).join(' ') }));
    }
    await abrir(d.id, false);
    avisar('exito', `Ahora es variante de ${[d.marca, d.nombre].filter(Boolean).join(' ')}: ${d.nombreCompleto}`);
    window.setTimeout(() => document.querySelector('.tabla-familias tr.sel')?.scrollIntoView({ block: 'nearest' }), 400);
  };

  const crearMarca = async (nombre: string) => {
    const m = await window.posAPI.productos.crearMarca(nombre);
    setCatalogos((c) => (c ? { ...c, marcas: insertarOrdenado(c.marcas, m) } : c));
    return m;
  };

  const crearDepartamento = async (nombre: string) => {
    const d = await window.posAPI.productos.crearDepartamento(nombre);
    setCatalogos((c) => (c ? { ...c, departamentos: insertarOrdenado(c.departamentos, d) } : c));
    return d;
  };

  const fijar = <K extends keyof Formulario>(campo: K, valor: Formulario[K]) =>
    setForm((f) => (f ? { ...f, [campo]: valor } : f));

  const fijarCodigo = (i: number, cambios: Partial<FilaCodigo>) =>
    setForm((f) => {
      if (!f) return f;
      const codigos = f.codigos.map((c, j) => {
        if (j === i) return { ...c, ...cambios };
        return cambios.principal ? { ...c, principal: false } : c;
      });
      return { ...f, codigos };
    });

  const alternarFamilia = (familiaId: number) =>
    setExpandidas((s) => {
      const n = new Set(s);
      if (n.has(familiaId)) n.delete(familiaId);
      else n.add(familiaId);
      return n;
    });

  const unidad = catalogos?.unidades.find((u) => u.id === form?.unidadMedidaId);
  const sugerencias = useMemo(
    () => ({
      presentaciones: distintos(variantes.map((v) => v.presentacion)),
      sabores: distintos(variantes.map((v) => v.sabor)),
    }),
    [variantes],
  );

  // Impuestos marcados que ya vienen dentro del precio: no son ganancia
  const tasaBp = form && catalogos ? tasaIncluidaBp(form.impuestoIds, catalogos.impuestos) : 0;
  const costoCent = !form ? null : form.costo.trim() === '' ? 0 : pesosACentavos(form.costo);
  const ventaCent = !form || form.venta.trim() === '' ? null : pesosACentavos(form.venta);

  // Ganancia sobre el costo, en vivo: "+$4.50 · 33.3% ganancia"
  const ganancia = useMemo(
    () => (ventaCent === null || costoCent === null ? null : calcularGanancia(costoCent, ventaCent, tasaBp)),
    [costoCent, ventaCent, tasaBp],
  );

  // % de ganancia: derivado de costo y venta salvo mientras se escribe en el
  const pctDerivado = porcentajeDesdePrecio(costoCent, ventaCent, modoPct, tasaBp);
  const sinCostoPct = costoCent === null || costoCent <= 0;
  const valorPct = textoPct ?? (pctDerivado === null ? '' : porcentajeATexto(pctDerivado));
  const errorPct =
    textoPct === null || textoPct.trim() === '' || sinCostoPct ? null : errorPorcentaje(textoAPorcentaje(textoPct), modoPct);

  const escribirPct = (texto: string) => {
    setTextoPct(texto);
    const precio = precioDesdePorcentaje(costoCent, textoAPorcentaje(texto), modoPct, tasaBp);
    // Mismo precio = el formulario no cambia (ni queda «sin guardar»)
    if (precio !== null && precio !== ventaCent) fijar('venta', centavosATexto(precio));
  };

  // Otro producto u otra ficha: el % vuelve a leerse de costo y venta
  useEffect(() => setTextoPct(null), [base]);

  const presVista = form ? presentacionVista(form) : null;
  const nombreVista = form
    ? `${[form.marca?.nombre, form.nombre.trim(), presVista].filter(Boolean).join(' ')}${
        form.sabor.trim() ? ` · ${form.sabor.trim()}` : ''
      }`
    : '';
  const tituloFicha = !form ? '' : form.id ? 'Editar variante' : form.familiaId ? 'Nueva variante' : 'Nuevo producto';
  const esPaquete = form?.tipoVenta === 'paquete';
  const verInventario = detalle !== null && form?.id === detalle.id && detalle.controlaInventario;

  const claseError = (campo: string) => (errorFicha?.campo === campo ? ' con-error' : '');
  const textoError = (campo: string) =>
    errorFicha?.campo === campo ? <span className="error-campo">{errorFicha.corto ?? errorFicha.mensaje}</span> : null;

  const fijarFiltro = <K extends keyof FiltrosFamilias>(campo: K, valor: FiltrosFamilias[K]) =>
    setFiltros((f) => ({ ...f, [campo]: valor }));
  const hayFiltros = hayFiltrosActivos(filtros);
  // El boton que se pulso desaparece: el foco vuelve al buscador para que el lector siga teniendo donde escribir
  const limpiarFiltros = () => {
    setFiltros(sinFiltros);
    refBusqueda.current?.focus();
  };

  const precioCelda = (centavos: number, tipo: TipoVenta, unidadClave: string) =>
    `${formatoMoneda(centavos)}${tipo === 'granel' ? `/${unidadClave}` : ''}`;

  // Junto al titulo de Identidad: no le suma altura a la ficha
  const notaIdentidad = [
    form?.tipoVenta === 'granel' && unidad?.clave === UNIDAD_PIEZA ? 'PZA a granel: F1 pide piezas enteras' : null,
    variantes.length > 1 ? `Se aplica a las ${variantes.length} variantes` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const resumenFicha =
    form && catalogos
      ? resumenIdentidad({
          departamento: form.departamento?.nombre ?? null,
          marca: form.marca?.nombre ?? null,
          tipoVenta: form.tipoVenta,
          unidad: unidad?.clave ?? '',
          impuestos: catalogos.impuestos.filter((i) => form.impuestoIds.includes(i.id)),
        })
      : '';

  // Variantes (presentacion + sabor): al final en un producto existente; en un alta, arriba, porque hay que capturarlas
  const bloqueVariantes = form && catalogos && (
    <section className="bloque">
      <h3 className="bloque-titulo">
        <Icono de={Layers} />
        Variantes
      </h3>
      {variantes.length > 0 ? (
        <div className="chips-variantes">
          {variantes.map((v) => (
            <button
              key={v.id}
              type="button"
              className={`chip-variante${form.id === v.id ? ' activa' : ''}${v.activo ? '' : ' inactiva'}`}
              aria-pressed={form.id === v.id}
              onClick={() => void abrir(v.id)}
            >
              <span className="chip-nombre">{etiquetaVariante(v.presentacion, v.sabor)}</span>
              <span className="chip-datos">
                {formatoMoneda(v.precioVentaCentavos)}
                {!esPaquete && ` · ${formatoCantidad(v.inventarioActual)} ${unidad?.clave ?? ''}`}
              </span>
            </button>
          ))}
          {!form.id && (
            <span className="chip-variante nueva activa" aria-current="true">
              <span className="chip-nombre">{etiquetaVariante(presVista, form.sabor.trim() || null)}</span>
              <span className="chip-datos">sin guardar</span>
            </span>
          )}
        </div>
      ) : (
        <p className="tenue ayuda">
          Guarda el producto y después agrega sus otros sabores o presentaciones.
        </p>
      )}
      <fieldset className="sin-marco" disabled={soloLectura}>
        <div className="fila">
          <button
            type="button"
            className="btn fijo"
            disabled={!detalle}
            title="Misma presentación y precios; cambia el sabor"
            onClick={() => void nuevaVariante('sabor')}
          >
            <Icono de={Plus} tono="acento" />
            Nuevo sabor
          </button>
          <button
            type="button"
            className="btn fijo"
            disabled={!detalle}
            title="Mismo sabor; nueva presentación con sus propios precios"
            onClick={() => void nuevaVariante('presentacion')}
          >
            <Icono de={Plus} tono="acento" />
            Nueva presentación
          </button>
          {form.id !== undefined && detalle?.id === form.id && (
            <button
              type="button"
              className="btn fijo"
              title="Mover este producto como variante de otra familia"
              onClick={() => void abrirMover()}
            >
              <Icono de={GitMerge} tono="acento" />
              Hacer variante de...
            </button>
          )}
        </div>
        <div className="rejilla-2">
          <div data-campo="presentacion" className={claseError('presentacion').trim()}>
            <CampoPresentacion sugerencias="sugerencias-presentacion" valor={form} onCambiar={fijar} />
            {textoError('presentacion')}
          </div>
          <label className={`campo${claseError('sabor')}`}>
            <span>Sabor</span>
            <input
              data-campo="sabor"
              list="sugerencias-sabor"
              maxLength={120}
              placeholder="Mango, Guayaba… (opcional)"
              value={form.sabor}
              onChange={(e) => fijar('sabor', e.target.value)}
            />
            {textoError('sabor')}
          </label>
        </div>
        <datalist id="sugerencias-presentacion">
          {sugerencias.presentaciones.map((p) => (
            <option key={p} value={p} />
          ))}
        </datalist>
        <datalist id="sugerencias-sabor">
          {sugerencias.sabores.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      </fieldset>
    </section>
  );

  return (
    <div
      className="dos-columnas catalogo"
      hidden={!activa}
      onFocusCapture={(e) => {
        const t = e.target;
        // Los inputs de los modales (buscadores) se desmontan al cerrar: no sirven para devolver el foco
        if ((t instanceof HTMLInputElement || t instanceof HTMLSelectElement) && !t.closest('.modal')) ultimoCampo.current = t;
      }}
    >
      {/* ---------------- Lista agrupada por producto base ---------------- */}
      <section className="columna">
        <div className="fila">
          <input
            ref={refBusqueda}
            autoFocus
            placeholder="Buscar producto"
            title="Buscar por nombre, marca, sabor o código"
            value={filtros.texto}
            onChange={(e) => fijarFiltro('texto', e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.repeat) return;
              e.preventDefault();
              // El lector manda Enter: se consulta ya, y lo siguiente que se escanee reemplaza el texto
              e.currentTarget.select();
              const texto = filtros.texto;
              void listar(filtros).then((r) => avisarSinResultados(texto, r));
            }}
          />
          <BotonFiltros filtros={filtros} abierto={panelFiltros.abierto} onAlternar={panelFiltros.alternar} />
          {puedeEditar && (
            <button className="btn btn-ok fijo" title="Nuevo producto" onClick={() => void nuevo()}>
              <Icono de={PackagePlus} />
              <span>
                Nuevo<span className="palabra-producto"> producto</span>
              </span>
            </button>
          )}
        </div>
        {panelFiltros.abierto && (
          <BarraFiltrosProductos
            filtros={filtros}
            catalogos={catalogos}
            onFijar={fijarFiltro}
            onLimpiar={limpiarFiltros}
            refPanel={panelFiltros.refPanel}
          />
        )}
        {hayFiltros && (
          <EstadoFiltros
            conBoton={!panelFiltros.abierto || contarFiltros(filtros) === 0}
            mostrados={familias.length}
            coinciden={conteo.coinciden}
            total={conteo.total}
            onLimpiar={limpiarFiltros}
          />
        )}
        <div className="panel scroll" style={{ flex: 1, padding: 0 }}>
          <table className="tabla tabla-familias">
            <thead>
              <tr>
                <th>Producto</th>
                <th className="num">Precio</th>
                <th className="num">Existencia</th>
              </tr>
            </thead>
            <tbody>
              {familias.length === 0 && (
                <tr className="fila-vacia">
                  <td colSpan={3} className="vacio">
                    {hayFiltros ? 'Sin coincidencias' : 'Todavía no hay productos'}
                    {puedeEditar && filtros.texto.trim() !== '' && (
                      <button type="button" className="btn vacio-crear" title="Nuevo producto o variante" onClick={() => void ofrecerAlta()}>
                        <Icono de={PackagePlus} tono="acento" />
                        Crear con «{filtros.texto.trim()}»
                      </button>
                    )}
                  </td>
                </tr>
              )}
              {familias.map((f) => {
                const paquete = f.tipoVenta === 'paquete';
                if (f.variantes.length === 1) {
                  const v = f.variantes[0];
                  return (
                    <tr
                      key={`f${f.familiaId}`}
                      className={form?.id === v.id ? 'sel' : undefined}
                      data-nav={claveFila({ tipo: 'variante', id: v.id })}
                      tabIndex={-1}
                      aria-selected={form?.id === v.id}
                      onMouseDown={() => void abrir(v.id)}
                    >
                      <td className={v.activo ? undefined : 'tenue'}>
                        <div className="celda-producto">
                          <span className="hueco-ico" />
                          <div>
                            {v.nombreCompleto}
                            {!v.activo && <span className="insignia inactivo">Inactivo</span>}
                            <div className="sub">{v.codigoPrincipal ?? 'sin código'}</div>
                          </div>
                        </div>
                      </td>
                      <td className="num">{precioCelda(v.precioVentaCentavos, f.tipoVenta, f.unidadClave)}</td>
                      <td className={`num${paquete ? '' : claseExistencia(v.inventarioActual, v.inventarioMinimo)}`}>
                        {paquete ? '—' : formatoCantidad(v.inventarioActual)}
                      </td>
                    </tr>
                  );
                }
                const abierta = expandidas.has(f.familiaId);
                const precios = f.variantes.map((v) => v.precioVentaCentavos);
                const min = Math.min(...precios);
                const max = Math.max(...precios);
                const stock = f.variantes.reduce((s, v) => s + v.inventarioActual, 0);
                const contieneSel = f.variantes.some((v) => v.id === form?.id);
                return (
                  <Fragment key={`f${f.familiaId}`}>
                    <tr
                      className={`fila-familia${contieneSel ? ' contiene-sel' : ''}`}
                      aria-expanded={abierta}
                      data-nav={claveFila({ tipo: 'familia', id: f.familiaId })}
                      tabIndex={-1}
                      onMouseDown={() => alternarFamilia(f.familiaId)}
                      onKeyDown={teclaFamilia(f.familiaId, abierta)}
                    >
                      <td>
                        <div className="celda-producto">
                          <Icono de={abierta ? ChevronDown : ChevronRight} tono={contieneSel ? 'acento' : undefined} />
                          <div>
                            <strong>{f.nombre}</strong>
                            <span className="insignia variantes">{f.variantes.length} variantes</span>
                          </div>
                        </div>
                      </td>
                      <td className="num">
                        {min === max
                          ? precioCelda(min, f.tipoVenta, f.unidadClave)
                          : `${formatoMoneda(min)} – ${precioCelda(max, f.tipoVenta, f.unidadClave)}`}
                      </td>
                      <td className={`num${!paquete && stock < 0 ? ' error-texto' : ''}`}>{paquete ? '—' : formatoCantidad(stock)}</td>
                    </tr>
                    {abierta &&
                      f.variantes.map((v) => (
                        <tr
                          key={v.id}
                          className={`fila-variante${form?.id === v.id ? ' sel' : ''}`}
                          data-nav={claveFila({ tipo: 'variante', id: v.id })}
                          tabIndex={-1}
                          aria-selected={form?.id === v.id}
                          onMouseDown={() => void abrir(v.id)}
                        >
                          <td className={v.activo ? undefined : 'tenue'}>
                            {etiquetaVariante(v.presentacion, v.sabor)}
                            {!v.activo && <span className="insignia inactivo">Inactivo</span>}
                            <div className="sub">{v.codigoPrincipal ?? 'sin código'}</div>
                          </td>
                          <td className="num">{precioCelda(v.precioVentaCentavos, f.tipoVenta, f.unidadClave)}</td>
                          <td className={`num${paquete ? '' : claseExistencia(v.inventarioActual, v.inventarioMinimo)}`}>
                            {paquete ? '—' : formatoCantidad(v.inventarioActual)}
                          </td>
                        </tr>
                      ))}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* ---------------- Ficha del producto ---------------- */}
      <section className="columna ficha-columna">
        <div className="columna scroll ficha-scroll" ref={refFicha}>
        {!form || !catalogos ? (
          <div className="panel vacio">Selecciona un producto o crea uno nuevo.</div>
        ) : (
          <>
            <div className="ficha">
              <div className="ficha-cabecera">
                <div className="ficha-tipo">
                  {tituloFicha}
                  {detalle !== null && form.id === detalle.id && !detalle.activo && (
                    <span className="insignia inactivo">Inactivo</span>
                  )}
                  {sucio && (
                    <span className="borrador" title="Cambios sin guardar">
                      <span className="punto-borrador" aria-hidden="true" />
                      Sin guardar
                    </span>
                  )}
                </div>
                <h2>{nombreVista || 'Producto sin nombre'}</h2>
              </div>

              {/* 1. Identidad (atributos del producto base): plegada en productos existentes */}
              <section className={`bloque bloque-identidad${identidadAbierta ? '' : ' plegada'}`}>
                <div className="identidad-cabecera">
                  <h3 className="bloque-titulo">
                    <Icono de={Package} />
                    Identidad
                  </h3>
                  {!identidadAbierta && (
                    <span className="identidad-resumen" title={resumenFicha}>
                      {resumenFicha}
                    </span>
                  )}
                  {identidadAbierta && notaIdentidad && <span className="bloque-nota">{notaIdentidad}</span>}
                  <button
                    type="button"
                    className="btn btn-identidad"
                    aria-expanded={identidadAbierta}
                    onClick={() => setIdentidadAbierta((a) => !a)}
                  >
                    <Icono de={identidadAbierta ? ChevronDown : ChevronRight} />
                    {identidadAbierta ? 'Ocultar identidad' : soloLectura ? 'Ver identidad' : 'Editar identidad'}
                  </button>
                </div>
                <fieldset className="sin-marco" disabled={soloLectura} hidden={!identidadAbierta}>
                  <label className={`campo${claseError('nombre')}`}>
                    <span>Nombre del producto base</span>
                    <input
                      data-campo="nombre"
                      className="input-nombre"
                      maxLength={160}
                      placeholder="Jugo, Refresco, Galletas…"
                      value={form.nombre}
                      onChange={(e) => fijar('nombre', e.target.value)}
                    />
                    {textoError('nombre')}
                  </label>
                  <div className="rejilla-identidad">
                    <SelectorCatalogo
                      etiqueta="Marca"
                      entidad="marca"
                      vacio="Sin marca"
                      opciones={catalogos.marcas}
                      valor={form.marca}
                      onCambiar={(v) => fijar('marca', v)}
                      onCrear={crearMarca}
                    />
                    <SelectorCatalogo
                      etiqueta="Departamento"
                      entidad="departamento"
                      vacio="Sin depto."
                      opciones={catalogos.departamentos}
                      valor={form.departamento}
                      onCambiar={(v) => fijar('departamento', v)}
                      onCrear={crearDepartamento}
                    />
                    <label className="campo">
                      <span>Tipo de venta</span>
                      <select value={form.tipoVenta} onChange={(e) => fijar('tipoVenta', e.target.value as TipoVenta)}>
                        <option value="unidad">Unidad</option>
                        <option value="granel">Granel</option>
                        <option value="paquete">Paquete</option>
                      </select>
                    </label>
                    <label className={`campo${claseError('unidad')}`}>
                      <span>Unidad</span>
                      <select data-campo="unidad" value={form.unidadMedidaId} onChange={(e) => fijar('unidadMedidaId', Number(e.target.value))}>
                        {catalogos.unidades.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.clave}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="campo">
                      <span>Impuestos</span>
                      <div className="grupo-pastillas">
                        {catalogos.impuestos.map((i) => {
                          const activo = form.impuestoIds.includes(i.id);
                          return (
                            <label key={i.id} className={`pastilla-check${activo ? ' activa' : ''}`}>
                              <input
                                type="checkbox"
                                checked={activo}
                                onChange={(e) =>
                                  fijar(
                                    'impuestoIds',
                                    e.target.checked ? [...form.impuestoIds, i.id] : form.impuestoIds.filter((x) => x !== i.id),
                                  )
                                }
                              />
                              {i.nombre}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </fieldset>
              </section>

              {form.id === undefined && bloqueVariantes}

              {/* 2. Precios: lo que mas se edita, sin desplazarse */}
              <section className="bloque-precios">
                <h3 className="bloque-titulo">
                  <Icono de={CircleDollarSign} tono="acento" />
                  Precios de esta variante
                </h3>
                <fieldset className="sin-marco" disabled={soloLectura}>
                  <div className="rejilla-precios">
                    <label className={`campo${claseError('costo')}`}>
                      <span>Precio de costo</span>
                      <div className="campo-precio">
                        <span className="prefijo">$</span>
                        <CampoNumero data-campo="costo" valor={form.costo} onValor={(v) => fijar('costo', v)} placeholder="0.00" />
                      </div>
                      {textoError('costo')}
                    </label>
                    <div className={`campo${errorPct ? ' con-error' : ''}`}>
                      <span className="etiqueta-pct">
                        <label htmlFor="pct-ganancia">Ganancia</label>
                        <select
                          aria-label="Cómo se calcula el porcentaje"
                          title="Sobre costo: costo × (1 + %). Margen: el % del precio (sin impuestos) que es ganancia."
                          value={modoPct}
                          tabIndex={-1}
                          onChange={(e) => {
                            setModoPct(e.target.value as ModoPorcentaje);
                            setTextoPct(null);
                          }}
                        >
                          {(Object.keys(ETIQUETA_MODO) as ModoPorcentaje[]).map((m) => (
                            <option key={m} value={m}>
                              {ETIQUETA_MODO[m]}
                            </option>
                          ))}
                        </select>
                      </span>
                      <div className="campo-precio">
                        <CampoNumero
                          id="pct-ganancia"
                          data-campo="pct"
                          className="pct"
                          valor={sinCostoPct ? '' : valorPct}
                          disabled={sinCostoPct}
                          placeholder="—"
                          title={sinCostoPct ? 'Captura el precio de costo para calcular por porcentaje' : undefined}
                          onValor={escribirPct}
                          onBlur={() => setTextoPct(null)}
                        />
                        <span className="sufijo">%</span>
                      </div>
                      {errorPct && <span className="error-campo">{errorPct}</span>}
                    </div>
                    <label className={`campo${claseError('venta')}`}>
                      <span className="etiqueta-venta">
                        Precio de venta{form.tipoVenta === 'granel' ? ` por ${unidad?.clave ?? ''}` : ''}
                      </span>
                      <div className="campo-precio">
                        <span className="prefijo">$</span>
                        <CampoNumero data-campo="venta"
                          className="venta"
                          valor={form.venta}
                          onValor={(v) => fijar('venta', v)}
                          placeholder="0.00"
                        />
                      </div>
                      {textoError('venta')}
                    </label>
                  </div>
                  <div className="rejilla-precios">
                    <label className={`campo${claseError('mayoreo')}`}>
                      <span>Precio de mayoreo</span>
                      <div className="campo-precio">
                        <span className="prefijo">$</span>
                        <CampoNumero data-campo="mayoreo" valor={form.mayoreo} onValor={(v) => fijar('mayoreo', v)} placeholder="0.00" />
                      </div>
                      {textoError('mayoreo')}
                    </label>
                    <label className={`campo${claseError('cantidadMayoreo')}`}>
                      <span>A partir de (cantidad)</span>
                      <CampoNumero data-campo="cantidadMayoreo"
                        className="input-cantidad"
                        valor={form.cantidadMayoreo}
                        onValor={(v) => fijar('cantidadMayoreo', v)}
                        placeholder="0 = solo con F11"
                      />
                      {textoError('cantidadMayoreo')}
                    </label>
                    <div className="campo" title={tasaBp > 0 ? 'Sin el impuesto incluido en el precio' : undefined}>
                      <span>Ganancia{tasaBp > 0 ? ' (sin imp.)' : ''}</span>
                      <div
                        className={`ganancia${!ganancia ? ' neutra' : ganancia.perdida ? ' perdida' : ''}`}
                        aria-live="polite"
                      >
                        {!ganancia ? (
                          'Captura el precio de venta'
                        ) : ganancia.perdida ? (
                          <>
                            {ganancia.texto}
                            <span className="ganancia-pct">· vende al costo o por debajo</span>
                          </>
                        ) : ganancia.sinCosto ? (
                          <>
                            {ganancia.texto}
                            <span className="ganancia-pct">· sin costo capturado</span>
                          </>
                        ) : (
                          <>
                            {ganancia.texto}
                            <span className="ganancia-pct">
                              · {modoPct === 'costo' ? `margen ${ganancia.margen}` : `${ganancia.porcentaje} sobre costo`}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </fieldset>
              </section>

              {/* 3. Codigos */}
              <section className="bloque">
                <h3 className="bloque-titulo">
                  <Icono de={Barcode} />
                  Códigos
                </h3>
                <fieldset className="sin-marco" disabled={soloLectura}>
                  <table className="tabla tabla-codigos">
                    <thead>
                      <tr>
                        <th>Código de barras</th>
                        <th>Empaque</th>
                        <th style={{ width: 80 }}>Factor</th>
                        <th style={{ width: 120 }}>Precio propio</th>
                        <th style={{ width: 76 }}>Principal</th>
                        <th style={{ width: 52 }} />
                      </tr>
                    </thead>
                    <tbody>
                      {form.codigos.map((c, i) => (
                        <tr key={c.id ?? `n${i}`}>
                          <td className={claseError(`codigo:${i}`).trim()}>
                            <input
                              data-campo={`codigo:${i}`}
                              value={c.codigo}
                              maxLength={40}
                              placeholder="Escanea o escribe"
                              onChange={(e) => fijarCodigo(i, { codigo: e.target.value })}
                            />
                            {textoError(`codigo:${i}`)}
                          </td>
                          <td>
                            <input
                              value={c.presentacion}
                              placeholder="Pieza / Caja 24"
                              onChange={(e) => fijarCodigo(i, { presentacion: e.target.value })}
                            />
                          </td>
                          <td className={claseError(`factor:${i}`).trim()}>
                            <CampoNumero data-campo={`factor:${i}`} valor={c.factor} onValor={(v) => fijarCodigo(i, { factor: v })} />
                          </td>
                          <td className={claseError(`precioCodigo:${i}`).trim()}>
                            <CampoNumero
                              data-campo={`precioCodigo:${i}`}
                              valor={c.precio}
                              placeholder="auto"
                              onValor={(v) => fijarCodigo(i, { precio: v })}
                            />
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            <input
                              type="radio"
                              name="principal"
                              checked={c.principal}
                              onChange={() => fijarCodigo(i, { principal: true })}
                            />
                          </td>
                          <td>
                            <button
                              type="button"
                              className="btn btn-icono"
                              title="Quitar código"
                              aria-label="Quitar código"
                              onClick={() => fijar('codigos', form.codigos.filter((_, j) => j !== i))}
                            >
                              <Icono de={X} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="fila">
                    <button
                      type="button"
                      className="btn fijo"
                      onClick={() =>
                        fijar('codigos', [
                          ...form.codigos,
                          { codigo: '', presentacion: '', factor: '1', precio: '', principal: form.codigos.length === 0 },
                        ])
                      }
                    >
                      <Icono de={Plus} />
                      Agregar código
                    </button>
                    {/* Ayuda bajo demanda: un span enfocable sirve tambien con el fieldset deshabilitado */}
                    <span className="ayuda-globo fijo">
                      <span className="ayuda-punto" tabIndex={0} aria-label="Ayuda sobre los códigos" aria-describedby="ayuda-codigos">
                        ?
                      </span>
                      <span className="globo" role="tooltip" id="ayuda-codigos">
                        Factor = piezas que descuenta (caja de 24 = 24). Precio propio vacío = factor × precio de venta.
                      </span>
                    </span>
                  </div>
                </fieldset>
              </section>

              {/* 4. Inventario, estado y proveedores */}
              <section className="bloque">
                <h3 className="bloque-titulo">
                  <Icono de={Truck} />
                  Inventario y proveedores
                </h3>
                <fieldset className="sin-marco" disabled={soloLectura}>
                  <div className="fila fila-estado">
                    <label className="check fijo">
                      <input
                        type="checkbox"
                        checked={form.controla && !esPaquete}
                        disabled={esPaquete}
                        onChange={(e) => fijar('controla', e.target.checked)}
                      />
                      Controla inventario
                    </label>
                    <label className="check fijo">
                      <input type="checkbox" checked={form.rapido} onChange={(e) => fijar('rapido', e.target.checked)} />
                      Acceso rápido en caja
                    </label>
                    <label className="check fijo">
                      <input type="checkbox" checked={form.activo} onChange={(e) => fijar('activo', e.target.checked)} />
                      Activo
                    </label>
                  </div>
                  <div className="rejilla-3">
                    <label className={`campo${claseError('minimo')}`}>
                      <span>Inventario mínimo</span>
                      <CampoNumero data-campo="minimo" valor={form.minimo} onValor={(v) => fijar('minimo', v)} placeholder="0" />
                      {textoError('minimo')}
                    </label>
                    {!form.id && !esPaquete && form.controla && puedeAjustar ? (
                      <label className={`campo${claseError('inicial')}`}>
                        <span>Existencia inicial</span>
                        <CampoNumero data-campo="inicial" valor={form.inicial} onValor={(v) => fijar('inicial', v)} placeholder="0" />
                        {textoError('inicial')}
                      </label>
                    ) : (
                      <span />
                    )}
                  </div>
                  <div className="fila fila-proveedores">
                    <span className="etiqueta-proveedores">Proveedores</span>
                    <div className="chips-proveedores">
                      {form.proveedores.length === 0 && <span className="tenue">Sin proveedor asignado</span>}
                      {form.proveedores.map((p) => (
                        <span key={p.proveedorId} className={`chip-proveedor${p.esPrincipal ? ' principal' : ''}`}>
                          <button
                            type="button"
                            className="chip-estrella"
                            title={p.esPrincipal ? 'Proveedor principal' : 'Hacer principal'}
                            aria-label={p.esPrincipal ? `${p.nombre}, proveedor principal` : `Hacer principal a ${p.nombre}`}
                            onClick={() => fijar('proveedores', hacerPrincipal(form.proveedores, p.proveedorId))}
                          >
                            <Icono de={Star} />
                          </button>
                          <span className="chip-proveedor-nombre" title={p.telefono ?? undefined}>
                            {p.nombre}
                          </span>
                          <button
                            type="button"
                            className="chip-quitar"
                            title="Quitar proveedor"
                            aria-label={`Quitar a ${p.nombre}`}
                            onClick={() => fijar('proveedores', quitarProveedor(form.proveedores, p.proveedorId))}
                          >
                            <Icono de={X} />
                          </button>
                        </span>
                      ))}
                    </div>
                    <button type="button" className="btn fijo" onClick={() => setEligiendoProveedores(true)}>
                      <Icono de={Truck} />
                      Elegir proveedores…
                    </button>
                  </div>
                </fieldset>
              </section>

              {form.id !== undefined && bloqueVariantes}

            </div>

            {verInventario && detalle && (
              <details className="panel plegable" open={verKardex} onToggle={(e) => setVerKardex(e.currentTarget.open)}>
                <summary>
                  <Icono de={verKardex ? ChevronDown : ChevronRight} />
                  Existencia: {formatoCantidad(detalle.inventarioActual)} {unidad?.clave ?? ''}
                  <span className="tenue">· ajuste y kardex</span>
                </summary>
                <div className="seccion">
                  {puedeAjustar && (
                    <div className="fila">
                      <CampoNumero className="fijo" style={{ width: 160 }} valor={nuevaExistencia} onValor={setNuevaExistencia} />
                      <input
                        placeholder="Motivo del ajuste (conteo físico, merma…)"
                        value={notaAjuste}
                        onChange={(e) => setNotaAjuste(e.target.value)}
                      />
                      <button className="btn fijo" onClick={() => void ajustar()}>
                        Ajustar existencia
                      </button>
                    </div>
                  )}
                  {errorAjuste && <div className="mensaje error">{errorAjuste}</div>}
                  <table className="tabla">
                    <thead>
                      <tr>
                        <th>Fecha</th>
                        <th>Movimiento</th>
                        <th className="num">Cantidad</th>
                        <th className="num">Saldo</th>
                        <th>Usuario</th>
                      </tr>
                    </thead>
                    <tbody>
                      {kardex.slice(0, 30).map((k) => (
                        <tr key={k.id}>
                          <td>{formatoFechaHora(k.creadoEn)}</td>
                          <td>
                            {k.tipoMovimiento.replace(/_/g, ' ')}
                            {k.nota && <div className="sub">{k.nota}</div>}
                          </td>
                          <td className={`num ${k.cantidad < 0 ? 'error-texto' : 'ok-texto'}`}>{formatoCantidad(k.cantidad)}</td>
                          <td className="num">{formatoCantidad(k.stockResultante)}</td>
                          <td>{k.usuario}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}
          </>
        )}
        </div>

        {/* Pie fijo: Cancelar cambios y Guardar siempre a la vista, con el error justo encima */}
        {form && catalogos && puedeEditar && (
          <div className="pie-ficha">
            {errorFicha && (
              <div className="mensaje error franja-error" role="alert">
                <span>{errorFicha.mensaje}</span>
                {errorFicha.dueno && (
                  <button type="button" className="btn" onClick={() => void verProducto(errorFicha.dueno!)}>
                    Ver producto
                  </button>
                )}
                {errorFicha.dueno && !errorFicha.dueno.activo && (
                  <button type="button" className="btn" disabled={guardando} onClick={() => void desvincular()}>
                    Desvincular y asignar aquí
                  </button>
                )}
              </div>
            )}
            <div className="pie-botones">
              <button type="button" className="btn" disabled={guardando || (!sucio && form.id !== undefined)} onClick={cancelarCambios}>
                <Icono de={Undo2} />
                Cancelar cambios
              </button>
              <button className="btn btn-ok btn-grande" disabled={guardando} onClick={() => void guardar()}>
                <Icono de={Save} />
                {guardando ? (
                  'Guardando…'
                ) : (
                  <>
                    Guardar <span className="atajo-boton">(Ctrl+Enter)</span>
                  </>
                )}
              </button>
              {form.id !== undefined && detalle?.id === form.id && (
                <div className="acciones-eliminar">
                  {!detalle.activo && (
                    <button className="btn btn-ok" disabled={quitando} onClick={() => void reactivar()}>
                      <Icono de={RotateCcw} />
                      Reactivar producto
                    </button>
                  )}
                  {variantes.length >= 2 ? (
                    <>
                      <button className="btn btn-eliminar" disabled={quitando} onClick={() => void quitar('variante')}>
                        <Icono de={Trash2} />
                        Eliminar esta variante
                      </button>
                      <button
                        className="btn btn-eliminar"
                        disabled={quitando}
                        title={`Elimina el producto con sus ${variantes.length} variantes`}
                        onClick={() => void quitar('familia')}
                      >
                        <Icono de={Trash2} />
                        Eliminar producto completo
                      </button>
                    </>
                  ) : (
                    <button className="btn btn-eliminar" disabled={quitando} onClick={() => void quitar('variante')}>
                      <Icono de={Trash2} />
                      Eliminar producto
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </section>
      {altaDesde !== null && (
        <NuevoDesdeBusquedaModal
          texto={altaDesde}
          onNuevo={nuevoConTexto}
          onVariante={(f) => void varianteDeFamilia(f)}
          onCerrar={() => setAltaDesde(null)}
        />
      )}
      {eligiendoProveedores && form && catalogos && (
        <ProveedoresModal
          catalogo={catalogos.proveedores}
          elegidos={form.proveedores}
          onCerrar={() => setEligiendoProveedores(false)}
          onAceptar={(lista) => {
            setEligiendoProveedores(false);
            // Sin cambios reales no se toca el formulario (ni queda «sin guardar»)
            if (JSON.stringify(lista) !== JSON.stringify(form.proveedores)) fijar('proveedores', lista);
          }}
        />
      )}
      {moviendo && (
        <MoverAFamiliaModal
          producto={moviendo}
          unidadClave={catalogos?.unidades.find((u) => u.id === moviendo.unidadMedidaId)?.clave ?? ''}
          onMovido={(r) => void alMovido(r)}
          onCerrar={() => setMoviendo(null)}
        />
      )}
      {dialogo}
    </div>
  );
}
