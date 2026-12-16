import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Barcode,
  ChevronDown,
  ChevronRight,
  CircleDollarSign,
  Layers,
  Package,
  PackagePlus,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import CampoNumero from '../components/CampoNumero';
import { usarConfirmacion } from '../components/ConfirmModal';
import BarraFiltrosProductos, { EstadoFiltros } from '../components/BarraFiltrosProductos';
import Icono from '../components/Icono';
import SelectorCatalogo from '../components/SelectorCatalogo';
import type {
  Catalogos,
  FamiliaListado,
  FiltrosFamilias,
  MovimientoKardex,
  OpcionCatalogo,
  ProductoDetalle,
  ProductoGuardarInput,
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
  textoACantidad,
} from '../utils/format';
import {
  UNIDADES_PRESENTACION,
  UNIDAD_TEXTO_LIBRE,
  construirPresentacion,
  parsearPresentacion,
} from '../utils/presentacion';
import { FILTROS_INICIALES, hayFiltrosActivos, sinFiltros } from '../utils/filtrosProductos';
import { calcularGanancia } from '../utils/ganancia';
import { mensajeError, normalizarBusqueda } from '../utils/ui';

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
  codigos: FilaCodigo[];
  inicial: string;
}

type Enfoque = 'nombre' | 'presentacion' | 'sabor';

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
    codigos: [codigoVacio()],
    inicial: '',
  };
}

function presentacionDesdeDetalle(d: ProductoDetalle): Pick<Formulario, 'presCantidad' | 'presUnidad' | 'presTexto'> {
  const unidad = UNIDADES_PRESENTACION.find((u) => u === d.presentacionUnidad);
  if (d.presentacionCantidad !== null && unidad) {
    return { presCantidad: String(d.presentacionCantidad), presUnidad: unidad, presTexto: '' };
  }
  if (d.presentacion) return { presCantidad: '', presUnidad: UNIDAD_TEXTO_LIBRE, presTexto: d.presentacion };
  return { presCantidad: '', presUnidad: 'pza', presTexto: '' };
}

/** Texto canonico que se guardara ("600 ml", "1.5 L", "Familiar"); null si no hay presentacion */
function presentacionVista(f: Pick<Formulario, 'presCantidad' | 'presUnidad' | 'presTexto'>): string | null {
  if (f.presUnidad === UNIDAD_TEXTO_LIBRE) {
    const t = f.presTexto.trim().replace(/\s+/g, ' ');
    if (t === '') return null;
    const p = parsearPresentacion(t);
    return (p && construirPresentacion(p.cantidad, p.unidad)) ?? t;
  }
  const n = Number(f.presCantidad);
  return f.presCantidad.trim() === '' || !Number.isFinite(n) ? null : construirPresentacion(n, f.presUnidad);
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
  const estructurada = f.presUnidad !== UNIDAD_TEXTO_LIBRE && f.presCantidad.trim() !== '';
  const cantidadPres = estructurada ? Number(f.presCantidad) : null;
  if (estructurada && !(cantidadPres !== null && cantidadPres > 0 && construirPresentacion(cantidadPres, f.presUnidad))) {
    throw new Error('La cantidad de la presentación debe ser un número mayor que 0');
  }
  return {
    id: f.id,
    familiaId: f.familiaId,
    nombre: f.nombre,
    marcaId: f.marca?.id ?? null,
    departamentoId: f.departamento?.id ?? null,
    tipoVenta: f.tipoVenta,
    unidadMedidaId: f.unidadMedidaId,
    controlaInventario: f.controla,
    presentacionCantidad: cantidadPres,
    presentacionUnidad: estructurada ? f.presUnidad : null,
    presentacion: f.presUnidad === UNIDAD_TEXTO_LIBRE ? f.presTexto.trim() || null : null,
    sabor: f.sabor.trim() || null,
    precioCostoCentavos: importe(f.costo, 'Precio de costo'),
    precioVentaCentavos: importe(f.venta, 'Precio de venta', true),
    precioMayoreoCentavos: importe(f.mayoreo, 'Precio de mayoreo'),
    cantidadMayoreo: cantidad(f.cantidadMayoreo, 'Cantidad de mayoreo'),
    inventarioMinimo: cantidad(f.minimo, 'Inventario mínimo'),
    esAccesoRapido: f.rapido,
    activo: f.activo,
    impuestoIds: f.impuestoIds,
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
  const [enfocar, setEnfocar] = useState<Enfoque | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [quitando, setQuitando] = useState(false);

  const refBusqueda = useRef<HTMLInputElement>(null);
  const refNombre = useRef<HTMLInputElement>(null);
  const refPresentacion = useRef<HTMLInputElement>(null);
  const refSabor = useRef<HTMLInputElement>(null);
  const consulta = useRef(0);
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
      setError(mensajeError(e));
      return null;
    }
  }, []);

  // El aviso de eliminar / desactivar / reactivar es un toast temporal
  useEffect(() => {
    if (!aviso) return;
    const t = window.setTimeout(() => setAviso(null), 4000);
    return () => window.clearTimeout(t);
  }, [aviso]);

  useEffect(() => {
    window.posAPI.productos.catalogos().then(setCatalogos).catch((e) => setError(mensajeError(e)));
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => void listar(filtros), 180);
    return () => window.clearTimeout(t);
  }, [filtros, listar]);

  useEffect(() => {
    if (!enfocar) return;
    const el = { nombre: refNombre, presentacion: refPresentacion, sabor: refSabor }[enfocar].current;
    el?.focus();
    el?.select();
    setEnfocar(null);
  }, [enfocar]);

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
          const texto = (n: number) => String(n > 0 ? n : 0);
          setNuevaExistencia((n) => (n === texto(previo.inventarioActual) ? texto(d.inventarioActual) : n));
        })
        .catch(() => undefined); // p. ej. variante eliminada: se conserva lo que habia
    }
    // El foco regresa al ultimo campo que se editaba (al buscador si no habia ninguno)
    window.setTimeout(() => {
      const el = ultimoCampo.current;
      (el?.isConnected ? el : refBusqueda.current)?.focus();
    }, 0);
  }, [activa, listar]);
  /**
   * Pide confirmacion si hay cambios sin guardar. Al cerrar el dialogo el foco vuelve a un campo de texto:
   * al cancelar, al ultimo que se estaba editando; al descartar, a `destino` (o al mismo campo, que sigue
   * montado con los datos nuevos).
   */
  const descartar = async (destino?: () => HTMLElement | null) =>
    !sucio ||
    confirmar({
      titulo: 'Cambios sin guardar',
      mensaje: 'Hay cambios sin guardar en este producto. ¿Descartarlos?',
      confirmar: 'Descartar cambios',
      foco: (ok) => (ok ? destino?.() ?? ultimoCampo.current : ultimoCampo.current),
    });

  const cargar = (f: Formulario) => {
    setForm(f);
    setBase(JSON.stringify(f));
  };

  const abrir = async (id: number, preguntar = true) => {
    if (preguntar && form?.id === id) return;
    if (preguntar && !(await descartar())) return;
    setError(null);
    setInfo(null);
    try {
      const [d, k] = await Promise.all([window.posAPI.productos.obtener(id), window.posAPI.productos.kardex(id)]);
      setDetalle(d);
      setVariantes(d.variantes);
      cargar(desdeDetalle(d));
      setKardex(k);
      setNuevaExistencia(String(d.inventarioActual > 0 ? d.inventarioActual : 0));
      setExpandidas((s) => (s.has(d.familiaId) ? s : new Set(s).add(d.familiaId)));
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  const nuevo = async () => {
    if (!catalogos || !(await descartar(() => refNombre.current))) return;
    setDetalle(null);
    setVariantes([]);
    setKardex([]);
    cargar(formularioVacio(catalogos));
    setError(null);
    setInfo(null);
    setEnfocar('nombre');
  };

  /**
   * Nueva variante a partir de la variante guardada que se esta viendo.
   *  - Sabor: misma presentacion, costos, precios, mayoreo, impuestos y proveedores.
   *  - Presentacion: mismo sabor e impuestos; precios y codigo en blanco.
   */
  const nuevaVariante = async (tipo: 'sabor' | 'presentacion') => {
    if (!detalle || !(await descartar(() => (tipo === 'sabor' ? refSabor : refPresentacion).current))) return;
    const origen = desdeDetalle(detalle);
    const comun: Formulario = {
      ...origen,
      id: undefined,
      familiaId: detalle.familiaId,
      codigos: [codigoVacio()],
      rapido: false,
      activo: true,
      inicial: '',
    };
    cargar(
      tipo === 'sabor'
        ? { ...comun, sabor: '', proveedoresDe: detalle.id }
        : { ...comun, presCantidad: '', presTexto: '', costo: '', venta: '', mayoreo: '', cantidadMayoreo: '', proveedoresDe: undefined },
    );
    setError(null);
    setInfo(null);
    setEnfocar(tipo);
  };

  const guardar = async () => {
    if (!form || guardando) return;
    setError(null);
    setInfo(null);
    let entrada: ProductoGuardarInput;
    try {
      entrada = aEntrada(form);
    } catch (e) {
      setError(mensajeError(e));
      return;
    }
    setGuardando(true);
    try {
      const d = await window.posAPI.productos.guardar(entrada);
      await abrir(d.id, false);
      setInfo(form.id ? 'Cambios guardados' : form.familiaId ? `Variante agregada: ${d.nombreCompleto}` : `Producto creado: ${d.nombreCompleto}`);
      void listar(filtrosActuales.current);
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setGuardando(false);
    }
  };

  const ajustar = async () => {
    if (!detalle) return;
    setError(null);
    setInfo(null);
    try {
      const n = textoACantidad(nuevaExistencia);
      if (n === null) throw new Error('Captura la existencia física contada (número positivo)');
      await window.posAPI.productos.ajustarInventario(detalle.id, n, notaAjuste);
      setNotaAjuste('');
      await abrir(detalle.id, false);
      setInfo('Inventario ajustado');
      void listar(filtrosActuales.current);
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  /** Deja el editor vacio (ya no queda ningun producto que mostrar) */
  const limpiarEditor = () => {
    setForm(null);
    setBase('');
    setDetalle(null);
    setVariantes([]);
    setKardex([]);
  };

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

    setError(null);
    setInfo(null);
    setAviso(null);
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

      setAviso(
        r.resultado === 'desactivado'
          ? `Producto desactivado: ${completo ? productoBase : detalle.nombreCompleto}`
          : completo
            ? `Producto eliminado: ${productoBase}`
            : r.resultado === 'eliminado' && r.familiaEliminada
              ? `Producto eliminado: ${detalle.nombreCompleto}`
              : `Variante eliminada: ${detalle.nombreCompleto}`,
      );
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setQuitando(false);
    }
  };

  const reactivar = async () => {
    if (!detalle || quitando || !(await descartar())) return;
    setError(null);
    setInfo(null);
    setQuitando(true);
    try {
      const d = await window.posAPI.productos.reactivar(detalle.id);
      await abrir(d.id, false);
      void listar(filtrosActuales.current, false);
      setAviso(`Producto reactivado: ${d.nombreCompleto}`);
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setQuitando(false);
    }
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

  // Ganancia sobre el costo, en vivo: "+$4.50 · 33.3% ganancia"
  const ganancia = useMemo(() => {
    if (!form || form.venta.trim() === '') return null;
    const costo = form.costo.trim() === '' ? 0 : pesosACentavos(form.costo);
    const venta = pesosACentavos(form.venta);
    return costo === null ? null : calcularGanancia(costo, venta);
  }, [form]);

  const presVista = form ? presentacionVista(form) : null;
  const nombreVista = form
    ? `${[form.marca?.nombre, form.nombre.trim(), presVista].filter(Boolean).join(' ')}${
        form.sabor.trim() ? ` · ${form.sabor.trim()}` : ''
      }`
    : '';
  const tituloFicha = !form ? '' : form.id ? 'Editar variante' : form.familiaId ? 'Nueva variante' : 'Nuevo producto';
  const esPaquete = form?.tipoVenta === 'paquete';
  const verInventario = detalle !== null && form?.id === detalle.id && detalle.controlaInventario;

  const fijarFiltro = <K extends keyof FiltrosFamilias>(campo: K, valor: FiltrosFamilias[K]) =>
    setFiltros((f) => ({ ...f, [campo]: valor }));
  const hayFiltros = hayFiltrosActivos(filtros);
  const limpiarFiltros = () => setFiltros(sinFiltros);

  const precioCelda = (centavos: number, tipo: TipoVenta, unidadClave: string) =>
    `${formatoMoneda(centavos)}${tipo === 'granel' ? `/${unidadClave}` : ''}`;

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
            placeholder="Buscar por nombre, marca, sabor o código…"
            value={filtros.texto}
            onChange={(e) => fijarFiltro('texto', e.target.value)}
          />
          {puedeEditar && (
            <button className="btn btn-ok fijo" onClick={() => void nuevo()}>
              <Icono de={PackagePlus} />
              Nuevo producto
            </button>
          )}
        </div>
        <BarraFiltrosProductos filtros={filtros} catalogos={catalogos} onFijar={fijarFiltro} />
        {hayFiltros && (
          <EstadoFiltros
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
                      <td className={`num${!paquete && v.inventarioActual <= v.inventarioMinimo ? ' aviso-texto' : ''}`}>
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
                      onMouseDown={() => alternarFamilia(f.familiaId)}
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
                      <td className="num">{paquete ? '—' : formatoCantidad(stock)}</td>
                    </tr>
                    {abierta &&
                      f.variantes.map((v) => (
                        <tr
                          key={v.id}
                          className={`fila-variante${form?.id === v.id ? ' sel' : ''}`}
                          onMouseDown={() => void abrir(v.id)}
                        >
                          <td className={v.activo ? undefined : 'tenue'}>
                            {etiquetaVariante(v.presentacion, v.sabor)}
                            {!v.activo && <span className="insignia inactivo">Inactivo</span>}
                            <div className="sub">{v.codigoPrincipal ?? 'sin código'}</div>
                          </td>
                          <td className="num">{precioCelda(v.precioVentaCentavos, f.tipoVenta, f.unidadClave)}</td>
                          <td className={`num${!paquete && v.inventarioActual <= v.inventarioMinimo ? ' aviso-texto' : ''}`}>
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
      <section className="columna scroll">
        {error && <div className="mensaje error">{error}</div>}
        {info && <div className="mensaje info">{info}</div>}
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

              {/* 1. Identidad: atributos del producto base */}
              <section className="bloque">
                <h3 className="bloque-titulo">
                  <Icono de={Package} />
                  Identidad
                  {variantes.length > 1 && (
                    <span className="bloque-nota">Se aplica a las {variantes.length} variantes</span>
                  )}
                </h3>
                <fieldset className="sin-marco" disabled={soloLectura}>
                  <label className="campo">
                    <span>Nombre del producto base</span>
                    <input
                      ref={refNombre}
                      className="input-nombre"
                      maxLength={160}
                      placeholder="Jugo, Refresco, Galletas…"
                      value={form.nombre}
                      onChange={(e) => fijar('nombre', e.target.value)}
                    />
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
                    <label className="campo">
                      <span>Unidad</span>
                      <select value={form.unidadMedidaId} onChange={(e) => fijar('unidadMedidaId', Number(e.target.value))}>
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

              {/* 2. Variantes: presentacion + sabor */}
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
                  </div>
                  <div className="rejilla-2">
                    <div className="campo">
                      <span>Presentación</span>
                      <div className="grupo-union">
                        {form.presUnidad === UNIDAD_TEXTO_LIBRE ? (
                          <input
                            ref={refPresentacion}
                            list="sugerencias-presentacion"
                            maxLength={60}
                            placeholder="Familiar, Chico…"
                            aria-label="Presentación (texto libre)"
                            value={form.presTexto}
                            onChange={(e) => fijar('presTexto', e.target.value)}
                          />
                        ) : (
                          <input
                            ref={refPresentacion}
                            type="number"
                            step="any"
                            min="0"
                            className="input-pres-cantidad"
                            placeholder="Ej. 600"
                            aria-label="Cantidad de la presentación"
                            value={form.presCantidad}
                            onChange={(e) => fijar('presCantidad', e.target.value)}
                            onWheel={(e) => e.currentTarget.blur()}
                          />
                        )}
                        <select
                          aria-label="Unidad de la presentación"
                          value={form.presUnidad}
                          onChange={(e) => fijar('presUnidad', e.target.value)}
                        >
                          {UNIDADES_PRESENTACION.map((u) => (
                            <option key={u} value={u}>
                              {u}
                            </option>
                          ))}
                          <option value={UNIDAD_TEXTO_LIBRE}>Texto libre</option>
                        </select>
                      </div>
                      <span className="vista-previa">
                        {presVista ? (
                          <>
                            Se guardará como <strong>{presVista}</strong>
                          </>
                        ) : (
                          'Sin presentación'
                        )}
                      </span>
                    </div>
                    <label className="campo">
                      <span>Sabor</span>
                      <input
                        ref={refSabor}
                        list="sugerencias-sabor"
                        maxLength={120}
                        placeholder="Mango, Guayaba… (opcional)"
                        value={form.sabor}
                        onChange={(e) => fijar('sabor', e.target.value)}
                      />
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

              {/* 3. Precios: el bloque mas importante de la ficha */}
              <section className="bloque-precios">
                <h3 className="bloque-titulo">
                  <Icono de={CircleDollarSign} tono="acento" />
                  Precios de esta variante
                </h3>
                <fieldset className="sin-marco" disabled={soloLectura}>
                  <div className="rejilla-precios">
                    <label className="campo">
                      <span>Precio de costo</span>
                      <div className="campo-precio">
                        <span className="prefijo">$</span>
                        <CampoNumero valor={form.costo} onValor={(v) => fijar('costo', v)} placeholder="0.00" />
                      </div>
                    </label>
                    <label className="campo">
                      <span className="etiqueta-venta">
                        Precio de venta{form.tipoVenta === 'granel' ? ` por ${unidad?.clave ?? ''}` : ''}
                      </span>
                      <div className="campo-precio">
                        <span className="prefijo">$</span>
                        <CampoNumero
                          className="venta"
                          valor={form.venta}
                          onValor={(v) => fijar('venta', v)}
                          placeholder="0.00"
                        />
                      </div>
                    </label>
                    <div className="campo">
                      <span>Ganancia</span>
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
                            <span className="ganancia-pct">· {ganancia.porcentaje} ganancia</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="rejilla-precios">
                    <label className="campo">
                      <span>Precio de mayoreo</span>
                      <div className="campo-precio">
                        <span className="prefijo">$</span>
                        <CampoNumero valor={form.mayoreo} onValor={(v) => fijar('mayoreo', v)} placeholder="0.00" />
                      </div>
                    </label>
                    <label className="campo">
                      <span>A partir de (cantidad)</span>
                      <CampoNumero
                        className="input-cantidad"
                        valor={form.cantidadMayoreo}
                        onValor={(v) => fijar('cantidadMayoreo', v)}
                        placeholder="0 = solo con F11"
                      />
                    </label>
                    <span />
                  </div>
                </fieldset>
              </section>

              {/* 4. Codigos, inventario y estado */}
              <section className="bloque">
                <h3 className="bloque-titulo">
                  <Icono de={Barcode} />
                  Códigos e inventario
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
                          <td>
                            <input
                              value={c.codigo}
                              maxLength={40}
                              placeholder="Escanea o escribe"
                              onChange={(e) => fijarCodigo(i, { codigo: e.target.value })}
                            />
                          </td>
                          <td>
                            <input
                              value={c.presentacion}
                              placeholder="Pieza / Caja 24"
                              onChange={(e) => fijarCodigo(i, { presentacion: e.target.value })}
                            />
                          </td>
                          <td>
                            <CampoNumero valor={c.factor} onValor={(v) => fijarCodigo(i, { factor: v })} />
                          </td>
                          <td>
                            <CampoNumero valor={c.precio} placeholder="auto" onValor={(v) => fijarCodigo(i, { precio: v })} />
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
                    <span className="tenue ayuda">
                      Factor = piezas que descuenta (caja de 24 = 24). Precio propio vacío = factor × precio de venta.
                    </span>
                  </div>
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
                    <label className="campo">
                      <span>Inventario mínimo</span>
                      <CampoNumero valor={form.minimo} onValor={(v) => fijar('minimo', v)} placeholder="0" />
                    </label>
                    {!form.id && !esPaquete && form.controla && puedeAjustar ? (
                      <label className="campo">
                        <span>Existencia inicial</span>
                        <CampoNumero valor={form.inicial} onValor={(v) => fijar('inicial', v)} placeholder="0" />
                      </label>
                    ) : (
                      <span />
                    )}
                  </div>
                </fieldset>
              </section>

              {puedeEditar && (
                <div className="barra-guardar">
                  <button className="btn btn-ok btn-grande" disabled={guardando} onClick={() => void guardar()}>
                    <Icono de={Save} />
                    {guardando ? 'Guardando…' : 'Guardar producto'}
                  </button>
                  {sucio && <span className="insignia pendiente">Cambios sin guardar</span>}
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
              )}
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
      </section>
      <div className="toast-zona" role="status" aria-live="polite">
        {aviso && (
          <div className="toast" onMouseDown={(e) => e.preventDefault()} onClick={() => setAviso(null)}>
            {aviso}
          </div>
        )}
      </div>
      {dialogo}
    </div>
  );
}
