// Mientras el grabador de atajos escucha (Configuracion), before-input-event no
// intercepta nada: cada tecla llega tal cual al renderer, que la valida.
let capturando = false;

export function fijarCaptura(activa: boolean): void {
  capturando = activa;
}

export function enCaptura(): boolean {
  return capturando;
}
