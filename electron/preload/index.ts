// Puente tipado entre el renderer (sandbox, sin Node) y el proceso main.
// Solo expone funciones concretas: nunca ipcRenderer completo.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { CANAL } from '../canales';
import type { EventoCierre, PosAPI } from '../../src/types/pos';

type Respuesta<T> = { ok: true; data: T } | { ok: false; error: string };

async function invocar<T>(canal: string, ...args: unknown[]): Promise<T> {
  const r = (await ipcRenderer.invoke(canal, ...args)) as Respuesta<T>;
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

const api: PosAPI = {
  app: {
    info: () => invocar(CANAL.appInfo),
  },
  ventana: {
    minimizar: () => invocar(CANAL.ventanaMinimizar),
    alternarPantallaCompleta: () => invocar(CANAL.ventanaAlternarPantalla),
    esPantallaCompleta: () => invocar(CANAL.ventanaEsPantallaCompleta),
    cerrar: () => invocar(CANAL.ventanaCerrar),
  },
  atajos: {
    capturar: (activo) => invocar(CANAL.atajoCapturar, activo),
    suscribir: (callback) => {
      const escucha = (_evento: IpcRendererEvent, atajo: unknown) => {
        if (typeof atajo === 'string') callback(atajo);
      };
      ipcRenderer.on(CANAL.atajo, escucha);
      return () => {
        ipcRenderer.removeListener(CANAL.atajo, escucha);
      };
    },
  },
  auth: {
    login: (usuario, password) => invocar(CANAL.authLogin, usuario, password),
    logout: () => invocar(CANAL.authLogout),
    sesion: () => invocar(CANAL.authSesion),
    cambiarPassword: (actual, nueva) => invocar(CANAL.authCambiarPassword, actual, nueva),
  },
  turnos: {
    abrir: (fondo) => invocar(CANAL.turnoAbrir, fondo),
    resumen: () => invocar(CANAL.turnoResumen),
    movimientos: () => invocar(CANAL.turnoMovimientos),
    registrarMovimiento: (tipo, monto, concepto, proveedorId) =>
      invocar(CANAL.turnoRegistrarMovimiento, tipo, monto, concepto, proveedorId ?? null),
    cerrar: (contado) => invocar(CANAL.turnoCerrar, contado),
    ultimoCerrado: () => invocar(CANAL.turnoUltimoCerrado),
    listarCerrados: (filtro) => invocar(CANAL.turnoListarCerrados, filtro ?? {}),
    detalleCerrado: (turnoId) => invocar(CANAL.turnoDetalleCerrado, turnoId),
    reimprimirCorte: (turnoId) => invocar(CANAL.turnoReimprimirCorte, turnoId),
    imprimirCorte: (turnoId) => invocar(CANAL.turnoImprimirCorte, turnoId),
    prepararCorte: () => invocar(CANAL.turnoPrepararCorte),
    fondoRegistrado: () => invocar(CANAL.turnoFondoRegistrado),
    borradorActivo: (ticketId) => invocar(CANAL.turnoBorradorActivo, ticketId),
    liberarRotacion: (ticketId) => invocar(CANAL.turnoLiberarRotacion, ticketId),
    suscribirRotacion: (callback) => {
      const escucha = (_evento: IpcRendererEvent, datos: unknown) => {
        const d = datos as { estado?: unknown; motivo?: unknown } | null;
        if (!d || (d.estado !== 'aplazada' && d.estado !== 'rotada')) return;
        callback({ estado: d.estado, motivo: typeof d.motivo === 'string' ? d.motivo : null });
      };
      ipcRenderer.on(CANAL.turnoRotacion, escucha);
      return () => {
        ipcRenderer.removeListener(CANAL.turnoRotacion, escucha);
      };
    },
  },
  corte: {
    estado: () => invocar(CANAL.corteEstado),
    configurar: (lider) => invocar(CANAL.corteConfigurar, lider),
  },
  proveedores: {
    opciones: () => invocar(CANAL.proveedorOpciones),
    crearRapido: (nombre) => invocar(CANAL.proveedorCrearRapido, nombre),
    listar: () => invocar(CANAL.proveedorListar),
    guardar: (input) => invocar(CANAL.proveedorGuardar, input),
    pagos: (filtro) => invocar(CANAL.proveedorPagos, filtro),
  },
  catalogosAdmin: {
    listar: (tipo) => invocar(CANAL.catalogoListar, tipo),
    guardar: (tipo, input) => invocar(CANAL.catalogoGuardar, tipo, input),
    activar: (tipo, id, activo) => invocar(CANAL.catalogoActivar, tipo, id, activo),
    eliminar: (tipo, id) => invocar(CANAL.catalogoEliminar, tipo, id),
  },
  promociones: {
    listar: () => invocar(CANAL.promocionListar),
    producto: (productoId) => invocar(CANAL.promocionProducto, productoId),
    guardar: (input) => invocar(CANAL.promocionGuardar, input),
    eliminar: (id) => invocar(CANAL.promocionEliminar, id),
  },
  analitica: {
    productos: (filtro) => invocar(CANAL.analiticaProductos, filtro),
    evolucion: (productoId, desde, hasta, granularidad) => invocar(CANAL.analiticaEvolucion, productoId, desde, hasta, granularidad),
  },
  reportes: {
    finanzas: (desde, hasta, granularidad) => invocar(CANAL.reporteFinanzas, desde, hasta, granularidad),
  },
  productos: {
    buscar: (texto) => invocar(CANAL.productoBuscar, texto),
    accesoRapido: () => invocar(CANAL.productoAccesoRapido),
    listar: (filtros) => invocar(CANAL.productoListar, filtros),
    listarFamilias: (filtros) => invocar(CANAL.productoListarFamilias, filtros),
    crearMarca: (nombre) => invocar(CANAL.productoCrearMarca, nombre),
    crearDepartamento: (nombre) => invocar(CANAL.productoCrearDepartamento, nombre),
    obtener: (id) => invocar(CANAL.productoObtener, id),
    guardar: (input) => invocar(CANAL.productoGuardar, input),
    duenosDeCodigos: (codigos, productoId) => invocar(CANAL.productoDuenosCodigos, codigos, productoId),
    contarBajoStock: () => invocar(CANAL.productoContarBajoStock),
    suscribirCambios: (callback) => {
      const escucha = () => callback();
      ipcRenderer.on(CANAL.productoCambios, escucha);
      return () => {
        ipcRenderer.removeListener(CANAL.productoCambios, escucha);
      };
    },
    ajustarInventario: (id, existencia, nota) => invocar(CANAL.productoAjustar, id, existencia, nota),
    kardex: (id) => invocar(CANAL.productoKardex, id),
    catalogos: () => invocar(CANAL.productoCatalogos),
    entradaCompra: (id, cantidad, costo, nota) => invocar(CANAL.productoEntradaCompra, id, cantidad, costo, nota),
    cambiarPrecios: (id, costo, venta) => invocar(CANAL.productoCambiarPrecios, id, costo, venta),
    eliminarVariante: (id, forzarDesactivar) => invocar(CANAL.productoEliminarVariante, id, forzarDesactivar === true),
    eliminarFamilia: (id, forzarDesactivar) => invocar(CANAL.productoEliminarFamilia, id, forzarDesactivar === true),
    reactivar: (id) => invocar(CANAL.productoReactivar, id),
    familiasDestino: () => invocar(CANAL.productoFamiliasDestino),
    moverAFamilia: (input) => invocar(CANAL.productoMoverAFamilia, input),
    corregirCodigo: (input) => invocar(CANAL.productoCorregirCodigo, input),
  },
  tickets: {
    obtener: (id) => invocar(CANAL.ticketObtener, id),
    enEspera: () => invocar(CANAL.ticketEnEspera),
    nuevo: () => invocar(CANAL.ticketNuevo),
    agregarPorCodigo: (input) => invocar(CANAL.ticketAgregarCodigo, input),
    agregarProducto: (input) => invocar(CANAL.ticketAgregarProducto, input),
    cambiarCantidad: (lineaId, delta) => invocar(CANAL.ticketCambiarCantidad, lineaId, delta),
    establecerCantidad: (lineaId, cantidad) => invocar(CANAL.ticketEstablecerCantidad, lineaId, cantidad),
    eliminarLinea: (lineaId) => invocar(CANAL.ticketEliminarLinea, lineaId),
    ponerEnEspera: (ticketId, alias) => invocar(CANAL.ticketEspera, ticketId, alias),
    descartarVacio: (ticketId) => invocar(CANAL.ticketDescartarVacio, ticketId),
    cancelar: (ticketId, motivo) => invocar(CANAL.ticketCancelar, ticketId, motivo),
    cobrar: (input) => invocar(CANAL.ticketCobrar, input),
    reimprimir: (ticketId) => invocar(CANAL.ticketReimprimir, ticketId),
    ultimoCerrado: () => invocar(CANAL.ticketUltimoCerrado),
    ultimaVenta: () => invocar(CANAL.ticketUltimaVenta),
    alternarMayoreo: (lineaId) => invocar(CANAL.ticketAlternarMayoreo, lineaId),
    agregarComun: (input) => invocar(CANAL.ticketAgregarComun, input),
    ventasDelDia: (filtro) => invocar(CANAL.ticketVentasDia, filtro),
    detalleVenta: (ticketId) => invocar(CANAL.ticketDetalleVenta, ticketId),
    lineasDevolvibles: (ticketId) => invocar(CANAL.ticketLineasDevolvibles, ticketId),
    devolver: (input) => invocar(CANAL.ticketDevolver, input),
  },
  clientes: {
    buscar: (texto) => invocar(CANAL.clienteBuscar, texto),
    guardar: (input) => invocar(CANAL.clienteGuardar, input),
    abonar: (clienteId, monto, metodo, notas) => invocar(CANAL.clienteAbonar, clienteId, monto, metodo, notas),
    estadoCuenta: (clienteId) => invocar(CANAL.clienteEstadoCuenta, clienteId),
  },
  caja: {
    abrirCajon: () => invocar(CANAL.cajaAbrirCajon),
    abrirCajonAlCobrar: (ticketId) => invocar(CANAL.cajaAbrirCajonCobro, ticketId),
    ajustesCajon: () => invocar(CANAL.cajaAjustesCajon),
    guardarAjustesCajon: (ajustes) => invocar(CANAL.cajaGuardarAjustesCajon, ajustes),
    probarCajon: () => invocar(CANAL.cajonProbar),
    puertosSerie: () => invocar(CANAL.cajonPuertos),
  },
  impresoras: {
    listar: () => invocar(CANAL.impresorasListar),
    ajustes: () => invocar(CANAL.impresorasAjustes),
    guardarAjustes: (ajustes) => invocar(CANAL.impresorasGuardarAjustes, ajustes),
    probarTicket: () => invocar(CANAL.impresorasProbarTicket),
  },
  respaldos: {
    crear: () => invocar(CANAL.respaldoCrear),
    listar: () => invocar(CANAL.respaldoListar),
    abrirCarpeta: () => invocar(CANAL.respaldoAbrirCarpeta),
    elegirArchivo: () => invocar(CANAL.respaldoElegirArchivo),
    inspeccionar: (origen) => invocar(CANAL.respaldoInspeccionar, origen),
    restaurar: (origen) => invocar(CANAL.respaldoRestaurar, origen),
  },
  cierre: {
    suscribir: (callback) => {
      const escuchas = (
        [
          [CANAL.cierreIniciado, 'iniciado'],
          [CANAL.cierreProgreso, 'progreso'],
          [CANAL.cierreTerminado, 'terminado'],
        ] as const
      ).map(([canal, tipo]) => {
        const escucha = (_evento: IpcRendererEvent, datos: object) => callback({ tipo, ...datos } as EventoCierre);
        ipcRenderer.on(canal, escucha);
        return () => void ipcRenderer.removeListener(canal, escucha);
      });
      return () => escuchas.forEach((quitar) => quitar());
    },
    pantallaLista: () => invocar(CANAL.cierrePantallaLista),
  },
  config: {
    obtener: () => invocar(CANAL.configObtener),
    guardar: (config) => invocar(CANAL.configGuardar, config),
  },
  sync: {
    resumen: () => invocar(CANAL.syncResumen),
    estado: () => invocar(CANAL.syncEstado),
    guardarConfig: (config) => invocar(CANAL.syncGuardarConfig, config),
    conectar: (password) => invocar(CANAL.syncConectar, password),
    cerrarSesion: () => invocar(CANAL.syncCerrarSesion),
    ahora: () => invocar(CANAL.syncAhora),
    uso: () => invocar(CANAL.syncUso),
    marcarRevisado: (id) => invocar(CANAL.syncMarcarRevisado, id),
    pausarCobro: (abierto) => invocar(CANAL.syncPausarCobro, abierto),
    descartarAviso: () => invocar(CANAL.syncDescartarAviso),
    suscribirDatos: (callback) => {
      const escucha = (_evento: IpcRendererEvent, datos: unknown) => {
        const d = datos as { categorias?: unknown; productosConPrecioNuevo?: unknown } | null;
        if (!d || !Array.isArray(d.categorias)) return;
        callback({
          categorias: d.categorias.filter((c): c is string => typeof c === 'string') as never,
          productosConPrecioNuevo: Array.isArray(d.productosConPrecioNuevo) ? d.productosConPrecioNuevo.filter((n): n is number => typeof n === 'number') : [],
        });
      };
      ipcRenderer.on(CANAL.syncDatosActualizados, escucha);
      return () => {
        ipcRenderer.removeListener(CANAL.syncDatosActualizados, escucha);
      };
    },
  },
};

contextBridge.exposeInMainWorld('posAPI', api);
