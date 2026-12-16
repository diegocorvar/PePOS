// El modo grafico imprime desde una ventana oculta: "la ventana de PePOS" ya no es
// simplemente la primera de BrowserWindow.getAllWindows().
import { BrowserWindow } from 'electron';

const auxiliares = new WeakSet<BrowserWindow>();

export function marcarAuxiliar(ventana: BrowserWindow): void {
  auxiliares.add(ventana);
}

export function ventanaPrincipal(): BrowserWindow | undefined {
  return BrowserWindow.getAllWindows().find((v) => !auxiliares.has(v));
}
