/** Mensaje tras una entrada o salida: si el cajon no abrio, se dice sin dar el movimiento por fallido. */
export function avisoDeMovimiento(registrado: string, fallaCajon: string | null): { tipo: 'info' | 'aviso'; texto: string } {
  return fallaCajon === null
    ? { tipo: 'info', texto: registrado }
    : { tipo: 'aviso', texto: `${registrado}, pero no se abrió el cajón: ${fallaCajon}` };
}
