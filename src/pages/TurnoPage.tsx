import { useCallback, useEffect, useRef, useState } from 'react';
import CampoNumero from '../components/CampoNumero';
import { usarConfirmacion } from '../components/ConfirmModal';
import CortesAnteriores from '../components/CortesAnteriores';
import type { MovimientoCaja, ResumenTurno, Sesion, TipoMovimientoCaja, UltimoCorte } from '../types/pos';
import { centavosATexto, formatoFechaHora, formatoHora, formatoMoneda, pesosACentavos } from '../utils/format';
import { mensajeError } from '../utils/ui';

interface Props {
  sesion: Sesion;
  onSesion: (s: Sesion) => void;
  onRefrescar: () => Promise<void>;
}

function Dato({ etiqueta, valor, clase }: { etiqueta: string; valor: number; clase?: string }) {
  return (
    <div className="caja-dato panel">
      <div className="etiqueta">{etiqueta}</div>
      <div className={`valor${clase ? ` ${clase}` : ''}`}>{formatoMoneda(valor)}</div>
    </div>
  );
}

export default function TurnoPage({ sesion, onSesion, onRefrescar }: Props) {
  const puede = (p: string) => sesion.permisos.includes(p);
  const [resumen, setResumen] = useState<ResumenTurno | null>(null);
  const [movimientos, setMovimientos] = useState<MovimientoCaja[]>([]);
  const [cerrado, setCerrado] = useState<ResumenTurno | null>(null);
  const [fondo, setFondo] = useState('');
  const [fondoTocado, setFondoTocado] = useState(false);
  const [ultimoCorte, setUltimoCorte] = useState<UltimoCorte | null>(null);
  const btnAbrir = useRef<HTMLButtonElement>(null);
  const [tipoMov, setTipoMov] = useState<TipoMovimientoCaja>('salida');
  const [montoMov, setMontoMov] = useState('');
  const [conceptoMov, setConceptoMov] = useState('');
  const [contado, setContado] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    if (!sesion.turno) return;
    try {
      const [r, m] = await Promise.all([window.posAPI.turnos.resumen(), window.posAPI.turnos.movimientos()]);
      setResumen(r);
      setMovimientos(m);
    } catch (e) {
      setError(mensajeError(e));
    }
  }, [sesion.turno]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  // Sin turno abierto: trae el ultimo corte para sugerir su efectivo contado como fondo inicial.
  const sinTurno = !sesion.turno;
  const puedeAbrir = sesion.permisos.includes('caja.turno');
  useEffect(() => {
    if (!sinTurno || !puedeAbrir) return;
    let vigente = true;
    window.posAPI.turnos
      .ultimoCerrado()
      .then((u) => vigente && setUltimoCorte(u))
      .catch((e) => vigente && setError(mensajeError(e)));
    return () => {
      vigente = false;
    };
  }, [sinTurno, puedeAbrir, cerrado]);

  const { confirmar, dialogo } = usarConfirmacion();

  const ejecutar = async (fn: () => Promise<void>) => {
    setError(null);
    setInfo(null);
    try {
      await fn();
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  const abrir = () =>
    ejecutar(async () => {
      const centavos = fondo.trim() === '' ? 0 : pesosACentavos(fondo);
      if (centavos === null) throw new Error('Fondo inicial inválido');
      onSesion(await window.posAPI.turnos.abrir(centavos));
      setCerrado(null);
      setFondo('');
      setFondoTocado(false);
    });

  const registrarMovimiento = () =>
    ejecutar(async () => {
      const centavos = pesosACentavos(montoMov);
      if (!centavos) throw new Error('Monto inválido');
      setResumen(await window.posAPI.turnos.registrarMovimiento(tipoMov, centavos, conceptoMov));
      setMovimientos(await window.posAPI.turnos.movimientos());
      setMontoMov('');
      setConceptoMov('');
      setInfo('Movimiento registrado');
    });

  const cerrar = () =>
    ejecutar(async () => {
      const centavos = pesosACentavos(contado);
      if (centavos === null) throw new Error('Captura el efectivo contado');
      const ok = await confirmar({
        titulo: 'Cerrar turno',
        mensaje: `¿Cerrar el turno con ${formatoMoneda(centavos)} contados en caja?`,
        confirmar: 'Cerrar turno',
      });
      if (!ok) return;
      setCerrado(await window.posAPI.turnos.cerrar(centavos));
      setContado('');
      await onRefrescar();
    });

  const usarCorteAnterior = () => {
    if (ultimoCorte?.efectivoContadoCentavos == null) return;
    setFondo(centavosATexto(ultimoCorte.efectivoContadoCentavos));
    setFondoTocado(true);
    btnAbrir.current?.focus();
  };

  // ------------------------------------------------------------------
  if (!sesion.turno) {
    const contadoPrevio = ultimoCorte?.efectivoContadoCentavos ?? null;
    const fondoCentavos = fondo.trim() === '' ? 0 : pesosACentavos(fondo);
    const difPrevio = contadoPrevio !== null && fondoTocado && fondoCentavos !== null ? fondoCentavos - contadoPrevio : null;
    return (
      <div className="pagina-scroll">
        <div className="seccion" style={{ maxWidth: 760 }}>
          {cerrado && (
            <div className="panel seccion">
              <h2>Turno {cerrado.turnoId} cerrado</h2>
              <div className="resumen-turno">
                <Dato etiqueta="Total ventas" valor={cerrado.totalVentasCentavos} />
                <Dato etiqueta="Efectivo esperado" valor={cerrado.efectivoEsperadoCentavos} />
                <Dato etiqueta="Efectivo contado" valor={cerrado.efectivoContadoCentavos ?? 0} />
                <Dato
                  etiqueta="Diferencia"
                  valor={cerrado.diferenciaCentavos ?? 0}
                  clase={(cerrado.diferenciaCentavos ?? 0) === 0 ? 'ok-texto' : 'error-texto'}
                />
              </div>
            </div>
          )}
          <div className="panel seccion">
            <h2>Abrir turno · {sesion.caja.nombre}</h2>
            {puede('caja.turno') ? (
              <>
                {ultimoCorte && contadoPrevio !== null && (
                  <div className="mensaje info corte-previo">
                    <div>
                      Turno #{ultimoCorte.turnoId} · cerrado el {formatoFechaHora(ultimoCorte.cerradoEn)}
                      {ultimoCorte.usuarioCierreNombre && ` por ${ultimoCorte.usuarioCierreNombre}`}
                    </div>
                    <div>
                      Efectivo contado en caja: <span className="monto">{formatoMoneda(contadoPrevio)}</span>
                    </div>
                    <button className="btn btn-ok btn-grande" onClick={usarCorteAnterior}>
                      Usar corte anterior ({formatoMoneda(contadoPrevio)})
                    </button>
                  </div>
                )}
                <label className="campo">
                  <span>Fondo inicial en caja (MXN)</span>
                  <CampoNumero
                    autoFocus
                    placeholder="$0.00"
                    valor={fondo}
                    onValor={(v) => {
                      setFondo(v);
                      setFondoTocado(true);
                    }}
                    onKeyDown={(e) => e.key === 'Enter' && void abrir()}
                  />
                </label>
                {difPrevio !== null && difPrevio !== 0 && (
                  <div className="mensaje aviso">
                    Diferencia respecto al corte anterior: {formatoMoneda(difPrevio)}
                  </div>
                )}
                <button ref={btnAbrir} className="btn btn-ok btn-grande" onClick={() => void abrir()}>
                  Abrir turno
                </button>
              </>
            ) : (
              <p className="tenue">No tienes permiso para abrir turno.</p>
            )}
            {error && <div className="mensaje error">{error}</div>}
          </div>
          {puede('caja.corte') && <CortesAnteriores recarga={cerrado?.turnoId ?? 0} />}
        </div>
      </div>
    );
  }

  const contadoCentavos = pesosACentavos(contado);
  const diferencia = resumen && contadoCentavos !== null ? contadoCentavos - resumen.efectivoEsperadoCentavos : null;

  return (
    <div className="dos-columnas">
      <section className="columna scroll">
        <div className="panel seccion">
          <h2>
            Turno {sesion.turno.id} · abierto {formatoFechaHora(sesion.turno.abiertoEn)}
          </h2>
          {resumen && (
            <>
              <div className="resumen-turno">
                <Dato etiqueta="Fondo inicial" valor={resumen.fondoInicialCentavos} />
                <Dato etiqueta="Ventas efectivo" valor={resumen.ventasEfectivoCentavos} />
                <Dato etiqueta="Ventas tarjeta" valor={resumen.ventasTarjetaCentavos} />
                <Dato etiqueta="Ventas transferencia" valor={resumen.ventasTransferenciaCentavos} />
                <Dato etiqueta="Ventas a crédito" valor={resumen.ventasCreditoCentavos} />
                <Dato etiqueta="Abonos en efectivo" valor={resumen.abonosEfectivoCentavos} />
                <Dato etiqueta="Entradas" valor={resumen.entradasCentavos} />
                <Dato etiqueta="Salidas" valor={resumen.salidasCentavos} />
                <Dato etiqueta="Total ventas" valor={resumen.totalVentasCentavos} />
                <Dato etiqueta="Efectivo esperado" valor={resumen.efectivoEsperadoCentavos} clase="ok-texto" />
              </div>
              <p className="tenue">
                {resumen.numeroTickets} ticket(s) cobrados
                {resumen.ticketsEnEspera > 0 && ` · ${resumen.ticketsEnEspera} en espera`}
              </p>
            </>
          )}
        </div>

        {puede('caja.corte') && (
          <div className="panel seccion">
            <h2>Corte de caja</h2>
            <label className="campo">
              <span>Efectivo contado en caja (MXN)</span>
              <CampoNumero placeholder="$0.00" valor={contado} onValor={setContado} />
            </label>
            {diferencia !== null && (
              <div className={`mensaje ${diferencia === 0 ? 'info' : 'aviso'}`}>
                Diferencia: {formatoMoneda(diferencia)} {diferencia > 0 ? '(sobrante)' : diferencia < 0 ? '(faltante)' : '(cuadra)'}
              </div>
            )}
            <button className="btn btn-peligro btn-grande" onClick={() => void cerrar()}>
              Cerrar turno
            </button>
          </div>
        )}
        {error && <div className="mensaje error">{error}</div>}
        {info && <div className="mensaje info">{info}</div>}
        {puede('caja.corte') && <CortesAnteriores />}
      </section>

      <section className="columna">
        {puede('caja.movimientos') && (
          <div className="panel seccion">
            <h2>Entrada / salida de efectivo</h2>
            <div className="fila">
              <select className="fijo" style={{ width: 140 }} value={tipoMov} onChange={(e) => setTipoMov(e.target.value as TipoMovimientoCaja)}>
                <option value="salida">Salida</option>
                <option value="entrada">Entrada</option>
              </select>
              <CampoNumero placeholder="$0.00" valor={montoMov} onValor={setMontoMov} />
            </div>
            <input
              placeholder="Concepto (ej. pago de garrafones)"
              maxLength={200}
              value={conceptoMov}
              onChange={(e) => setConceptoMov(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void registrarMovimiento()}
            />
            <button className="btn" onClick={() => void registrarMovimiento()}>
              Registrar movimiento
            </button>
          </div>
        )}
        <div className="panel scroll" style={{ flex: 1, padding: 0 }}>
          <table className="tabla">
            <thead>
              <tr>
                <th>Hora</th>
                <th>Tipo</th>
                <th>Concepto</th>
                <th className="num">Monto</th>
              </tr>
            </thead>
            <tbody>
              {movimientos.length === 0 && (
                <tr>
                  <td colSpan={4} className="tenue">
                    Sin movimientos de efectivo
                  </td>
                </tr>
              )}
              {movimientos.map((m) => (
                <tr key={m.id}>
                  <td>{formatoHora(m.creadoEn)}</td>
                  <td>{m.tipo === 'entrada' ? 'Entrada' : 'Salida'}</td>
                  <td>{m.concepto}</td>
                  <td className={`num ${m.tipo === 'entrada' ? 'ok-texto' : 'error-texto'}`}>
                    {formatoMoneda(m.tipo === 'entrada' ? m.montoCentavos : -m.montoCentavos)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {dialogo}
    </div>
  );
}
