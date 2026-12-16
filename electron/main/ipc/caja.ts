import { CANAL } from '../../canales';
import { entero, manejar, objeto } from './registro';
import { contextoVenta, requierePermiso, requiereUsuario } from '../session';
import { ajustesCajon, guardarAjustesCajon } from '../cajon';
import { ticketCobrable } from '../../db/repositories/tickets';
import { guardarConfig, obtenerConfig } from '../config';
import { abrirCajon, imprimirPrueba } from '../impresion';

export function registrarCaja(): void {
  manejar(CANAL.cajaAbrirCajon, async () => {
    requierePermiso('caja.abrir_cajon');
    await abrirCajon();
  });

  // Apertura automatica al abrir el cobro: es parte de la venta, basta el permiso para cobrar
  manejar(CANAL.cajaAbrirCajonCobro, async (ticketId: unknown) => {
    const { turnoId } = contextoVenta();
    const id = entero(ticketId, 'Ticket');
    if (ajustesCajon().aperturaAuto !== 'f12' || !ticketCobrable(id, turnoId)) return;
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

  manejar(CANAL.cajaImprimirPrueba, async () => {
    requierePermiso('config.editar');
    await imprimirPrueba();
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
