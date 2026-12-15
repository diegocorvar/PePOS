import { app } from 'electron';
import { CANAL } from '../../canales';
import { manejar, texto } from './registro';
import { autenticar, cambiarPassword, permisosDe } from '../../db/repositories/usuarios';
import { cerrarSesion, iniciarSesion, requiereUsuario, sesionActual } from '../session';
import { rutaBaseDatos } from '../../db/connection';
import type { InfoApp } from '../../../src/types/pos';

export function registrarAuth(): void {
  manejar(CANAL.appInfo, (): InfoApp => ({
    version: app.getVersion(),
    rutaBaseDatos: rutaBaseDatos(),
    desarrollo: !app.isPackaged,
  }));

  manejar(CANAL.authLogin, (usuario: unknown, password: unknown) => {
    const u = autenticar(texto(usuario, 'Usuario', 60), texto(password, 'Contraseña', 200));
    return iniciarSesion(u, permisosDe(u.id));
  });

  manejar(CANAL.authLogout, () => {
    cerrarSesion();
  });

  manejar(CANAL.authSesion, () => sesionActual());

  manejar(CANAL.authCambiarPassword, (actual: unknown, nueva: unknown) => {
    const u = requiereUsuario();
    cambiarPassword(u.id, texto(actual, 'Contraseña actual', 200), texto(nueva, 'Nueva contraseña', 200));
  });
}
