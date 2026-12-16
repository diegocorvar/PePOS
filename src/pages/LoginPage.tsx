import { useState } from 'react';
import { Power } from 'lucide-react';
import ControlesVentana from '../components/ControlesVentana';
import Icono from '../components/Icono';
import type { Sesion } from '../types/pos';
import { mensajeError } from '../utils/ui';

interface Props {
  onEntrar: (sesion: Sesion) => void;
}

export default function LoginPage({ onEntrar }: Props) {
  const [usuario, setUsuario] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const entrar = async () => {
    if (ocupado) return;
    setOcupado(true);
    setError(null);
    try {
      onEntrar(await window.posAPI.auth.login(usuario, password));
    } catch (e) {
      setError(mensajeError(e));
      setPassword('');
      setOcupado(false);
    }
  };

  return (
    <div className="login">
      {/* En pantalla completa no hay marco de Windows: desde aqui tambien se puede cerrar */}
      <div className="login-ventana">
        <ControlesVentana />
        <button type="button" className="btn btn-barra" onClick={() => void window.posAPI.ventana.cerrar()}>
          <Icono de={Power} />
          Cerrar PePOS
        </button>
      </div>
      <form
        className="panel"
        onSubmit={(e) => {
          e.preventDefault();
          void entrar();
        }}
      >
        <h2>PePOS · Iniciar sesión</h2>
        <label className="campo">
          <span>Usuario</span>
          <input autoFocus autoComplete="off" value={usuario} onChange={(e) => setUsuario(e.target.value)} />
        </label>
        <label className="campo">
          <span>Contraseña</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <div className="mensaje error">{error}</div>}
        <button className="btn btn-ok btn-grande" type="submit" disabled={ocupado || !usuario}>
          {ocupado ? 'Verificando…' : 'Entrar'}
        </button>
      </form>
    </div>
  );
}
