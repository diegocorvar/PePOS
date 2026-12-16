import { CANAL } from '../../canales';
import { manejar } from './registro';
import { requierePermiso } from '../session';
import { abrirCarpetaRespaldos, crearRespaldo, listarRespaldos } from '../backups';

export function registrarRespaldos(): void {
  manejar(CANAL.respaldoCrear, () => {
    requierePermiso('config.editar');
    return crearRespaldo();
  });

  manejar(CANAL.respaldoListar, () => {
    requierePermiso('config.editar');
    return listarRespaldos();
  });

  manejar(CANAL.respaldoAbrirCarpeta, () => {
    requierePermiso('config.editar');
    return abrirCarpetaRespaldos();
  });
}
