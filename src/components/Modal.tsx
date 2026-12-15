import type { ReactNode } from 'react';

interface Props {
  titulo: string;
  ayuda?: string;
  angosto?: boolean;
  onCerrar: () => void;
  children: ReactNode;
  pie?: ReactNode;
}

/** Modal ligero: fondo solido semitransparente, sin animaciones. Esc cierra. */
export default function Modal({ titulo, ayuda, angosto, onCerrar, children, pie }: Props) {
  return (
    <div
      className="modal-fondo"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onCerrar();
        }
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCerrar();
      }}
    >
      <div className={`modal${angosto ? ' angosto' : ''}`} role="dialog" aria-modal="true" aria-label={titulo}>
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
