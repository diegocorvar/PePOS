import { CANAL } from '../../canales';
import { manejar, texto } from './registro';
import { requierePermiso } from '../session';
import {
  abrirCarpetaRespaldos,
  crearRespaldo,
  elegirArchivoRespaldo,
  inspeccionarRespaldo,
  listarRespaldos,
  restaurarRespaldo,
} from '../backups';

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

  manejar(CANAL.respaldoElegirArchivo, () => {
    requierePermiso('config.editar');
    return elegirArchivoRespaldo();
  });

  manejar(CANAL.respaldoInspeccionar, (origen: unknown) => {
    requierePermiso('config.editar');
    return inspeccionarRespaldo(texto(origen, 'Respaldo', 1000));
  });

  manejar(CANAL.respaldoRestaurar, (origen: unknown) => {
    requierePermiso('config.editar');
    return restaurarRespaldo(texto(origen, 'Respaldo', 1000));
  });
}
