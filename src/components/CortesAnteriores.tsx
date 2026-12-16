import { useCallback, useEffect, useState } from 'react';
import type { CorteListado } from '../types/pos';
import { formatoFechaHora, formatoMoneda } from '../utils/format';
import { mensajeError } from '../utils/ui';
import DetalleCorteModal from './DetalleCorteModal';

interface Props {
  /** Cambia cuando se cierra un turno para volver a consultar la lista. */
  recarga?: number;
}

function claseDiferencia(d: number | null): string {
  if (d === null || d === 0) return '';
  return d < 0 ? 'error-texto' : 'ok-texto';
}

/** Tarjeta "Cortes anteriores": historial compacto y desplazable; al elegir una fila abre el detalle. */
export default function CortesAnteriores({ recarga = 0 }: Props) {
  const [cortes, setCortes] = useState<CorteListado[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detalleId, setDetalleId] = useState<number | null>(null);

  const cargar = useCallback(async () => {
    try {
      setCortes(await window.posAPI.turnos.listarCerrados({ limite: 50 }));
      setError(null);
    } catch (e) {
      setError(mensajeError(e));
    }
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar, recarga]);

  return (
    <div className="panel cortes-previos">
      <h2>Cortes anteriores</h2>
      {error && <div className="mensaje error">{error}</div>}
      <div className="cortes-tabla scroll">
        <table className="tabla">
          <thead>
            <tr>
              <th>Turno</th>
              <th>Cierre</th>
              <th>Cajero</th>
              <th className="num">Contado</th>
              <th className="num">Diferencia</th>
            </tr>
          </thead>
          <tbody>
            {cortes && cortes.length === 0 && (
              <tr>
                <td colSpan={5} className="tenue">
                  Aún no hay cortes cerrados
                </td>
              </tr>
            )}
            {(cortes ?? []).map((c) => (
              <tr
                key={c.turnoId}
                className="fila-corte"
                tabIndex={0}
                onClick={() => setDetalleId(c.turnoId)}
                onKeyDown={(e) => e.key === 'Enter' && setDetalleId(c.turnoId)}
              >
                <td>#{c.turnoId}</td>
                <td>{formatoFechaHora(c.cerradoEn)}</td>
                <td>{c.usuarioCierreNombre ?? c.usuarioAperturaNombre}</td>
                <td className="num">{c.efectivoContadoCentavos === null ? '—' : formatoMoneda(c.efectivoContadoCentavos)}</td>
                <td className={`num ${claseDiferencia(c.diferenciaCentavos)}`}>
                  {c.diferenciaCentavos === null ? '—' : formatoMoneda(c.diferenciaCentavos)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {detalleId !== null && <DetalleCorteModal turnoId={detalleId} onCerrar={() => setDetalleId(null)} />}
    </div>
  );
}
