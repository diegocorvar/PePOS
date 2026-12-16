import { LogOut, Power } from 'lucide-react';
import Icono from './Icono';
import Modal from './Modal';

interface Props {
  onCerrarSesion: () => void;
  onCancelar: () => void;
}

/** "Salir": cambiar de cajero (cerrar sesion) o cerrar el programa (con respaldo automatico). */
export default function SalirModal({ onCerrarSesion, onCancelar }: Props) {
  return (
    <Modal titulo="Salir" angosto onCerrar={onCancelar}>
      <p className="confirmacion-mensaje">
        Cierra la sesión para cambiar de cajero, o cierra PePOS al terminar el día (se hace un respaldo automático).
      </p>
      <div className="confirmacion-botones salir-botones">
        <button type="button" className="btn" onClick={onCancelar}>
          <kbd>Esc</kbd>
          Cancelar
        </button>
        <button type="button" className="btn btn-peligro" onClick={() => void window.posAPI.ventana.cerrar()}>
          <Icono de={Power} tono="rojo" />
          Cerrar PePOS
        </button>
        <button type="button" className="btn btn-ok" autoFocus onClick={onCerrarSesion}>
          <Icono de={LogOut} />
          Cerrar sesión
        </button>
      </div>
    </Modal>
  );
}
