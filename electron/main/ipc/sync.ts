import { CANAL } from '../../canales';
import { entero, manejar, objeto, texto } from './registro';
import { requierePermiso, requiereUsuario } from '../session';
import {
  cerrarSesionSync,
  conectarSync,
  consultarUsoSync,
  estadoSync,
  guardarConfiguracionSync,
  marcarConflictoSync,
  pausarSyncPorCobro,
  sincronizarAhoraSync,
  type EntradaConfigSync,
} from '../sync/servicio';
import type { EstadoSync } from '../sync/motor';
import type { ConfigSyncEntrada, EstadoSyncCompleto, ResumenSync } from '../../../src/types/pos';

function resumen(e: EstadoSync): ResumenSync {
  return {
    habilitado: e.habilitado,
    configurado: e.configurado,
    fase: e.fase,
    mensaje: e.mensaje,
    pendientes: e.pendientes,
    conflictos: e.conflictos.filter((c) => !c.esError).length,
    errores: e.errores,
    relojDesfasado: e.relojDesfasado,
    ultimoOk: e.ultimoOk,
  };
}

function completo(e: EstadoSync & { errorConfig?: string | null }): EstadoSyncCompleto {
  return {
    ...resumen(e),
    tieneSesion: e.tieneSesion,
    entorno: e.entorno as 'produccion' | 'staging',
    url: e.url,
    correo: e.correo,
    terminal: e.terminal,
    lista: e.conflictos,
    desfaseSeg: e.desfaseSeg,
    proximoIntentoEnSeg: e.proximoIntentoEnSeg,
    uso: e.uso,
    errorConfig: e.errorConfig ?? null,
  };
}

export function registrarSync(): void {
  // El indicador lo ve cualquier usuario con sesion; nada de URLs, correos ni llaves
  manejar(CANAL.syncResumen, () => {
    requiereUsuario();
    return resumen(estadoSync());
  });

  manejar(CANAL.syncEstado, () => {
    requierePermiso('config.editar');
    return completo(estadoSync());
  });

  manejar(CANAL.syncGuardarConfig, (entrada: unknown) => {
    requierePermiso('config.editar');
    const e = objeto<Record<string, unknown>>(entrada, 'Configuracion');
    const nueva: ConfigSyncEntrada = {
      habilitado: e.habilitado === true,
      entorno: e.entorno === 'staging' ? 'staging' : 'produccion',
      url: texto(e.url ?? '', 'URL', 200),
      publishableKey: texto(e.publishableKey ?? '', 'Llave publica', 600),
      correo: texto(e.correo ?? '', 'Correo', 200),
    };
    guardarConfiguracionSync(nueva as EntradaConfigSync);
    return completo(estadoSync());
  });

  manejar(CANAL.syncConectar, async (password: unknown) => {
    requierePermiso('config.editar');
    await conectarSync(texto(password, 'Contraseña', 200));
    return completo(estadoSync());
  });

  manejar(CANAL.syncCerrarSesion, () => {
    requierePermiso('config.editar');
    cerrarSesionSync();
    return completo(estadoSync());
  });

  manejar(CANAL.syncAhora, async () => {
    requierePermiso('config.editar');
    await sincronizarAhoraSync();
    return completo(estadoSync());
  });

  manejar(CANAL.syncUso, () => {
    requierePermiso('config.editar');
    return consultarUsoSync();
  });

  manejar(CANAL.syncMarcarRevisado, (id: unknown) => {
    requierePermiso('config.editar');
    marcarConflictoSync(entero(id, 'Conflicto'));
    return completo(estadoSync());
  });

  manejar(CANAL.syncPausarCobro, (abierto: unknown) => {
    requiereUsuario();
    pausarSyncPorCobro(abierto === true);
  });
}
