import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import Modal from './Modal';

export interface OpcionesConfirmacion {
  titulo: string;
  mensaje: ReactNode;
  /** Texto del boton principal (Enter). Por defecto "Aceptar". */
  confirmar?: string;
  /** Texto del boton secundario (Esc). Por defecto "Cancelar". */
  cancelar?: string;
  /**
   * Accion destructiva: boton rojo, el foco inicia en Cancelar y Enter no confirma por si solo
   * (un lector de codigos envia Enter).
   */
  peligro?: boolean;
  /**
   * Accion opcional pero no destructiva (p. ej. imprimir): el foco inicia en el boton secundario y Enter
   * solo actua sobre el boton enfocado, pero el boton principal no se pinta de rojo.
   */
  focoEnCancelar?: boolean;
  /**
   * Control que recibe el foco al cerrar, tanto al confirmar (true) como al
   * cancelar (false). Se evalua en ese momento; si devuelve null o el elemento
   * ya no esta en el documento, el foco vuelve al control que lo tenia al abrir.
   */
  foco?: (confirmado: boolean) => HTMLElement | null | undefined;
}

interface Props extends OpcionesConfirmacion {
  onConfirmar: () => void;
  onCancelar: () => void;
}

/**
 * Dialogo de confirmacion propio. Reemplaza a window.confirm: el cuadro nativo
 * de Chromium/Electron en Windows deja la ventana sin foco de teclado y los
 * inputs dejan de responder. Este vive en el DOM, entra a la pila de atajos
 * (nivel modal) y Enter confirma / Esc cancela.
 */
export default function ConfirmModal({
  titulo,
  mensaje,
  confirmar = 'Aceptar',
  cancelar = 'Cancelar',
  peligro = false,
  focoEnCancelar = false,
  onConfirmar,
  onCancelar,
}: Props) {
  const alConfirmar = useRef(onConfirmar);
  alConfirmar.current = onConfirmar;
  const botonCancelar = useRef<HTMLButtonElement>(null);
  const botonConfirmar = useRef<HTMLButtonElement>(null);
  const focoSecundario = peligro || focoEnCancelar;

  // Enter confirma aunque el foco no este en un boton (p. ej. tras hacer clic en el texto).
  // Con el foco en un boton, Enter actua sobre ese boton: asi Tab + Enter sobre "Cancelar" cancela.
  useEffect(() => {
    if (focoSecundario) return;
    const alTeclear = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.repeat) return;
      if ((e.target as HTMLElement | null)?.tagName === 'BUTTON') return;
      e.preventDefault();
      e.stopPropagation();
      alConfirmar.current();
    };
    window.addEventListener('keydown', alTeclear, true);
    return () => window.removeEventListener('keydown', alTeclear, true);
  }, [focoSecundario]);

  // El foco no sale del dialogo con Tab: alterna entre sus dos botones
  const atraparTab = (e: ReactKeyboardEvent) => {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    (document.activeElement === botonConfirmar.current ? botonCancelar : botonConfirmar).current?.focus();
  };

  return (
    <Modal titulo={titulo} angosto onCerrar={onCancelar}>
      <div className="confirmacion" onKeyDown={atraparTab}>
        <div className="confirmacion-mensaje">{mensaje}</div>
        <div className="confirmacion-botones">
          <button ref={botonCancelar} type="button" className="btn" autoFocus={focoSecundario} onClick={onCancelar}>
            <kbd>Esc</kbd>
            {cancelar}
          </button>
          <button
            ref={botonConfirmar}
            type="button"
            className={`btn ${peligro ? 'btn-eliminar' : 'btn-ok'}`}
            autoFocus={!focoSecundario}
            onClick={onConfirmar}
          >
            {!focoSecundario && <kbd>Enter</kbd>}
            {confirmar}
          </button>
        </div>
      </div>
    </Modal>
  );
}

interface Pendiente {
  opciones: OpcionesConfirmacion;
  resolver: (confirmado: boolean) => void;
  previo: HTMLElement | null;
}

/**
 * const { confirmar, dialogo } = usarConfirmacion();
 * if (!(await confirmar({ titulo, mensaje, confirmar: 'Descartar cambios' }))) return;
 * ... y renderizar {dialogo} en el componente.
 */
export function usarConfirmacion(): {
  confirmar: (opciones: OpcionesConfirmacion) => Promise<boolean>;
  dialogo: ReactNode;
} {
  const [pendiente, setPendiente] = useState<Pendiente | null>(null);
  const ref = useRef<Pendiente | null>(null);
  ref.current = pendiente;

  const confirmar = useCallback(
    (opciones: OpcionesConfirmacion) =>
      new Promise<boolean>((resolver) => {
        // Si ya habia una confirmacion abierta, se cancela: nunca quedan promesas colgadas
        ref.current?.resolver(false);
        const activo = document.activeElement;
        setPendiente({ opciones, resolver, previo: activo instanceof HTMLElement ? activo : null });
      }),
    [],
  );

  const cerrar = (valor: boolean) => {
    const p = ref.current;
    if (!p) return;
    ref.current = null;
    setPendiente(null);
    p.resolver(valor);
    // Despues de que React desmonte el dialogo, el foco regresa a un control de texto vivo
    window.setTimeout(() => {
      const destino = p.opciones.foco?.(valor);
      const el = destino?.isConnected ? destino : p.previo?.isConnected ? p.previo : null;
      el?.focus();
    }, 0);
  };

  // Si el componente se desmonta con el dialogo abierto, la promesa se resuelve como cancelada
  useEffect(
    () => () => {
      ref.current?.resolver(false);
    },
    [],
  );

  const dialogo = pendiente ? (
    <ConfirmModal {...pendiente.opciones} onConfirmar={() => cerrar(true)} onCancelar={() => cerrar(false)} />
  ) : null;

  return { confirmar, dialogo };
}
