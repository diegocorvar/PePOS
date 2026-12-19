import { useEffect, useState } from 'react';
import type { DetalleCorte } from '../types/pos';
import { formatoFechaHora, formatoHora, formatoMoneda } from '../utils/format';
import { mensajeError } from '../utils/ui';
import ConceptoMovimiento from './ConceptoMovimiento';
import Modal from './Modal';

interface Props {
  turnoId: number;
  onCerrar: () => void;
}

function Total({ etiqueta, valor, clase }: { etiqueta: string; valor: number; clase?: string }) {
  return (
    <div className="caja-dato">
      <div className="etiqueta">{etiqueta}</div>
      <div className={`valor${clase ? ` ${clase}` : ''}`}>{formatoMoneda(valor)}</div>
    </div>
  );
}

const ETIQUETA_MOV = { entrada: 'Entrada', salida: 'Salida', pago_proveedor: 'Pago a proveedor' } as const;

/** Desglose completo de un corte cerrado, con movimientos de efectivo y reimpresión. */
export default function DetalleCorteModal({ turnoId, onCerrar }: Props) {
  const [detalle, setDetalle] = useState<DetalleCorte | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [imprimiendo, setImprimiendo] = useState(false);

  useEffect(() => {
    let vigente = true;
    window.posAPI.turnos
      .detalleCerrado(turnoId)
      .then((d) => vigente && setDetalle(d))
      .catch((e) => vigente && setError(mensajeError(e)));
    return () => {
      vigente = false;
    };
  }, [turnoId]);

  const reimprimir = async () => {
    setError(null);
    setInfo(null);
    setImprimiendo(true);
    try {
      await window.posAPI.turnos.reimprimirCorte(turnoId);
      setInfo('Corte enviado a la impresora');
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setImprimiendo(false);
    }
  };

  const r = detalle?.resumen;
  const dif = r?.diferenciaCentavos ?? null;
  const grupo = r?.grupo ?? null;

  return (
    <Modal
      titulo={`Corte del turno #${turnoId}`}
      ayuda="Esc para cerrar"
      onCerrar={onCerrar}
      pie={
        <>
          <button className="btn" disabled={!detalle || imprimiendo} onClick={() => void reimprimir()}>
            Reimprimir corte
          </button>
          <button className="btn btn-ok" onClick={onCerrar}>
            Cerrar
          </button>
        </>
      }
    >
      {error && <div className="mensaje error">{error}</div>}
      {info && <div className="mensaje info">{info}</div>}
      {detalle && r && (
        <div className="seccion">
          <div className="corte-datos">
            <div>
              <span className="tenue">Apertura</span>
              <div>
                {formatoFechaHora(r.abiertoEn)} · {detalle.usuarioAperturaNombre}
              </div>
            </div>
            <div>
              <span className="tenue">Cierre</span>
              <div>
                {r.cerradoEn ? formatoFechaHora(r.cerradoEn) : ''} · {detalle.usuarioCierreNombre ?? 'Sin registro'}
              </div>
            </div>
            <div>
              <span className="tenue">Tickets cobrados</span>
              <div>{r.numeroTickets}</div>
            </div>
          </div>
          {grupo && (
            <p className="corte-grupo-linea">
              Corte compartido · cajas <strong>{grupo.cajas.join(', ')}</strong> · efectivo por caja:{' '}
              {grupo.porCaja.map((c) => `${c.caja} ${formatoMoneda(c.efectivoCentavos)}`).join(' · ')}
              {grupo.fondosDuplicados.length > 0 &&
                ` · fondo duplicado ignorado (${grupo.fondosDuplicados.map((d) => `caja ${d.caja} ${formatoMoneda(d.montoCentavos)}`).join(', ')})`}
            </p>
          )}

          <div className="corte-totales">
            <Total etiqueta="Fondo inicial" valor={r.fondoInicialCentavos} />
            <Total etiqueta="Ventas efectivo" valor={r.ventasEfectivoCentavos} />
            <Total etiqueta="Tarjeta" valor={r.ventasTarjetaCentavos} />
            <Total etiqueta="Transferencia" valor={r.ventasTransferenciaCentavos} />
            {r.ventasValesCentavos > 0 && <Total etiqueta="Vales" valor={r.ventasValesCentavos} />}
            <Total etiqueta="Crédito" valor={r.ventasCreditoCentavos} />
            <Total etiqueta="Abonos" valor={r.abonosEfectivoCentavos} />
            <Total etiqueta="Entradas" valor={r.entradasCentavos} />
            <Total etiqueta="Salidas" valor={r.salidasCentavos} />
            <Total etiqueta="Devoluciones" valor={r.devolucionesEfectivoCentavos} />
            <Total etiqueta="Efectivo esperado" valor={r.efectivoEsperadoCentavos} />
            {r.efectivoContadoCentavos !== null && <Total etiqueta="Efectivo contado" valor={r.efectivoContadoCentavos} />}
            {dif !== null && <Total etiqueta="Diferencia" valor={dif} clase={dif < 0 ? 'error-texto' : dif > 0 ? 'ok-texto' : ''} />}
          </div>

          <div className="corte-movimientos scroll">
            <table className="tabla">
              <thead>
                <tr>
                  <th>Hora</th>
                  {grupo && <th>Caja</th>}
                  <th>Tipo</th>
                  <th>Concepto</th>
                  <th className="num">Monto</th>
                </tr>
              </thead>
              <tbody>
                {detalle.movimientos.length === 0 && (
                  <tr>
                    <td colSpan={grupo ? 5 : 4} className="tenue">
                      Sin movimientos de efectivo en este {grupo ? 'corte' : 'turno'}
                    </td>
                  </tr>
                )}
                {detalle.movimientos.map((m) => (
                  <tr key={m.id}>
                    <td>{formatoHora(m.creadoEn)}</td>
                    {grupo && <td>{m.caja ?? ''}</td>}
                    <td>{ETIQUETA_MOV[m.tipo]}</td>
                    <td>
                      <ConceptoMovimiento movimiento={m} />
                    </td>
                    <td className={`num ${m.tipo === 'entrada' ? 'ok-texto' : 'error-texto'}`}>
                      {formatoMoneda(m.tipo === 'entrada' ? m.montoCentavos : -m.montoCentavos)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Modal>
  );
}
