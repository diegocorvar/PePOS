import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { X } from 'lucide-react';
import Icono from './Icono';
import { quitarToast, suscribirToasts, toastsActuales, type Toast } from '../utils/toasts';

/** El auto-cierre se detiene mientras el cursor esta encima. Nada aqui toma el foco: el escaner sigue escribiendo. */
function Aviso({ toast }: { toast: Toast }) {
  const [encima, setEncima] = useState(false);
  const resta = useRef(toast.duracionMs);
  useEffect(() => {
    if (encima) return;
    const inicio = performance.now();
    const t = window.setTimeout(() => quitarToast(toast.id), resta.current);
    return () => {
      window.clearTimeout(t);
      resta.current = Math.max(1000, resta.current - (performance.now() - inicio));
    };
  }, [encima, toast.id]);

  return (
    <div
      className={`toast ${toast.tipo}`}
      role={toast.tipo === 'error' ? 'alert' : undefined}
      onMouseEnter={() => setEncima(true)}
      onMouseLeave={() => setEncima(false)}
      onMouseDown={(e) => e.preventDefault()}
    >
      <span className="toast-texto">{toast.texto}</span>
      <button type="button" className="toast-cerrar" tabIndex={-1} aria-label="Cerrar aviso" onClick={() => quitarToast(toast.id)}>
        <Icono de={X} tam={15} />
      </button>
    </div>
  );
}

export default function Toasts() {
  const toasts = useSyncExternalStore(suscribirToasts, toastsActuales);
  return (
    <div className="toast-zona global" role="status" aria-live="polite">
      {toasts.map((t) => (
        <Aviso key={t.id} toast={t} />
      ))}
    </div>
  );
}
