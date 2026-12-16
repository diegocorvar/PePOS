import { useCallback, useEffect, useState } from 'react';
import CajonAjustes from './CajonAjustes';
import ImpresoraAjustes from './ImpresoraAjustes';
import type { AjustesImpresora, ImpresoraDetectada } from '../../types/pos';
import { mensajeError } from '../../utils/ui';

/** Sub-pestana de Configuracion: las dos tarjetas comparten las impresoras detectadas. */
export default function ImpresoraYCajon() {
  const [ajustes, setAjustes] = useState<AjustesImpresora | null>(null);
  const [impresoras, setImpresoras] = useState<ImpresoraDetectada[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const detectar = useCallback(() => {
    setImpresoras(null);
    setError(null);
    window.posAPI.impresoras
      .listar()
      .then(setImpresoras)
      .catch((e) => {
        setImpresoras([]);
        setError(mensajeError(e));
      });
  }, []);

  useEffect(() => {
    window.posAPI.impresoras
      .ajustes()
      .then(setAjustes)
      .catch((e) => setError(mensajeError(e)));
    detectar();
  }, [detectar]);

  const guardar = async (cambios: Partial<AjustesImpresora>) => {
    if (!ajustes) return;
    setError(null);
    try {
      setAjustes(await window.posAPI.impresoras.guardarAjustes({ ...ajustes, ...cambios }));
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  return (
    <div className="pagina-scroll">
      {error && (
        <div className="mensaje error" role="alert">
          {error}
        </div>
      )}
      {ajustes && (
        <div className="rejilla-dispositivos">
          <ImpresoraAjustes ajustes={ajustes} impresoras={impresoras} onGuardar={guardar} onDetectar={detectar} />
          <CajonAjustes impresora={ajustes} impresoras={impresoras} />
        </div>
      )}
    </div>
  );
}
