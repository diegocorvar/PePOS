// Controles de la ventana: en pantalla completa no hay marco de Windows, asi que
// minimizar, salir de pantalla completa y cerrar se hacen desde la propia app.
import { app, BrowserWindow } from 'electron';
import { CANAL } from '../../canales';
import { manejar } from './registro';

function ventanaPrincipal(): BrowserWindow | undefined {
  return BrowserWindow.getAllWindows()[0];
}

export function registrarVentana(): void {
  manejar(CANAL.ventanaMinimizar, () => {
    ventanaPrincipal()?.minimize();
  });

  manejar(CANAL.ventanaAlternarPantalla, () => {
    const v = ventanaPrincipal();
    if (!v) return false;
    const completa = !v.isFullScreen();
    v.setFullScreen(completa);
    if (!completa) v.maximize();
    return completa;
  });

  manejar(CANAL.ventanaEsPantallaCompleta, () => ventanaPrincipal()?.isFullScreen() ?? false);

  manejar(CANAL.ventanaCerrar, () => {
    app.quit();
  });
}
