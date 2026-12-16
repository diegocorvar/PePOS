import { useEffect, useState } from 'react';
import { Maximize2, Minimize2, Minus } from 'lucide-react';
import Icono from './Icono';

/** Minimizar y alternar pantalla completa, para consultar Windows sin cerrar el programa. */
export default function ControlesVentana() {
  const [completa, setCompleta] = useState(false);

  useEffect(() => {
    window.posAPI.ventana
      .esPantallaCompleta()
      .then(setCompleta)
      .catch(() => undefined);
  }, []);

  const rotulo = completa ? 'Salir de pantalla completa' : 'Volver a pantalla completa';

  return (
    <span className="controles-ventana">
      <button
        type="button"
        className="btn btn-barra btn-ventana"
        tabIndex={-1}
        title="Minimizar PePOS"
        aria-label="Minimizar PePOS"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => void window.posAPI.ventana.minimizar()}
      >
        <Icono de={Minus} />
      </button>
      <button
        type="button"
        className="btn btn-barra btn-ventana"
        tabIndex={-1}
        title={rotulo}
        aria-label={rotulo}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => void window.posAPI.ventana.alternarPantallaCompleta().then(setCompleta)}
      >
        <Icono de={completa ? Minimize2 : Maximize2} />
      </button>
    </span>
  );
}
