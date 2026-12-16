// Pantalla completa sin la de Chromium: ventana sin marco del tamaño del monitor.
//
// Con render por software (disableHardwareAcceleration, el caso de la caja), la
// pantalla completa de Electron (fullscreen / setFullScreen) hace que Alt+Tab de
// Windows acumule tarjetas duplicadas de PePOS y que cada Alt+Tab regrese a la
// misma ventana. No volver a usarla.
import { BrowserWindow, screen } from 'electron';

let completa = false;

/** Cubre el monitor (tapa la barra de tareas) o solo el área de trabajo (la deja a la vista). */
function ajustar(ventana: BrowserWindow): void {
  const monitor = screen.getDisplayMatching(ventana.getBounds());
  ventana.setBounds(completa ? monitor.bounds : monitor.workArea);
}

export function esPantallaCompleta(): boolean {
  return completa;
}

export function fijarPantallaCompleta(ventana: BrowserWindow, activar: boolean): boolean {
  completa = activar;
  ajustar(ventana);
  return completa;
}

/** La pantalla completa nativa se reajustaba sola al cambiar resolución o escala; aquí hay que hacerlo. */
export function seguirCambiosDePantalla(ventana: BrowserWindow): void {
  const reajustar = () => {
    // Minimizada, sus medidas no sirven para saber en qué monitor está: se ajusta al restaurar
    if (!ventana.isDestroyed() && !ventana.isMinimized()) ajustar(ventana);
  };
  screen.on('display-metrics-changed', reajustar);
  ventana.on('restore', reajustar);
  ventana.on('closed', () => screen.off('display-metrics-changed', reajustar));
}
