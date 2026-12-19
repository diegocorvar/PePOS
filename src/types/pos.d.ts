// =====================================================================
// Tipos compartidos entre main, preload y renderer.
// Convencion: todo importe monetario es un entero en CENTAVOS (sufijo
// "Centavos"); las cantidades de inventario/venta son REAL en unidades base.
// =====================================================================

export type TipoVenta = 'unidad' | 'granel' | 'paquete';
export type MetodoPago = 'efectivo' | 'tarjeta' | 'transferencia' | 'credito';
export type TipoPrecio = 'normal' | 'mayoreo' | 'promocion' | 'manual';
export type TipoMovimientoCaja = 'entrada' | 'salida' | 'pago_proveedor';
export type MetodoAbono = 'efectivo' | 'tarjeta' | 'transferencia';

// ---------------------------------------------------------------------
// Sesion y turnos
// ---------------------------------------------------------------------
export interface Usuario {
  id: number;
  nombreCompleto: string;
  usuario: string;
  rol: string;
}

export interface Caja {
  id: number;
  nombre: string;
}

export interface Turno {
  id: number;
  cajaId: number;
  usuarioAperturaId: number;
  fondoInicialCentavos: number;
  abiertoEn: string;
  estado: 'abierto' | 'cerrado';
}

export interface Sesion {
  usuario: Usuario;
  permisos: string[];
  caja: Caja;
  turno: Turno | null;
}

/** Resumen del turno tras un movimiento; `avisoCajon` = por que no abrio el cajon (el movimiento si quedo) */
export interface ResultadoMovimiento extends ResumenTurno {
  avisoCajon: string | null;
}

export interface ResumenTurno {
  turnoId: number;
  estado: 'abierto' | 'cerrado';
  abiertoEn: string;
  cerradoEn: string | null;
  fondoInicialCentavos: number;
  ventasEfectivoCentavos: number;
  ventasTarjetaCentavos: number;
  ventasTransferenciaCentavos: number;
  ventasValesCentavos: number;
  ventasCreditoCentavos: number;
  abonosEfectivoCentavos: number;
  entradasCentavos: number;
  salidasCentavos: number;
  devolucionesEfectivoCentavos: number;
  efectivoEsperadoCentavos: number;
  efectivoContadoCentavos: number | null;
  diferenciaCentavos: number | null;
  numeroTickets: number;
  totalVentasCentavos: number;
  ticketsEnEspera: number;
  /** Solo si la caja comparte corte con otras (Configuración → Sincronización): detalle del periodo del grupo */
  grupo?: InfoGrupoCorte | null;
}

/** Periodo de un corte compartido: las cajas que entran, quién puso el fondo y el efectivo de cada una. */
export interface InfoGrupoCorte {
  /** Etiqueta de la caja líder (A, B, C...) */
  lider: string;
  cajas: string[];
  /** Inicio del periodo: el corte anterior del grupo (null = sin corte anterior) */
  desde: string | null;
  /** Caja que hizo el corte anterior */
  ultimoCortePor: string | null;
  porCaja: { caja: string; efectivoCentavos: number; ventasCentavos: number; tickets: number }[];
  fondoPor: { caja: string; abiertoEn: string; montoCentavos: number } | null;
  /** Fondos capturados por otra caja en el mismo periodo (dos cajas sin red): no se suman */
  fondosDuplicados: { caja: string; abiertoEn: string; montoCentavos: number }[];
  movimientos: MovimientoCaja[];
}

/** Configuración → Sincronización: a quién sigue esta caja en el corte. */
export interface EstadoCorteGrupo {
  terminal: number;
  etiqueta: string;
  /** Terminal líder que sigue esta caja (null = corte propio) */
  sigueA: number | null;
  sigueAEtiqueta: string | null;
  desde: string | null;
  /** false si la líder elegida ahora sigue a otra (el vínculo no cuenta hasta corregirlo) */
  vinculoVigente: boolean;
  /** Cajas que siguen el corte de esta */
  seguidores: string[];
  /** Etiquetas del grupo al que pertenece (vacío si es independiente) */
  grupo: string[];
  opciones: { terminal: number; etiqueta: string; disponible: boolean; motivo: string | null }[];
}

/** Antes de cerrar un corte compartido: sincroniza y avisa (nunca bloquea). */
export interface PreparacionCorte {
  grupo: boolean;
  avisos: string[];
}

export interface AperturaTurno extends Sesion {
  /** «El fondo ya lo registró B a las 08:05»: el fondo de este turno quedó en 0 */
  avisoFondo: string | null;
}

/** Evento de main: rotación automática del turno por un corte de otra caja del grupo. */
export interface EventoRotacionTurno {
  estado: 'aplazada' | 'rotada';
  motivo: string | null;
}

/** Ultimo corte cerrado de la caja: sirve para sugerir el fondo inicial del turno siguiente. */
export interface UltimoCorte {
  turnoId: number;
  cerradoEn: string;
  usuarioCierreNombre: string | null;
  efectivoEsperadoCentavos: number;
  /** null en turnos historicos migrados que no guardaron el conteo */
  efectivoContadoCentavos: number | null;
  diferenciaCentavos: number | null;
  /** Caja que hizo el corte (solo en cajas que comparten corte) */
  caja?: string | null;
}

/** Fila de la lista "Cortes anteriores". */
export interface CorteListado {
  turnoId: number;
  abiertoEn: string;
  cerradoEn: string;
  usuarioAperturaNombre: string;
  usuarioCierreNombre: string | null;
  efectivoEsperadoCentavos: number;
  efectivoContadoCentavos: number | null;
  diferenciaCentavos: number | null;
  numeroTickets: number;
  /** Suma de todos los metodos de pago cobrados en el turno */
  totalVentasCentavos: number;
  /** Caja que hizo el corte (solo en cajas que comparten corte) */
  caja?: string | null;
}

export type OrdenCortes = 'reciente' | 'antiguo' | 'ventas' | 'diferencia';

/** Filtros del historial de cortes. Fechas 'YYYY-MM-DD' (por fecha de cierre, ambas incluidas). */
export interface FiltroCortes {
  desde?: string | null;
  hasta?: string | null;
  /** 'diferencia' deja solo los cortes con faltante o sobrante, de mayor a menor */
  orden?: OrdenCortes;
  limite?: number;
}

export interface DetalleCorte {
  resumen: ResumenTurno;
  usuarioAperturaNombre: string;
  usuarioCierreNombre: string | null;
  movimientos: MovimientoCaja[];
}

export interface MovimientoCaja {
  id: number;
  tipo: 'entrada' | 'salida' | 'pago_proveedor';
  montoCentavos: number;
  concepto: string;
  creadoEn: string;
  /** Solo en tipo 'pago_proveedor' */
  proveedorId: number | null;
  proveedorNombre: string | null;
  /** Caja que lo registró (solo en cajas que comparten corte) */
  caja?: string | null;
}

export interface Proveedor {
  id: number;
  nombre: string;
  telefono: string | null;
  direccion: string | null;
  activo: boolean;
  /** Suma historica de los pagos hechos desde caja */
  totalPagadoCentavos: number;
  numeroPagos: number;
}

export interface ProveedorInput {
  id?: number;
  nombre: string;
  telefono: string;
  direccion: string;
  activo: boolean;
}

export interface FiltroPagosProveedor {
  /** null = todos los proveedores */
  proveedorId: number | null;
  desde: string | null;
  hasta: string | null;
}

export interface PagoProveedor {
  id: number;
  creadoEn: string;
  turnoId: number;
  proveedorId: number | null;
  proveedorNombre: string | null;
  concepto: string;
  usuarioNombre: string;
  montoCentavos: number;
}

export interface ListadoPagosProveedor {
  filas: PagoProveedor[];
  /** Suma de TODOS los pagos del filtro (aunque `filas` se recorte) */
  totalCentavos: number;
  numeroPagos: number;
}

export type GranularidadReporte = 'hora' | 'dia' | 'mes';

/** Los tres catalogos que se administran juntos en F3 > "Marcas, Deptos. y Proveedores" */
export type TipoCatalogo = 'marca' | 'departamento' | 'proveedor';

export interface EntradaCatalogo {
  id: number;
  nombre: string;
  activo: boolean;
  /** Variantes (SKU) activas vinculadas ("14 productos") */
  productosActivos: number;
  /** Productos vinculados, activos o no: con alguno (o con pagos) no se puede eliminar, solo desactivar */
  productosVinculados: number;
  /** Solo proveedores: pagos registrados desde caja */
  pagos: number;
  /** Solo proveedores */
  telefono: string | null;
  direccion: string | null;
}

export interface EntradaCatalogoInput {
  id?: number;
  nombre: string;
  /** Solo proveedores */
  telefono?: string;
  direccion?: string;
}

export interface FiltroAnalitica {
  desde: string;
  hasta: string;
  /** null = todos los departamentos */
  departamentoId: number | null;
}

export interface FilaAnalitica {
  productoId: number;
  nombre: string;
  /** Unidades base vendidas (kg, l, pzas) */
  unidades: number;
  ingresosCentavos: number;
  gananciaCentavos: number;
  /** null = combo o sin control de inventario; puede ser negativa */
  existencia: number | null;
  /** Se vende por peso o volumen (cantidades con decimales); el granel por pieza no cuenta */
  porPeso: boolean;
}

export interface AnaliticaProductos {
  totales: { unidades: number; ingresosCentavos: number; gananciaCentavos: number; productosVendidos: number };
  /** Top 10 por unidades vendidas */
  masVendidos: FilaAnalitica[];
  /** Top 10 por ganancia en pesos */
  masRentables: FilaAnalitica[];
  /** 10 productos activos con menor rotacion (incluye los de 0 ventas) */
  rezago: FilaAnalitica[];
}

export interface PuntoProducto {
  clave: string;
  unidades: number;
  ingresosCentavos: number;
  gananciaCentavos: number;
}

export interface EvolucionProducto {
  productoId: number;
  nombre: string;
  existencia: number | null;
  porPeso: boolean;
  granularidad: GranularidadReporte;
  /** Solo los puntos con ventas; el renderer rellena con ceros el resto del intervalo */
  puntos: PuntoProducto[];
}


/** Un punto del intervalo: clave 'HH' (hora), 'YYYY-MM-DD' (dia) o 'YYYY-MM' (mes). */
export interface PuntoReporte {
  clave: string;
  ventasCentavos: number;
  gananciaCentavos: number;
  /** Ventas cobradas (sin fiado) + abonos de clientes */
  ingresosCentavos: number;
  proveedoresCentavos: number;
  gastosCentavos: number;
  tickets: number;
}

export interface ReporteFinanzas {
  granularidad: GranularidadReporte;
  puntos: PuntoReporte[];
  totales: Omit<PuntoReporte, 'clave'>;
  metodos: { efectivo: number; tarjeta: number; transferencia: number; vales: number; credito: number };
}

// ---------------------------------------------------------------------
// Productos
// ---------------------------------------------------------------------
/** Producto elegido en el formulario de promociones (F3 > Promociones) */
export interface ProductoPromocion {
  productoId: number;
  nombreCompleto: string;
  codigoPrincipal: string | null;
  unidadClave: string;
  /** KG/LT a granel: cantidades con 3 decimales; si no, piezas enteras */
  porPeso: boolean;
  activo: boolean;
  precioVentaCentavos: number;
  precioCostoCentavos: number;
  precioMayoreoCentavos: number;
  /** 0 = mayoreo solo manual (F11) */
  cantidadMayoreo: number;
  /** Rangos de las demas promociones activas del producto (para avisar traslapes antes de guardar) */
  promociones: { id: number; nombre: string | null; desde: number; hasta: number | null; precioCentavos: number }[];
}

export interface Promocion {
  id: number;
  nombre: string | null;
  productoId: number;
  producto: string;
  codigoPrincipal: string | null;
  unidadClave: string;
  porPeso: boolean;
  productoActivo: boolean;
  desde: number;
  /** null = en adelante */
  hasta: number | null;
  precioCentavos: number;
  precioVentaCentavos: number;
  precioCostoCentavos: number;
}

export interface PromocionInput {
  /** Ausente = alta */
  id?: number;
  nombre: string;
  productoId: number;
  desde: number;
  hasta: number | null;
  precioCentavos: number;
}

export interface ProductoBusqueda {
  productoId: number;
  nombreCompleto: string;
  tipoVenta: TipoVenta;
  unidadClave: string;
  precioVentaCentavos: number;
  stock: number;
  codigoPrincipal: string | null;
  esAccesoRapido: boolean;
}

export interface CodigoProducto {
  id?: number;
  codigoBarras: string;
  descripcionPresentacion: string | null;
  factorConversion: number;
  /** null = factor x precio base */
  precioVentaCentavos: number | null;
  esPrincipal: boolean;
}

/** Opcion de un catalogo editable (marcas, departamentos) */
export interface OpcionCatalogo {
  id: number;
  nombre: string;
}

/** Variante (SKU) de un producto base: presentacion + sabor con precio y existencia propios */
export interface VarianteResumen {
  id: number;
  presentacion: string | null;
  sabor: string | null;
  /** Marca + producto base + presentacion · sabor */
  nombreCompleto: string;
  codigoPrincipal: string | null;
  precioVentaCentavos: number;
  inventarioActual: number;
  inventarioMinimo: number;
  activo: boolean;
}

/** Producto base (familia) con sus variantes, para la lista agrupada de F3 */
export interface FamiliaListado {
  familiaId: number;
  /** Marca + nombre del producto base */
  nombre: string;
  marcaId: number | null;
  marcaNombre: string | null;
  departamentoId: number | null;
  departamentoNombre: string | null;
  /** Proveedores de cualquiera de sus variantes */
  proveedoresIds: number[];
  tipoVenta: TipoVenta;
  unidadClave: string;
  variantes: VarianteResumen[];
}

export type OrdenFamilias = 'nombre' | 'marca' | 'departamento' | 'proveedor' | 'precio' | 'unidad' | 'tipoVenta' | 'existencia';

/** Busqueda + filtros combinables + orden de la lista F3 (null = sin filtrar) */
export interface FiltrosFamilias {
  texto: string;
  marcaId: number | null;
  departamentoId: number | null;
  proveedorId: number | null;
  unidadId: number | null;
  tipoVenta: TipoVenta | null;
  orden: OrdenFamilias;
  descendente: boolean;
  /** false (por defecto) oculta las variantes desactivadas */
  mostrarInactivos: boolean;
  /** F4: solo variantes que controlan inventario con existencia en su minimo (> 0) o por debajo */
  bajoStock?: boolean;
}

/** Resultado de eliminar una variante o un producto base (sin historial se borra; con historial solo se desactiva) */
export type ResultadoEliminar =
  | { resultado: 'eliminado'; familiaEliminada: boolean }
  | { resultado: 'requiere_desactivar'; ventas: number; movimientos: number; combos: number }
  | { resultado: 'desactivado' };

export interface ListadoFamilias {
  familias: FamiliaListado[];
  /** Productos base que cumplen busqueda y filtros (puede ser mayor que lo mostrado: la lista se limita) */
  coinciden: number;
  /** Productos base del catalogo, sin filtros */
  total: number;
}

export interface ProductoDetalle {
  /** Id de la variante (producto vendible) */
  id: number;
  familiaId: number;
  /** Nombre del producto base, ej. 'Jugo' */
  nombre: string;
  /** Marca + producto base + presentacion · sabor */
  nombreCompleto: string;
  marcaId: number | null;
  marca: string | null;
  departamentoId: number | null;
  departamento: string | null;
  /** Texto canonico ("600 ml", "1.5 L") o descripcion libre */
  presentacion: string | null;
  presentacionCantidad: number | null;
  presentacionUnidad: string | null;
  sabor: string | null;
  tipoVenta: TipoVenta;
  unidadMedidaId: number;
  precioCostoCentavos: number;
  precioVentaCentavos: number;
  precioMayoreoCentavos: number;
  cantidadMayoreo: number;
  inventarioActual: number;
  inventarioMinimo: number;
  controlaInventario: boolean;
  esAccesoRapido: boolean;
  activo: boolean;
  impuestoIds: number[];
  /** Proveedores de esta variante, el principal primero */
  proveedores: ProveedorProducto[];
  codigos: CodigoProducto[];
  /** Todas las variantes del mismo producto base, incluida esta */
  variantes: VarianteResumen[];
}

/** Familia candidata para recibir como variante a otro producto */
export interface FamiliaDestino {
  familiaId: number;
  /** Nombre del producto base, sin marca */
  nombre: string;
  marca: string | null;
  departamento: string | null;
  tipoVenta: TipoVenta;
  unidadClave: string;
  permiteDecimales: boolean;
  controlaInventario: boolean;
  activo: boolean;
  variantes: { presentacion: string | null; sabor: string | null; activo: boolean }[];
}

export interface MoverAFamiliaInput {
  productoId: number;
  familiaDestinoId: number;
  presentacionCantidad: number | null;
  presentacionUnidad: string | null;
  presentacionTextoLibre: string | null;
  sabor: string | null;
}

export interface ResultadoMover {
  productoId: number;
  /** El producto movido, ya con los datos y las variantes de la familia destino */
  producto: ProductoDetalle;
  familiaOrigenEliminada: boolean;
}

export interface ProductoGuardarInput {
  /** Variante a editar; sin id se crea una variante nueva */
  id?: number;
  /** Producto base de la variante nueva; sin familia se crea un producto base nuevo */
  familiaId?: number;
  /** Atributos del producto base (se aplican a todas sus variantes) */
  nombre: string;
  marcaId: number | null;
  departamentoId: number | null;
  tipoVenta: TipoVenta;
  unidadMedidaId: number;
  controlaInventario: boolean;
  /** Atributos de la variante */
  /** Presentacion estructurada: cantidad > 0 + unidad estandarizada; el texto canonico ("600 ml") lo arma el repositorio */
  presentacionCantidad: number | null;
  presentacionUnidad: string | null;
  /** Descripcion libre ("Familiar"); solo se usa cuando no hay cantidad */
  presentacion: string | null;
  sabor: string | null;
  precioCostoCentavos: number;
  precioVentaCentavos: number;
  precioMayoreoCentavos: number;
  cantidadMayoreo: number;
  inventarioMinimo: number;
  esAccesoRapido: boolean;
  activo: boolean;
  impuestoIds: number[];
  codigos: CodigoProducto[];
  /** Solo al crear: existencia inicial (se registra en kardex) */
  inventarioInicial?: number;
  /** Solo al crear: copia los proveedores de esta variante (Nuevo Sabor) */
  proveedoresDe?: number;
  /** Proveedores de la variante; sin el campo no se tocan */
  proveedores?: ProveedorAsignado[];
  /** Productos DESHABILITADOS a los que se les retiran los codigos de `codigos` (el cajero lo confirmo) */
  desvincularDe?: number[];
}

export interface ProveedorAsignado {
  proveedorId: number;
  esPrincipal: boolean;
}

export interface ProveedorProducto extends ProveedorAsignado {
  nombre: string;
  telefono: string | null;
  ultimoCostoCentavos: number;
}

/** Proveedor activo para elegir en la ficha */
export interface ProveedorOpcion extends OpcionCatalogo {
  telefono: string | null;
}

/** Producto que ya usa un codigo de barras */
export interface DuenoCodigo {
  codigo: string;
  productoId: number;
  familiaId: number;
  nombreCompleto: string;
  activo: boolean;
}

/** Variante (SKU) en la lista plana de F4 Inventario y en sus modales de captura rapida */
export interface ProductoListado {
  id: number;
  nombreCompleto: string;
  codigoPrincipal: string | null;
  tipoVenta: TipoVenta;
  unidadClave: string;
  /** La unidad de medida admite cantidades fraccionarias (KG, LT) */
  permiteDecimales: boolean;
  controlaInventario: boolean;
  precioCostoCentavos: number;
  precioVentaCentavos: number;
  inventarioActual: number;
  inventarioMinimo: number;
  activo: boolean;
}

export interface ListadoProductos {
  productos: ProductoListado[];
  /** Variantes que cumplen busqueda y filtros (puede ser mayor que lo mostrado: la lista se limita) */
  coinciden: number;
  /** Variantes del catalogo, sin filtros */
  total: number;
}

export interface Catalogos {
  unidades: { id: number; clave: string; nombre: string; permiteDecimales: boolean }[];
  /** `incluidoEnPrecio`: el precio de venta ya trae el impuesto (lo normal); si no, se cobra encima */
  impuestos: { id: number; nombre: string; tasaBp: number; incluidoEnPrecio: boolean }[];
  marcas: OpcionCatalogo[];
  departamentos: OpcionCatalogo[];
  proveedores: ProveedorOpcion[];
}

export interface MovimientoKardex {
  id: number;
  tipoMovimiento: string;
  cantidad: number;
  stockResultante: number;
  nota: string | null;
  ticketId: number | null;
  usuario: string;
  creadoEn: string;
}

// ---------------------------------------------------------------------
// Tickets
// ---------------------------------------------------------------------
export interface LineaTicket {
  id: number;
  productoId: number;
  descripcion: string;
  /** Codigo de barras (el escaneado o el principal); null en articulos comunes */
  codigo: string | null;
  /** Existencia vigente; null si el producto no controla inventario */
  existencia: number | null;
  /** Cantidad en unidades base (ya multiplicada por factor) */
  cantidad: number;
  /** Factor de la presentacion escaneada (1 si no aplica) */
  factor: number;
  presentacion: string | null;
  tipoVenta: TipoVenta;
  unidadClave: string;
  precioUnitarioCentavos: number;
  descuentoCentavos: number;
  tipoPrecio: TipoPrecio;
  /** Importe final de la linea (incluye impuestos no incluidos en precio) */
  importeCentavos: number;
}

export interface TotalesTicket {
  subtotalCentavos: number;
  impuestosCentavos: number;
  totalCentavos: number;
  articulos: number;
}

export interface TicketVista {
  id: number;
  folio: number | null;
  /** Serie de la caja que lo cobro ('A', 'B'...): el folio es consecutivo por serie ('A-94207') */
  serie: string;
  aliasEspera: string | null;
  estado: 'abierto' | 'cerrado' | 'cancelado';
  clienteId: number | null;
  creadoEn: string;
  lineas: LineaTicket[];
  totales: TotalesTicket;
}

export interface TicketEnEspera {
  id: number;
  alias: string | null;
  creadoEn: string;
  lineas: number;
  totalCentavos: number;
}

/** Resumen del ultimo ticket cobrado del turno (panel "Ultima venta"). */
export interface UltimaVenta {
  ticketId: number;
  folio: number;
  serie: string;
  totalCentavos: number;
  /** Lo que entrego el cliente en total (efectivo recibido + otros metodos) */
  pagoConCentavos: number;
  cambioCentavos: number;
}

export interface VentaDia {
  ticketId: number;
  /** null en tickets cancelados antes de cobrarse */
  folio: number | null;
  serie: string;
  estado: 'cerrado' | 'cancelado';
  /** Cobro (o cancelacion), hora local */
  fecha: string;
  totalCentavos: number;
  cliente: string | null;
  metodos: MetodoPago[];
  articulos: number;
  devolucion: 'ninguna' | 'parcial' | 'total';
  devueltoCentavos: number;
  /** Para el buscador: descripciones sin acentos ni mayusculas */
  descripciones: string;
  /** Codigos de barras de los productos vendidos, separados por espacio */
  codigos: string;
}

export type VentasFiltro = { alcance: 'hoy' | 'turno' } | { alcance: 'fecha'; fecha: string };

export interface ListaVentas {
  ventas: VentaDia[];
  /** Hay mas ventas que las devueltas */
  recortada: boolean;
}

export interface LineaDevolvible {
  lineaId: number;
  descripcion: string;
  tipoVenta: TipoVenta;
  unidadClave: string;
  permiteDecimales: boolean;
  cantidadVendida: number;
  cantidadDisponible: number;
  importeCentavos: number;
}

export type MetodoReembolso = 'efectivo' | 'tarjeta' | 'transferencia' | 'credito';

export interface LineaVenta {
  lineaId: number;
  /** Como sale impresa: nombre historico y presentacion del codigo vendido */
  descripcion: string;
  codigo: string | null;
  /** Articulo comun (Ctrl+P) */
  comun: boolean;
  tipoPrecio: TipoPrecio;
  porPeso: boolean;
  unidadClave: string;
  /** Unidades base por presentacion vendida (24 en una caja de 24) */
  factor: number;
  /** En presentaciones, como en el ticket */
  cantidad: number;
  precioCentavos: number;
  descuentoCentavos: number;
  importeCentavos: number;
  /** En unidades base, igual que las devoluciones */
  cantidadDevuelta: number;
  cantidadDisponible: number;
}

export interface DevolucionRegistrada {
  id: number;
  fecha: string;
  usuario: string;
  metodo: MetodoReembolso;
  motivo: string | null;
  totalCentavos: number;
  lineas: { descripcion: string; cantidad: number; porPeso: boolean; montoCentavos: number }[];
}

export interface DetalleVenta {
  ticketId: number;
  /** null en tickets cancelados antes de cobrarse */
  folio: number | null;
  serie: string;
  estado: 'cerrado' | 'cancelado';
  fecha: string;
  turnoId: number;
  cajero: string;
  cliente: string | null;
  motivoCancelacion: string | null;
  lineas: LineaVenta[];
  subtotalCentavos: number;
  /** Ya incluido en los importes */
  descuentoCentavos: number;
  impuestos: { nombre: string; montoCentavos: number }[];
  totalCentavos: number;
  pagos: { metodo: MetodoPago | 'vales'; montoCentavos: number; recibidoCentavos: number | null; referencia: string | null }[];
  cambioCentavos: number;
  devoluciones: DevolucionRegistrada[];
}

export interface DevolucionInput {
  ticketId: number;
  metodo: MetodoReembolso;
  motivo: string;
  lineas: { lineaId: number; cantidad: number }[];
}

export interface DevolucionResultado {
  devolucionId: number;
  reembolsoCentavos: number;
}

export interface ArticuloComunInput {
  ticketId: number | null;
  descripcion: string;
  precioCentavos: number;
  cantidad: number;
}

export type ResultadoAgregar =
  | { tipo: 'agregado'; ticket: TicketVista; lineaId: number }
  | { tipo: 'requiere_granel'; producto: ProductoBusqueda }
  /** `sinCeros` > 1: ignorando ceros a la izquierda coincide con varios codigos; no se adivina */
  | { tipo: 'no_encontrado'; codigo: string; sinCeros?: number }
  /** Sin coincidencia exacta, pero un unico codigo activo difiere solo en ceros a la izquierda */
  | { tipo: 'codigo_similar'; codigo: string; sugerencia: SugerenciaCodigo };

/**
 * Que hace "Agregar y actualizar codigo":
 * - `reemplazar`: lo registrado era la forma truncada (menos ceros): se corrige en el mismo registro,
 *   asi el historial de ventas (codigo_id) y la presentacion no cambian.
 * - `agregar`: lo registrado es la forma completa: lo escaneado se guarda como codigo adicional, sin tocar el original.
 */
export type CorreccionCodigo = 'reemplazar' | 'agregar';

export interface SugerenciaCodigo {
  producto: ProductoBusqueda;
  codigoRegistrado: string;
  /** Presentacion del codigo cuando no es la pieza (factor distinto de 1), p. ej. 'Caja 24 pzas' */
  presentacion: string | null;
  /** Precio de esa presentacion: el propio del codigo o factor x precio del producto */
  precioCentavos: number;
  correccion: CorreccionCodigo;
}

export interface CorregirCodigoInput {
  productoId: number;
  codigoAnterior: string;
  codigoNuevo: string;
}

export interface ResultadoCorregirCodigo {
  correccion: CorreccionCodigo | 'sin_cambios';
  codigo: string;
}

export interface AgregarPorCodigoInput {
  ticketId: number | null;
  codigo: string;
  /**
   * Multiplicador capturado como "3*codigo". Si se omite: 1 presentacion
   * (los productos a granel piden peso/importe en el modal).
   */
  cantidad?: number;
}

export interface AgregarProductoInput {
  ticketId: number | null;
  productoId: number;
  /** Cantidad en unidades base (kg para granel) */
  cantidad: number;
}

export interface PagoInput {
  metodo: MetodoPago;
  montoCentavos: number;
  /** Solo efectivo: lo que entrega el cliente */
  recibidoCentavos?: number;
  referencia?: string;
}

export interface CobroInput {
  ticketId: number;
  pagos: PagoInput[];
  clienteId: number | null;
  /** F1: imprimir el ticket despues de registrar la venta */
  imprimir: boolean;
}

export interface CobroResultado {
  ticketId: number;
  folio: number;
  serie: string;
  totalCentavos: number;
  cambioCentavos: number;
  avisoImpresion: string | null;
}

// ---------------------------------------------------------------------
// Clientes
// ---------------------------------------------------------------------
export interface Cliente {
  id: number;
  nombre: string;
  telefono: string | null;
  direccion: string | null;
  limiteCreditoCentavos: number;
  saldoCentavos: number;
  ultimoPagoEn: string | null;
  activo: boolean;
}

export interface ClienteGuardarInput {
  id?: number;
  nombre: string;
  telefono: string | null;
  direccion: string | null;
  limiteCreditoCentavos: number;
  activo: boolean;
}

export interface MovimientoCuenta {
  fecha: string | null;
  montoCentavos: number;
  tipo: 'saldo_inicial' | 'cargo' | 'abono' | 'devolucion';
  referencia: string;
}

// ---------------------------------------------------------------------
// Configuracion e impresora
// ---------------------------------------------------------------------
export type TipoImpresora = 'ninguna' | 'windows' | 'red' | 'archivo';

/**
 * Impresora que vivia en config.json. Solo se lee para heredarla mientras la tabla
 * `ajustes` no tenga AjustesImpresora / AjustesCajon.
 */
export interface ConfigImpresora {
  tipo: TipoImpresora;
  destino: string;
  anchoPapel: 58 | 80;
  abrirCajonConEfectivo: boolean;
  cortarPapel: boolean;
}

export type ModoImpresion = 'raw' | 'grafico';

export interface AjustesImpresora {
  tipo: TipoImpresora;
  /** windows: nombre de la impresora instalada | red: 192.168.1.50:9100 | archivo: ruta */
  destino: string;
  anchoPapel: 58 | 80;
  columnas: number;
  /** Puntos; solo en modo grafico */
  tamanoFuente: number;
  modo: ModoImpresion;
  /** Solo en modo grafico */
  fuente: (typeof import('../utils/papel').FUENTES_TICKET)[number];
  /** Totales en fuente normal en lugar de doble tamano */
  fuenteNormalTotales: boolean;
  negritas: boolean;
  cortarPapel: boolean;
}

export interface ImpresoraDetectada {
  name: string;
  displayName: string;
  description: string;
  status: number;
  isDefault: boolean;
}

/** 'usb' = a traves de una impresora (la de tickets u otra instalada) */
export type ConexionCajon = 'usb' | 'serie' | 'archivo';

/** Cuando se abre el cajon sin pedirlo: nunca, al abrir el cobro (F12) o al registrar la venta. */
export type AperturaCajon = 'manual' | 'f12' | 'al_cobrar';

export interface AjustesCajon {
  aperturaAuto: AperturaCajon;
  /** Solo en 'al_cobrar': no abrir si la venta no lleva efectivo */
  soloEfectivo: boolean;
  /** Combinacion normalizada ('Ctrl+M', 'F9') o null sin atajo */
  atajo: string | null;
  modelo: import('../utils/cajonModelos').ModeloCajon;
  /** Hex de la secuencia personalizada */
  secuencia: string;
  conexion: ConexionCajon;
  /** Otra impresora instalada para el cajon; '' = la de tickets */
  impresora: string;
  /** Puerto serie, ej. 'COM1' */
  puerto: string;
  /** Archivo de salida (pruebas) */
  archivo: string;
}

export interface ConfigNegocio {
  nombre: string;
  direccion: string;
  telefono: string;
  rfc: string;
  mensajePie: string;
}

export interface ConfigApp {
  negocio: ConfigNegocio;
  impresora: ConfigImpresora;
  /** Requiere reiniciar. Desactivada por defecto (GPU Intel GMA antiguas). */
  aceleracionGpu: boolean;
}

export interface InfoApp {
  version: string;
  rutaBaseDatos: string;
  desarrollo: boolean;
}

// ---------------------------------------------------------------------
// API expuesta por preload en window.posAPI
// ---------------------------------------------------------------------
// ---------------------------------------------------------------------
// Respaldos
// ---------------------------------------------------------------------
export interface Respaldo {
  /** respaldo_DDMMAA.db */
  nombre: string;
  /** 'YYYY-MM-DD' segun el nombre del archivo */
  fecha: string;
  tamanoBytes: number;
}

export interface RespaldoCreado extends Respaldo {
  ruta: string;
}

/** Contenido de un respaldo ya validado, para confirmar antes de restaurarlo */
export interface ResumenRespaldo {
  nombre: string;
  tamanoBytes: number;
  productos: number;
  familias: number;
  /** Tickets cobrados */
  tickets: number;
  /** 'YYYY-MM-DD HH:MM:SS' del ultimo ticket cobrado; null si no hay ventas */
  ultimoTicketFecha: string | null;
}

export interface ListadoRespaldos {
  carpeta: string;
  /** Del mas reciente al mas antiguo */
  archivos: Respaldo[];
}

/** Avisos de main mientras respalda para cerrar */
export type EventoCierre =
  | { tipo: 'iniciado'; archivo: string }
  /** Paginas copiadas; 100 solo cuando el respaldo ya quedo escrito */
  | { tipo: 'progreso'; porcentaje: number }
  | { tipo: 'terminado'; ok: boolean; archivo: string };

// ---------------------------------------------------------------------
// Sincronizacion con la nube (fase 3: solo subida)
// ---------------------------------------------------------------------
export type FaseSync = 'desactivado' | 'sin_sesion' | 'al_dia' | 'sincronizando' | 'sin_red' | 'error' | 'bloqueado';

/** Lo minimo que ve cualquier usuario en el indicador de la barra superior */
export interface ResumenSync {
  habilitado: boolean;
  configurado: boolean;
  fase: FaseSync;
  mensaje: string | null;
  pendientes: number;
  /** Conflictos por revisar que no son errores */
  conflictos: number;
  /** Registros que el servidor rechazo (siguen en la cola) */
  errores: number;
  relojDesfasado: boolean;
  /** 'YYYY-MM-DD HH:MM:SS' local del ultimo envio exitoso */
  ultimoOk: string | null;
  /** 'YYYY-MM-DD HH:MM:SS' local de la ultima bajada de cambios (sync_pull) que se aplico */
  ultimoPull: string | null;
  desfaseSeg: number | null;
  /** Aviso informativo (contadores o folios adelantados tras restaurar un respaldo) hasta que se descarte */
  aviso: string | null;
}

/** Categorias de datos que `sync_pull` pudo cambiar: cada pantalla recarga solo las que le tocan. */
export type CategoriaDatosSync = 'catalogo' | 'existencias' | 'clientes' | 'tickets' | 'caja' | 'ajustes';

export interface DatosActualizadosSync {
  categorias: CategoriaDatosSync[];
  /** Productos cuyo precio de venta cambio en la nube */
  productosConPrecioNuevo: number[];
}

export interface ResumenCicloSync {
  subidos: number;
  recibidos: number;
  conflictos: number;
  /** «Subidos: X · Recibidos: Y · Conflictos: Z» */
  texto: string;
}

export interface UsoNubeInfo {
  dbBytes: number;
  limiteBytes: number;
  porcentaje: number;
  alerta70: boolean;
  consultadoEn: number;
}

export interface ConflictoSyncInfo {
  id: number;
  tabla: string;
  filaId: number | null;
  tipo: string;
  detalle: string | null;
  creadoEn: string;
  esError: boolean;
}

export interface EstadoSyncCompleto extends ResumenSync {
  tieneSesion: boolean;
  entorno: 'produccion' | 'staging';
  url: string;
  correo: string;
  terminal: { terminalId: number; cajaId: number; serie: string } | null;
  lista: ConflictoSyncInfo[];
  proximoIntentoEnSeg: number | null;
  uso: UsoNubeInfo | null;
  /** Cursor `servidor_seq` hasta donde ha bajado esta PC */
  cursorServidor: number;
  ultimoPullCambios: number;
  bajadosTotal: number;
  resumenCiclo: ResumenCicloSync | null;
  recuperando: boolean;
  /** Problema con sync.json (invalido o con una llave de servicio) */
  errorConfig: string | null;
}

export interface ConfigSyncEntrada {
  habilitado: boolean;
  entorno: 'produccion' | 'staging';
  url: string;
  publishableKey: string;
  correo: string;
}

export interface PosAPI {
  app: {
    info(): Promise<InfoApp>;
  };
  ventana: {
    minimizar(): Promise<void>;
    /** Sale de pantalla completa (queda sobre el área de trabajo) o regresa a ella. Devuelve el nuevo estado. */
    alternarPantallaCompleta(): Promise<boolean>;
    esPantallaCompleta(): Promise<boolean>;
    /** Cierra el programa (respalda la base antes de salir) */
    cerrar(): Promise<void>;
  };
  /** Pantalla de respaldo al cerrar */
  cierre: {
    /** Devuelve la funcion de baja */
    suscribir(callback: (evento: EventoCierre) => void): () => void;
    pantallaLista(): Promise<void>;
  };
  atajos: {
    /** Mientras esta activa, main no intercepta teclas: todas llegan al grabador */
    capturar(activo: boolean): Promise<void>;
    /** Atajos que main intercepta (F5, F11, F12, Ctrl+P) y reenvia. Devuelve la funcion de baja. */
    suscribir(callback: (atajo: string) => void): () => void;
  };
  auth: {
    login(usuario: string, password: string): Promise<Sesion>;
    logout(): Promise<void>;
    sesion(): Promise<Sesion | null>;
    cambiarPassword(actual: string, nueva: string): Promise<void>;
  };
  turnos: {
    /** En un corte compartido, si otra caja ya registró el fondo del periodo, este queda en 0 y vuelve `avisoFondo` */
    abrir(fondoInicialCentavos: number): Promise<AperturaTurno>;
    resumen(): Promise<ResumenTurno | null>;
    movimientos(): Promise<MovimientoCaja[]>;
    /** `proveedorId` es obligatorio en 'pago_proveedor' y se ignora en los demas tipos */
    registrarMovimiento(tipo: TipoMovimientoCaja, montoCentavos: number, concepto: string, proveedorId?: number | null): Promise<ResultadoMovimiento>;
    cerrar(efectivoContadoCentavos: number): Promise<ResumenTurno>;
    /** Ultimo turno cerrado de la caja (null si nunca se ha cerrado uno) */
    ultimoCerrado(): Promise<UltimoCorte | null>;
    listarCerrados(filtro?: FiltroCortes): Promise<CorteListado[]>;
    detalleCerrado(turnoId: number): Promise<DetalleCorte>;
    reimprimirCorte(turnoId: number): Promise<void>;
    /** Imprime el corte recién cerrado (el corte ya quedó guardado; un fallo de impresora no lo revierte) */
    imprimirCorte(turnoId: number): Promise<void>;
    /** Antes de cerrar un corte compartido: intenta sincronizar y devuelve avisos (no bloquea) */
    prepararCorte(): Promise<PreparacionCorte>;
    /** Fondo del periodo ya registrado por otra caja del grupo (para avisar antes de abrir turno) */
    fondoRegistrado(): Promise<{ caja: string; abiertoEn: string; montoCentavos: number } | null>;
    /** Ventas informa qué ticket tiene activo (la rotación automática nunca lo toca) */
    borradorActivo(ticketId: number | null): Promise<void>;
    /** Ventas suelta su borrador vacío para que se haga la rotación pendiente */
    liberarRotacion(ticketId: number | null): Promise<EventoRotacionTurno | null>;
    /** Avisos de rotación automática. Devuelve la función de baja. */
    suscribirRotacion(callback: (e: EventoRotacionTurno) => void): () => void;
  };
  corte: {
    /** config.editar */
    estado(): Promise<EstadoCorteGrupo>;
    /** config.editar · `lider` null = corte propio */
    configurar(lider: number | null): Promise<EstadoCorteGrupo>;
  };
  proveedores: {
    /** Proveedores activos, para el buscador modal */
    opciones(): Promise<OpcionCatalogo[]>;
    /** Alta rapida por nombre (devuelve el existente si ya hay uno igual) */
    crearRapido(nombre: string): Promise<OpcionCatalogo>;
    /** Catalogo completo (activos e inactivos) con el total pagado desde caja */
    listar(): Promise<Proveedor[]>;
    guardar(input: ProveedorInput): Promise<Proveedor>;
    pagos(filtro: FiltroPagosProveedor): Promise<ListadoPagosProveedor>;
  };
  catalogosAdmin: {
    /** Todos los registros (activos e inactivos) con sus productos vinculados */
    listar(tipo: TipoCatalogo): Promise<EntradaCatalogo[]>;
    guardar(tipo: TipoCatalogo, input: EntradaCatalogoInput): Promise<EntradaCatalogo>;
    activar(tipo: TipoCatalogo, id: number, activo: boolean): Promise<EntradaCatalogo>;
    /** Solo si no tiene productos ni pagos vinculados */
    eliminar(tipo: TipoCatalogo, id: number): Promise<void>;
  };
  /** Promociones por cantidad (F3 > Promociones). F1 las aplica solo en calcularPrecio. */
  promociones: {
    /** Promociones activas de productos no eliminados, por producto y «desde» */
    listar(): Promise<Promocion[]>;
    /** Datos del producto para el formulario (precios y promociones vigentes); null si no existe o esta eliminado */
    producto(productoId: number): Promise<ProductoPromocion | null>;
    guardar(input: PromocionInput): Promise<Promocion>;
    /** Baja logica (activa = 0): los tickets que la usaron la conservan como referencia */
    eliminar(id: number): Promise<void>;
  };
  analitica: {
    /** KPIs, rankings y rezago de productos de tickets cerrados en el intervalo */
    productos(filtro: FiltroAnalitica): Promise<AnaliticaProductos>;
    /** Serie de ventas de una variante en el intervalo, agrupada por hora, dia o mes */
    evolucion(productoId: number, desde: string, hasta: string, granularidad: GranularidadReporte): Promise<EvolucionProducto>;
  };
  reportes: {
    /** Series y totales de ventas, ganancia, pagos a proveedores y salidas en el intervalo (fechas 'YYYY-MM-DD') */
    finanzas(desde: string, hasta: string, granularidad: GranularidadReporte): Promise<ReporteFinanzas>;
  };
  productos: {
    buscar(texto: string): Promise<ProductoBusqueda[]>;
    accesoRapido(): Promise<ProductoBusqueda[]>;
    /** F4: lista plana de variantes con la misma busqueda, filtros y orden que F3 (coincidencia exacta de codigo primero) */
    listar(filtros: FiltrosFamilias): Promise<ListadoProductos>;
    /** F3: productos base con todas sus variantes */
    listarFamilias(filtros: FiltrosFamilias): Promise<ListadoFamilias>;
    /** Crea la marca (o devuelve la existente con ese nombre) */
    crearMarca(nombre: string): Promise<OpcionCatalogo>;
    /** Crea el departamento (o devuelve el existente con ese nombre) */
    crearDepartamento(nombre: string): Promise<OpcionCatalogo>;
    obtener(id: number): Promise<ProductoDetalle>;
    guardar(input: ProductoGuardarInput): Promise<ProductoDetalle>;
    /** Variantes activas en bajo stock (ver listar con `bajoStock`) */
    contarBajoStock(): Promise<number>;
    /** Algo pudo cambiar existencias o minimos (venta, devolucion, ajuste, ficha): avisa con un pequeno retraso */
    suscribirCambios(callback: () => void): () => void;
    /** Quien usa ya cada codigo, sin contar a `productoId` (permiso productos.editar) */
    duenosDeCodigos(codigos: string[], productoId?: number): Promise<DuenoCodigo[]>;
    ajustarInventario(productoId: number, nuevaExistencia: number, nota: string): Promise<ProductoDetalle>;
    /** Entrada de compra: suma existencia y, si se indica, actualiza el costo */
    entradaCompra(productoId: number, cantidad: number, costoCentavos: number | null, nota: string): Promise<ProductoDetalle>;
    /** Cambia costo y precio de venta de la variante (sin tocar mayoreo ni existencia) */
    cambiarPrecios(productoId: number, costoCentavos: number, ventaCentavos: number): Promise<ProductoDetalle>;
    kardex(productoId: number): Promise<MovimientoKardex[]>;
    catalogos(): Promise<Catalogos>;
    /**
     * Borra la variante si no tiene ventas, kardex ni combos (y su producto base si era la ultima). Con historial
     * responde `requiere_desactivar`; solo con `forzarDesactivar` la desactiva.
     */
    eliminarVariante(productoId: number, forzarDesactivar?: boolean): Promise<ResultadoEliminar>;
    /** Igual que eliminarVariante pero para el producto base con todas sus variantes */
    eliminarFamilia(familiaId: number, forzarDesactivar?: boolean): Promise<ResultadoEliminar>;
    /** Vuelve a activar la variante y su producto base */
    reactivar(productoId: number): Promise<ProductoDetalle>;
    familiasDestino(): Promise<FamiliaDestino[]>;
    /** Convierte el producto en variante de otra familia conservando id, codigos, precios e historial */
    moverAFamilia(input: MoverAFamiliaInput): Promise<ResultadoMover>;
    /** Guarda el codigo escaneado que solo difiere en ceros a la izquierda de uno registrado (permiso productos.editar) */
    corregirCodigo(input: CorregirCodigoInput): Promise<ResultadoCorregirCodigo>;
  };
  tickets: {
    obtener(ticketId: number): Promise<TicketVista>;
    enEspera(): Promise<TicketEnEspera[]>;
    /** Crea un ticket abierto vacio en SQLite y lo devuelve con su id real */
    nuevo(): Promise<TicketVista>;
    agregarPorCodigo(input: AgregarPorCodigoInput): Promise<ResultadoAgregar>;
    agregarProducto(input: AgregarProductoInput): Promise<ResultadoAgregar>;
    /** delta en presentaciones (+1 / -1); la linea se elimina si llega a 0 */
    cambiarCantidad(lineaId: number, delta: number): Promise<TicketVista>;
    establecerCantidad(lineaId: number, cantidad: number): Promise<TicketVista>;
    eliminarLinea(lineaId: number): Promise<TicketVista>;
    ponerEnEspera(ticketId: number, alias: string): Promise<void>;
    /** Borra el ticket si esta abierto y sin lineas */
    descartarVacio(ticketId: number): Promise<void>;
    cancelar(ticketId: number, motivo: string): Promise<void>;
    cobrar(input: CobroInput): Promise<CobroResultado>;
    reimprimir(ticketId: number): Promise<void>;
    ultimoCerrado(): Promise<number | null>;
    ultimaVenta(): Promise<UltimaVenta | null>;
    /** Alterna el precio de mayoreo de la linea (F11) */
    alternarMayoreo(lineaId: number): Promise<TicketVista>;
    agregarComun(input: ArticuloComunInput): Promise<ResultadoAgregar>;
    ventasDelDia(filtro: VentasFiltro): Promise<ListaVentas>;
    detalleVenta(ticketId: number): Promise<DetalleVenta>;
    lineasDevolvibles(ticketId: number): Promise<LineaDevolvible[]>;
    devolver(input: DevolucionInput): Promise<DevolucionResultado>;
  };
  clientes: {
    buscar(texto: string): Promise<Cliente[]>;
    guardar(input: ClienteGuardarInput): Promise<Cliente>;
    abonar(clienteId: number, montoCentavos: number, metodo: MetodoAbono, notas: string): Promise<Cliente>;
    estadoCuenta(clienteId: number): Promise<MovimientoCuenta[]>;
  };
  caja: {
    abrirCajon(): Promise<void>;
    /** Apertura del modo 'f12'; en los demas modos no hace nada */
    abrirCajonAlCobrar(ticketId: number): Promise<void>;
    ajustesCajon(): Promise<AjustesCajon>;
    guardarAjustesCajon(ajustes: AjustesCajon): Promise<AjustesCajon>;
    /** Envia la apertura con los ajustes guardados; devuelve a donde y como se envio */
    probarCajon(): Promise<string>;
    puertosSerie(): Promise<string[]>;
  };
  impresoras: {
    /** Impresoras instaladas en Windows */
    listar(): Promise<ImpresoraDetectada[]>;
    ajustes(): Promise<AjustesImpresora>;
    guardarAjustes(ajustes: AjustesImpresora): Promise<AjustesImpresora>;
    /** Devuelve el texto de exito */
    probarTicket(): Promise<string>;
  };
  respaldos: {
    /** Crea o actualiza el respaldo de hoy y conserva los 7 mas recientes */
    crear(): Promise<RespaldoCreado>;
    listar(): Promise<ListadoRespaldos>;
    abrirCarpeta(): Promise<void>;
    /** Dialogo nativo para un .db externo; null si se cancela */
    elegirArchivo(): Promise<string | null>;
    /** `origen`: nombre de la lista o ruta de elegirArchivo. Valida sin tocar la base activa */
    inspeccionar(origen: string): Promise<ResumenRespaldo>;
    /** Reemplaza la base activa (guardando antes una copia) y reinicia PePOS */
    restaurar(origen: string): Promise<void>;
  };
  config: {
    obtener(): Promise<ConfigApp>;
    guardar(config: ConfigApp): Promise<ConfigApp>;
  };
  sync: {
    /** Cualquier usuario: indicador de la barra superior */
    resumen(): Promise<ResumenSync>;
    /** config.editar */
    estado(): Promise<EstadoSyncCompleto>;
    guardarConfig(config: ConfigSyncEntrada): Promise<EstadoSyncCompleto>;
    /** Inicia sesion con la cuenta de la terminal (la contrasena no se guarda) */
    conectar(password: string): Promise<EstadoSyncCompleto>;
    cerrarSesion(): Promise<EstadoSyncCompleto>;
    ahora(): Promise<EstadoSyncCompleto>;
    /** Consulta el espacio usado en la nube */
    uso(): Promise<UsoNubeInfo | null>;
    marcarRevisado(id: number): Promise<EstadoSyncCompleto>;
    /** El modal de cobro avisa que esta abierto: el motor no compite con la venta */
    pausarCobro(abierto: boolean): Promise<void>;
    /** Descarta el aviso de contadores/folios adelantados */
    descartarAviso(): Promise<EstadoSyncCompleto>;
    /** `sync_pull` cambio datos locales: las pantallas recargan en segundo plano. Devuelve la funcion de baja. */
    suscribirDatos(callback: (datos: DatosActualizadosSync) => void): () => void;
  };
}

declare global {
  interface Window {
    posAPI: PosAPI;
  }
}
