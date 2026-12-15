// Nombres de canales IPC compartidos por main y preload.
export const CANAL = {
  appInfo: 'app:info',
  /** main -> renderer: atajo interceptado antes de que Chromium lo procese */
  atajo: 'ui:atajo',

  authLogin: 'auth:login',
  authLogout: 'auth:logout',
  authSesion: 'auth:sesion',
  authCambiarPassword: 'auth:cambiar-password',

  turnoAbrir: 'turnos:abrir',
  turnoResumen: 'turnos:resumen',
  turnoMovimientos: 'turnos:movimientos',
  turnoRegistrarMovimiento: 'turnos:registrar-movimiento',
  turnoCerrar: 'turnos:cerrar',

  productoBuscar: 'productos:buscar',
  productoAccesoRapido: 'productos:acceso-rapido',
  productoListar: 'productos:listar',
  productoObtener: 'productos:obtener',
  productoGuardar: 'productos:guardar',
  productoAjustar: 'productos:ajustar-inventario',
  productoKardex: 'productos:kardex',
  productoCatalogos: 'productos:catalogos',
  productoEntradaCompra: 'productos:entrada-compra',

  ticketObtener: 'tickets:obtener',
  ticketNuevo: 'tickets:nuevo',
  ticketEnEspera: 'tickets:en-espera',
  ticketAgregarCodigo: 'tickets:agregar-codigo',
  ticketAgregarProducto: 'tickets:agregar-producto',
  ticketCambiarCantidad: 'tickets:cambiar-cantidad',
  ticketEstablecerCantidad: 'tickets:establecer-cantidad',
  ticketEliminarLinea: 'tickets:eliminar-linea',
  ticketEspera: 'tickets:poner-en-espera',
  ticketDescartarVacio: 'tickets:descartar-vacio',
  ticketCancelar: 'tickets:cancelar',
  ticketCobrar: 'tickets:cobrar',
  ticketReimprimir: 'tickets:reimprimir',
  ticketUltimoCerrado: 'tickets:ultimo-cerrado',
  ticketUltimaVenta: 'tickets:ultima-venta',
  ticketAlternarMayoreo: 'tickets:alternar-mayoreo',
  ticketAgregarComun: 'tickets:agregar-comun',
  ticketVentasDia: 'tickets:ventas-dia',
  ticketLineasDevolvibles: 'tickets:lineas-devolvibles',
  ticketDevolver: 'tickets:devolver',

  clienteBuscar: 'clientes:buscar',
  clienteGuardar: 'clientes:guardar',
  clienteAbonar: 'clientes:abonar',
  clienteEstadoCuenta: 'clientes:estado-cuenta',

  cajaAbrirCajon: 'caja:abrir-cajon',
  cajaImprimirPrueba: 'caja:imprimir-prueba',

  configObtener: 'config:obtener',
  configGuardar: 'config:guardar',
} as const;
