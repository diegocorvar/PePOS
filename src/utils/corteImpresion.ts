/** Subconjunto de OpcionesConfirmacion (ConfirmModal.tsx) sin React, para poder probarlo y usarlo fuera del renderer. */
export interface PreguntaConfirmacion {
  titulo: string;
  mensaje: string;
  confirmar: string;
  cancelar: string;
  focoEnCancelar: boolean;
  peligro?: boolean;
}

/**
 * Pregunta que aparece despues de guardar un corte. El corte ya quedo en la base antes de preguntar:
 * imprimir es opcional y nunca lo revierte. El foco inicia en «No imprimir», Enter solo actua sobre el
 * boton enfocado y Escape cierra sin imprimir (un lector o un Enter de mas no gasta papel).
 */
export const PREGUNTA_IMPRIMIR_CORTE: Readonly<PreguntaConfirmacion> = Object.freeze({
  titulo: 'Corte guardado',
  mensaje: 'Corte guardado. ¿Deseas imprimir el ticket de este corte?',
  confirmar: 'Imprimir',
  cancelar: 'No imprimir',
  focoEnCancelar: true,
});

export type ResultadoImpresionCorte =
  | { impreso: false; error: null }
  | { impreso: true; error: null }
  | { impreso: false; error: string };

/**
 * Pregunta y, solo si la respuesta es «Imprimir», manda el ticket. Un fallo de la impresora se
 * devuelve como mensaje: el corte sigue guardado y se puede reimprimir desde el historial.
 */
export async function preguntarImprimirCorte(
  preguntar: (opciones: PreguntaConfirmacion) => Promise<boolean>,
  imprimir: () => Promise<void>,
  mensajeError: (e: unknown) => string,
): Promise<ResultadoImpresionCorte> {
  if (!(await preguntar({ ...PREGUNTA_IMPRIMIR_CORTE }))) return { impreso: false, error: null };
  try {
    await imprimir();
    return { impreso: true, error: null };
  } catch (e) {
    return { impreso: false, error: `El corte quedó guardado, pero no se pudo imprimir: ${mensajeError(e)}` };
  }
}
