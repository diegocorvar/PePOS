import { CANAL } from '../../canales';
import { manejar } from './registro';
import { requierePermiso, requiereUsuario } from '../session';
import { guardarConfig, obtenerConfig } from '../config';
import { abrirCajon, imprimirPrueba } from '../impresion';

export function registrarCaja(): void {
  manejar(CANAL.cajaAbrirCajon, async () => {
    requierePermiso('caja.abrir_cajon');
    await abrirCajon();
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
