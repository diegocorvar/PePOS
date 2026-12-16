import { CANAL } from '../../canales';
import { entero, manejar, objeto } from './registro';
import { contextoVenta, requierePermiso, requiereUsuario } from '../session';
import { ajustesCajon, guardarAjustesCajon, listarPuertosSerie } from '../cajon';
import { ajustesImpresora, guardarAjustesImpresora, listarImpresoras } from '../impresora';
import { ticketCobrable } from '../../db/repositories/tickets';
import { guardarConfig, obtenerConfig } from '../config';
import { abrirCajon, probarTicket } from '../impresion';

export function registrarCaja(): void {
  manejar(CANAL.cajaAbrirCajon, async () => {
    requierePermiso('caja.abrir_cajon');
    await abrirCajon();
  });

  // Apertura automatica al abrir el cobro: es parte de la venta, basta el permiso para cobrar
  manejar(CANAL.cajaAbrirCajonCobro, async (ticketId: unknown) => {
    const { turnoId } = contextoVenta();
    const id = entero(ticketId, 'Ticket');
    const cajon = ajustesCajon();
    if (cajon.aperturaAuto !== 'f12' || cajon.modelo === 'ninguno' || !ticketCobrable(id, turnoId)) return;
    await abrirCajon();
  });

  manejar(CANAL.cajaAjustesCajon, () => {
    requiereUsuario();
    return ajustesCajon();
  });

  manejar(CANAL.cajaGuardarAjustesCajon, (ajustes: unknown) => {
    requierePermiso('config.editar');
    return guardarAjustesCajon(objeto<Record<string, unknown>>(ajustes, 'Cajon'));
  });

  manejar(CANAL.cajonProbar, () => {
    requierePermiso('config.editar');
    return abrirCajon();
  });

  manejar(CANAL.cajonPuertos, () => {
    requierePermiso('config.editar');
    return listarPuertosSerie();
  });

  manejar(CANAL.impresorasListar, () => {
    requierePermiso('config.editar');
    return listarImpresoras();
  });

  manejar(CANAL.impresorasAjustes, () => {
    requierePermiso('config.editar');
    return ajustesImpresora();
  });

  manejar(CANAL.impresorasGuardarAjustes, (ajustes: unknown) => {
    requierePermiso('config.editar');
    return guardarAjustesImpresora(objeto<Record<string, unknown>>(ajustes, 'Impresora'));
  });

  manejar(CANAL.impresorasProbarTicket, () => {
    requierePermiso('config.editar');
    return probarTicket();
  });

  manejar(CANAL.configObtener, () => {
    requiereUsuario();
    return obtenerConfig();
  });

  manejar(CANAL.configGuardar, (config: unknown) => {
    requierePermiso('config.editar');
    return guardarConfig(config);
  });
}
