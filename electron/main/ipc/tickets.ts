import { CANAL } from '../../canales';
import { entero, enteroONulo, manejar, numero, objeto, texto } from './registro';
import {
  agregarArticuloComun,
  alternarMayoreo,
  agregarPorCodigo,
  agregarProducto,
  cambiarCantidad,
  cancelarTicket,
  cobrarTicket,
  descartarVacio,
  eliminarLinea,
  establecerCantidad,
  obtenerTicket,
  ponerEnEspera,
  ticketsEnEspera,
  ultimaVenta,
  nuevoTicket,
  ultimoTicketCerrado,
} from '../../db/repositories/tickets';
import { lineasDevolvibles, registrarDevolucion } from '../../db/repositories/devoluciones';
import { detalleVenta, exigirCobrado, listarVentas } from '../../db/repositories/ventas';
import { contextoVenta, requierePermiso, requiereTurno, requiereUsuario } from '../session';
import { abrirCajon, imprimirTicket } from '../impresion';
import { ajustesCajon } from '../cajon';
import { formatoFolio } from '../../../src/utils/format';
import type { CobroResultado, DevolucionInput, MetodoPago, MetodoReembolso, PagoInput } from '../../../src/types/pos';

export function registrarTickets(): void {
  manejar(CANAL.ticketObtener, (id: unknown) => {
    requiereUsuario();
    return obtenerTicket(entero(id, 'Ticket'));
  });

  manejar(CANAL.ticketEnEspera, () => ticketsEnEspera(contextoVenta().turnoId));

  manejar(CANAL.ticketNuevo, () => nuevoTicket(contextoVenta()));

  manejar(CANAL.ticketAgregarCodigo, (input: unknown) => {
    const i = objeto<Record<string, unknown>>(input, 'Entrada');
    const cantidad = i.cantidad === undefined ? undefined : numero(i.cantidad, 'Cantidad');
    return agregarPorCodigo(enteroONulo(i.ticketId, 'Ticket'), texto(i.codigo, 'Codigo', 60), cantidad, contextoVenta());
  });

  manejar(CANAL.ticketAgregarProducto, (input: unknown) => {
    const i = objeto<Record<string, unknown>>(input, 'Entrada');
    return agregarProducto(
      enteroONulo(i.ticketId, 'Ticket'),
      entero(i.productoId, 'Producto'),
      numero(i.cantidad, 'Cantidad'),
      contextoVenta(),
    );
  });

  manejar(CANAL.ticketCambiarCantidad, (lineaId: unknown, delta: unknown) =>
    cambiarCantidad(entero(lineaId, 'Linea'), numero(delta, 'Delta'), contextoVenta()),
  );

  manejar(CANAL.ticketEstablecerCantidad, (lineaId: unknown, cantidad: unknown) =>
    establecerCantidad(entero(lineaId, 'Linea'), numero(cantidad, 'Cantidad'), contextoVenta()),
  );

  manejar(CANAL.ticketEliminarLinea, (lineaId: unknown) => eliminarLinea(entero(lineaId, 'Linea'), contextoVenta()));

  manejar(CANAL.ticketEspera, (ticketId: unknown, alias: unknown) =>
    ponerEnEspera(entero(ticketId, 'Ticket'), texto(alias, 'Alias', 60), contextoVenta()),
  );

  manejar(CANAL.ticketDescartarVacio, (ticketId: unknown) => descartarVacio(entero(ticketId, 'Ticket'), contextoVenta()));

  manejar(CANAL.ticketCancelar, (ticketId: unknown, motivo: unknown) => {
    const ctx = contextoVenta();
    const u = requierePermiso('ventas.cancelar');
    cancelarTicket(entero(ticketId, 'Ticket'), texto(motivo, 'Motivo', 200), { ...ctx, usuarioId: u.id });
  });

  manejar(CANAL.ticketCobrar, async (input: unknown): Promise<CobroResultado> => {
    const i = objeto<Record<string, unknown>>(input, 'Cobro');
    const pagosEntrada = Array.isArray(i.pagos) ? i.pagos : [];
    if (pagosEntrada.length > 5) throw new Error('Demasiados pagos');
    const pagos: PagoInput[] = pagosEntrada.map((p) => {
      const o = objeto<Record<string, unknown>>(p, 'Pago');
      return {
        metodo: texto(o.metodo, 'Metodo', 20) as MetodoPago,
        montoCentavos: entero(o.montoCentavos, 'Monto'),
        recibidoCentavos: o.recibidoCentavos === undefined || o.recibidoCentavos === null
          ? undefined
          : entero(o.recibidoCentavos, 'Recibido'),
        referencia: o.referencia === undefined || o.referencia === null ? undefined : texto(o.referencia, 'Referencia', 60),
      };
    });

    const r = cobrarTicket(
      { ticketId: entero(i.ticketId, 'Ticket'), pagos, clienteId: enteroONulo(i.clienteId, 'Cliente') },
      contextoVenta(),
    );

    // La venta ya esta confirmada en la BD; cajon e impresion son efectos posteriores.
    // Agrupados por motivo: si cajon e impresora son el mismo equipo, el motivo no se repite
    const fallos = new Map<string, string[]>();
    const intentar = async (que: string, fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (error) {
        const motivo = error instanceof Error ? error.message : String(error);
        fallos.set(motivo, [...(fallos.get(motivo) ?? []), que]);
      }
    };
    // Primero el cajon: el cajero cuenta el cambio mientras sale el ticket
    await intentar('no se abrió el cajón', async () => {
      const cajon = ajustesCajon();
      const conEfectivo = pagos.some((p) => p.metodo === 'efectivo' && p.montoCentavos > 0);
      if (cajon.modelo === 'ninguno' || cajon.aperturaAuto !== 'al_cobrar' || (cajon.soloEfectivo && !conEfectivo)) return;
      await abrirCajon();
    });
    if (i.imprimir === true) await intentar('no se imprimió el ticket', () => imprimirTicket(r.ticketId));
    const aviso = [...fallos].map(([motivo, que]) => `${que.join(' ni ')}: ${motivo}`).join('; ');
    return { ...r, avisoImpresion: aviso ? `Venta ${formatoFolio(r.serie, r.folio)} registrada, pero ${aviso}` : null };
  });

  manejar(CANAL.ticketReimprimir, async (ticketId: unknown) => {
    requiereUsuario();
    const id = entero(ticketId, 'Ticket');
    exigirCobrado(id);
    await imprimirTicket(id);
  });

  manejar(CANAL.ticketUltimoCerrado, () => ultimoTicketCerrado(requiereTurno().id));

  manejar(CANAL.ticketUltimaVenta, () => ultimaVenta(requiereTurno().id));

  manejar(CANAL.ticketAlternarMayoreo, (lineaId: unknown) => alternarMayoreo(entero(lineaId, 'Linea'), contextoVenta()));

  manejar(CANAL.ticketAgregarComun, (input: unknown) => {
    const i = objeto<Record<string, unknown>>(input, 'Entrada');
    return agregarArticuloComun(
      enteroONulo(i.ticketId, 'Ticket'),
      texto(i.descripcion, 'Descripcion', 80),
      entero(i.precioCentavos, 'Precio'),
      numero(i.cantidad, 'Cantidad'),
      contextoVenta(),
    );
  });

  manejar(CANAL.ticketVentasDia, (input: unknown) => {
    requierePermiso('ventas.cobrar');
    const i = objeto<Record<string, unknown>>(input, 'Filtro');
    if (i.alcance === 'turno') return listarVentas({ turnoId: requiereTurno().id });
    if (i.alcance === 'hoy') return listarVentas({ fecha: null });
    const fecha = texto(i.fecha, 'Fecha', 10);
    if (i.alcance !== 'fecha' || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw new Error('Filtro de ventas invalido');
    return listarVentas({ fecha });
  });

  manejar(CANAL.ticketDetalleVenta, (ticketId: unknown) => {
    requierePermiso('ventas.cobrar');
    return detalleVenta(entero(ticketId, 'Ticket'));
  });

  manejar(CANAL.ticketLineasDevolvibles, (ticketId: unknown) => {
    requierePermiso('ventas.cancelar');
    return lineasDevolvibles(entero(ticketId, 'Ticket'));
  });

  // Devolver mercancia mueve dinero e inventario: mismo permiso que cancelar tickets
  manejar(CANAL.ticketDevolver, (input: unknown) => {
    const i = objeto<Record<string, unknown>>(input, 'Devolucion');
    const lineas = Array.isArray(i.lineas) ? i.lineas : [];
    if (lineas.length === 0 || lineas.length > 200) throw new Error('Devolucion sin lineas');
    const datos: DevolucionInput = {
      ticketId: entero(i.ticketId, 'Ticket'),
      metodo: texto(i.metodo, 'Metodo', 20) as MetodoReembolso,
      motivo: texto(i.motivo ?? '', 'Motivo', 200),
      lineas: lineas.map((l) => {
        const o = objeto<Record<string, unknown>>(l, 'Linea');
        return { lineaId: entero(o.lineaId, 'Linea'), cantidad: numero(o.cantidad, 'Cantidad') };
      }),
    };
    const u = requierePermiso('ventas.cancelar');
    return registrarDevolucion(datos, { ...contextoVenta(), usuarioId: u.id });
  });
}
