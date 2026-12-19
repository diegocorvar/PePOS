import { useState } from 'react';
import Modal from '../Modal';
import CampoNumero from '../CampoNumero';
import type { DevolucionResultado, LineaDevolvible, MetodoReembolso } from '../../types/pos';
import { formatoCantidad, formatoMoneda, textoACantidad } from '../../utils/format';
import { cantidadADevolver, esPorPeso, textoDevolverTodo } from '../../utils/cantidades';
import { mensajeError } from '../../utils/ui';

export const ETIQUETA_METODO: Record<string, string> = {
  efectivo: 'Efectivo',
  tarjeta: 'Tarjeta',
  transferencia: 'Transferencia',
  credito: 'Crédito',
  vales: 'Vales',
};

interface Props {
  ticketId: number;
  /** Folio ya formateado con su serie ('A-94207') */
  folio: string;
  /** Nombre del cliente del ticket: habilita el reembolso a su crédito */
  cliente: string | null;
  lineas: LineaDevolvible[];
  onRegistrada: (resultado: DevolucionResultado, metodo: MetodoReembolso) => void;
  onCerrar: () => void;
}

/** Devolución por línea y cantidad de un ticket cobrado. Se abre encima de Ventas del Día. */
export default function DevolucionModal({ ticketId, folio, cliente, lineas, onRegistrada, onCerrar }: Props) {
  const [cantidades, setCantidades] = useState<Record<number, string>>({});
  const [metodo, setMetodo] = useState<MetodoReembolso>('efectivo');
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const primera = lineas.find((l) => l.cantidadDisponible > 0)?.lineaId;

  // Lo que se vende por pieza se devuelve entero: se avisa al teclear (el repositorio lo vuelve a validar)
  const fraccionada = lineas.find((l) => !l.permiteDecimales && !Number.isInteger(textoACantidad(cantidades[l.lineaId] ?? '') ?? 0));
  const errorPiezas = fraccionada ? `${fraccionada.descripcion}: solo se devuelven piezas enteras` : null;

  const devolver = async () => {
    if (ocupado) return;
    if (errorPiezas) return;
    const pedidas = lineas
      .map((l) => ({ lineaId: l.lineaId, cantidad: textoACantidad(cantidades[l.lineaId] ?? '') ?? 0 }))
      .filter((l) => l.cantidad > 0);
    if (pedidas.length === 0) return setError('Indica la cantidad a devolver en al menos una línea');
    setOcupado(true);
    try {
      const r = await window.posAPI.tickets.devolver({ ticketId, metodo, motivo, lineas: pedidas });
      onRegistrada(r, metodo);
    } catch (e) {
      setError(mensajeError(e));
      setOcupado(false);
    }
  };

  const reembolsoEstimado = lineas.reduce((s, l) => {
    const c = textoACantidad(cantidades[l.lineaId] ?? '') ?? 0;
    const devuelta = Math.min(cantidadADevolver(c, l.cantidadDisponible), l.cantidadDisponible);
    return s + (c > 0 ? Math.round((l.importeCentavos * devuelta) / l.cantidadVendida) : 0);
  }, 0);

  return (
    <Modal
      titulo={`Devolución · Ticket ${folio}`}
      ayuda="Captura cuánto devuelve de cada línea · Enter confirmar · Esc regresar"
      onCerrar={onCerrar}
      pie={
        <>
          <button className="btn" onClick={onCerrar}>
            Regresar
          </button>
          <button className="btn btn-peligro" disabled={ocupado || reembolsoEstimado <= 0 || errorPiezas !== null} onClick={() => void devolver()}>
            Devolver {formatoMoneda(reembolsoEstimado)}
          </button>
        </>
      }
    >
      <div className="lista-opciones scroll" style={{ maxHeight: '34vh' }}>
        <table className="tabla">
          <thead>
            <tr>
              <th>Producto</th>
              <th className="num">Vendido</th>
              <th className="num">Disponible</th>
              <th className="num" style={{ width: 120 }}>
                Devolver
              </th>
            </tr>
          </thead>
          <tbody>
            {lineas.map((l) => (
              <tr key={l.lineaId}>
                <td>{l.descripcion}</td>
                <td className="num">{formatoCantidad(l.cantidadVendida, esPorPeso(l.tipoVenta, l.unidadClave))}</td>
                <td className="num">{formatoCantidad(l.cantidadDisponible, esPorPeso(l.tipoVenta, l.unidadClave))}</td>
                <td>
                  <CampoNumero
                    autoFocus={l.lineaId === primera}
                    disabled={l.cantidadDisponible <= 0}
                    className="num"
                    placeholder="0"
                    valor={cantidades[l.lineaId] ?? ''}
                    onValor={(v) => {
                      setCantidades((c) => ({ ...c, [l.lineaId]: v }));
                      setError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.repeat) {
                        e.preventDefault();
                        void devolver();
                      }
                    }}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="fila">
        <button
          className="btn fijo"
          onClick={() =>
            setCantidades(
              Object.fromEntries(lineas.filter((l) => l.cantidadDisponible > 0).map((l) => [l.lineaId, textoDevolverTodo(l.cantidadDisponible)])),
            )
          }
        >
          Devolver todo
        </button>
        <select value={metodo} onChange={(e) => setMetodo(e.target.value as MetodoReembolso)}>
          <option value="efectivo">Reembolso en efectivo</option>
          <option value="tarjeta">Reembolso a tarjeta</option>
          <option value="transferencia">Reembolso por transferencia</option>
          {cliente && <option value="credito">Abonar a crédito de {cliente}</option>}
        </select>
      </div>
      <input maxLength={200} placeholder="Motivo (opcional)" value={motivo} onChange={(e) => setMotivo(e.target.value)} />
      {(errorPiezas ?? error) && <div className="mensaje error">{errorPiezas ?? error}</div>}
    </Modal>
  );
}
