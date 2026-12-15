// Orquesta impresion de tickets/cortes con la configuracion vigente.
// Las fallas de impresora NUNCA revierten una venta: se devuelven como aviso.
import { obtenerConfig } from './config';
import { datosImpresion } from '../db/repositories/tickets';
import { resumenTurno } from '../db/repositories/turnos';
import { sql } from '../db/connection';
import {
  documentoCajon,
  documentoCorte,
  documentoPrueba,
  documentoTicket,
  enviar,
} from '../services/printer';

export function impresoraConfigurada(): boolean {
  return obtenerConfig().impresora.tipo !== 'ninguna';
}

export async function imprimirTicket(ticketId: number, abrirCajon: boolean): Promise<void> {
  const { impresora, negocio } = obtenerConfig();
  if (impresora.tipo === 'ninguna') return;
  await enviar(impresora, documentoTicket(datosImpresion(ticketId), impresora, negocio, abrirCajon));
}

export async function abrirCajon(): Promise<void> {
  const { impresora } = obtenerConfig();
  if (impresora.tipo === 'ninguna') throw new Error('No hay impresora/cajon configurado');
  await enviar(impresora, documentoCajon(impresora));
}

export async function imprimirPrueba(): Promise<void> {
  const { impresora, negocio } = obtenerConfig();
  if (impresora.tipo === 'ninguna') throw new Error('Selecciona un tipo de impresora');
  await enviar(impresora, documentoPrueba(impresora, negocio));
}

export async function imprimirCorte(turnoId: number): Promise<void> {
  const { impresora, negocio } = obtenerConfig();
  if (impresora.tipo === 'ninguna') return;
  const r = resumenTurno(turnoId);
  const cajero = sql(
    'SELECT u.nombre_completo FROM turnos_caja t JOIN usuarios u ON u.id = t.usuario_apertura_id WHERE t.id = ?',
  )
    .pluck()
    .get(turnoId) as string;
  await enviar(
    impresora,
    documentoCorte(
      {
        turnoId,
        cajero,
        abiertoEn: r.abiertoEn,
        cerradoEn: r.cerradoEn,
        numeroTickets: r.numeroTickets,
        filas: [
          ['Fondo inicial', r.fondoInicialCentavos],
          ['Ventas efectivo', r.ventasEfectivoCentavos],
          ['Ventas tarjeta', r.ventasTarjetaCentavos],
          ['Ventas transferencia', r.ventasTransferenciaCentavos],
          ['Ventas credito', r.ventasCreditoCentavos],
          ['Abonos efectivo', r.abonosEfectivoCentavos],
          ['Entradas', r.entradasCentavos],
          ['Salidas', -r.salidasCentavos],
          ['Devoluciones efectivo', -r.devolucionesEfectivoCentavos],
          ['Total ventas', r.totalVentasCentavos],
        ],
        esperadoCentavos: r.efectivoEsperadoCentavos,
        contadoCentavos: r.efectivoContadoCentavos,
        diferenciaCentavos: r.diferenciaCentavos,
      },
      impresora,
      negocio,
    ),
  );
}
