import type { ReactNode } from 'react';
import { usarAtajos, type MapaAtajos } from '../utils/atajos';

interface Props {
  titulo: string;
  ayuda?: string;
  angosto?: boolean;
  /** Clase adicional del cuadro (ancho o distribucion propios) */
  clase?: string;
  onCerrar: () => void;
  children: ReactNode;
  pie?: ReactNode;
  /** Atajos propios del modal (ej. F12 en el cobro). Esc cierra, salvo que el modal defina su propio Escape (modales con pasos). */
  atajos?: MapaAtajos;
}

/**
 * Modal ligero: fondo solido semitransparente, sin animaciones. Mientras esta
 * abierto es "bloqueante" en el bus de atajos: las teclas de la pantalla
 * de abajo (F-teclas, flechas, Supr...) quedan desactivadas y Esc lo cierra
 * aunque el foco no este dentro del modal.
 */
export default function Modal({ titulo, ayuda, angosto, clase, onCerrar, children, pie, atajos }: Props) {
  usarAtajos({ Escape: onCerrar, ...atajos }, { nivel: 2, bloquea: true });
  return (
    <div
      className="modal-fondo"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCerrar();
      }}
    >
      <div className={`modal${angosto ? ' angosto' : ''}${clase ? ` ${clase}` : ''}`} role="dialog" aria-modal="true" aria-label={titulo}>
        <div className="modal-cabecera">
          <h2>{titulo}</h2>
          {ayuda && <span className="tenue">{ayuda}</span>}
        </div>
        <div className="modal-cuerpo">{children}</div>
        {pie && <div className="modal-pie">{pie}</div>}
      </div>
    </div>
  );
}
