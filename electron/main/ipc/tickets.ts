import { CANAL } from '../../canales';
import { entero, enteroONulo, manejar, numero, objeto, texto } from './registro';
import {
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
  ultimoTicketCerrado,
} from '../../db/repositories/tickets';
import { contextoVenta, requierePermiso, requiereTurno, requiereUsuario } from '../session';
import { obtenerConfig } from '../config';
import { abrirCajon, impresoraConfigurada, imprimirTicket } from '../impresion';
import type { CobroResultado, MetodoPago, PagoInput } from '../../../src/types/pos';

export function registrarTickets(): void {
  manejar(CANAL.ticketObtener, (id: unknown) => {
    requiereUsuario();
    return obtenerTicket(entero(id, 'Ticket'));
  });

  manejar(CANAL.ticketEnEspera, () => ticketsEnEspera(contextoVenta().turnoId));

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

    // La venta ya esta confirmada en la BD; la impresion es un efecto posterior.
    let avisoImpresion: string | null = null;
    const { impresora } = obtenerConfig();
    const conEfectivo = pagos.some((p) => p.metodo === 'efectivo' && p.montoCentavos > 0);
    const conPulso = conEfectivo && impresora.abrirCajonConEfectivo;
    if (impresora.tipo !== 'ninguna' && (impresora.imprimirAutomatico || conPulso)) {
      try {
        if (impresora.imprimirAutomatico) await imprimirTicket(r.ticketId, conPulso);
        else await abrirCajon();
      } catch (error) {
        avisoImpresion = `Venta registrada, pero fallo la impresora: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    return { ...r, avisoImpresion };
  });

  manejar(CANAL.ticketReimprimir, async (ticketId: unknown) => {
    requiereUsuario();
    if (!impresoraConfigurada()) throw new Error('No hay impresora configurada (Ajustes)');
    await imprimirTicket(entero(ticketId, 'Ticket'), false);
  });

  manejar(CANAL.ticketUltimoCerrado, () => ultimoTicketCerrado(requiereTurno().id));
}
