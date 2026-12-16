// Controles de la ventana: no tiene marco de Windows, asi que minimizar,
// salir de pantalla completa y cerrar se hacen desde la propia app.
import { BrowserWindow } from 'electron';
import { CANAL } from '../../canales';
import { fijarCaptura } from '../captura';
import { iniciarCierreConRespaldo, pantallaDeCierrePintada } from '../cierre';
import { esPantallaCompleta, fijarPantallaCompleta } from '../pantalla';
import { requierePermiso } from '../session';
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
    return fijarPantallaCompleta(v, !esPantallaCompleta());
  });

  manejar(CANAL.ventanaEsPantallaCompleta, () => esPantallaCompleta());

  manejar(CANAL.atajoCapturar, (activo: unknown) => {
    requierePermiso('config.editar');
    fijarCaptura(activo === true);
  });

  manejar(CANAL.ventanaCerrar, () => {
    iniciarCierreConRespaldo();
  });

  manejar(CANAL.cierrePantallaLista, () => {
    pantallaDeCierrePintada();
  });
}
