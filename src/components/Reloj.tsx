import { memo, useEffect, useState } from 'react';
import { formatoReloj } from '../utils/format';

/** Fecha y hora en la barra superior; se actualiza una vez por cada 15 s (sin segundos en pantalla). */
function Reloj() {
  const [ahora, setAhora] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setAhora(new Date()), 15000);
    return () => window.clearInterval(id);
  }, []);
  return <span className="reloj num">{formatoReloj(ahora)}</span>;
}

export default memo(Reloj);
