import { useCallback, useEffect, useRef, useState } from 'react';
import CampoNumero from '../components/CampoNumero';
import ConceptoMovimiento from '../components/ConceptoMovimiento';
import { usarConfirmacion } from '../components/ConfirmModal';
import GraficasCorte from '../components/corte/GraficasCorte';
import HistorialCortes from '../components/corte/HistorialCortes';
import ProveedoresPagos from '../components/corte/ProveedoresPagos';
import SelectorProveedor from '../components/SelectorProveedor';
import type { MovimientoCaja, OpcionCatalogo, ResumenTurno, Sesion, TipoMovimientoCaja, UltimoCorte } from '../types/pos';
import { avisoDeMovimiento } from '../utils/avisoMovimiento';
import { centavosATexto, formatoFechaHora, formatoHora, formatoMoneda, pesosACentavos } from '../utils/format';
import { mensajeError } from '../utils/ui';
import { preguntarImprimirCorte } from '../utils/corteImpresion';
import { usarDatosSync } from '../utils/datosSync';
import { usarAtajos } from '../utils/atajos';
import { mapaPestanas, pestanasCorte, tituloPestana, type PestanaCorte } from '../utils/subpestanas';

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

const TIPOS_MOVIMIENTO: { id: TipoMovimientoCaja; etiqueta: string }[] = [
  { id: 'salida', etiqueta: 'Salida' },
  { id: 'pago_proveedor', etiqueta: 'Pago a proveedor' },
  { id: 'entrada', etiqueta: 'Entrada' },
];

const ETIQUETA_TIPO: Record<TipoMovimientoCaja, string> = { entrada: 'Entrada', salida: 'Salida', pago_proveedor: 'Pago a proveedor' };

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
  const [proveedorMov, setProveedorMov] = useState<OpcionCatalogo | null>(null);
  const [pestana, setPestana] = useState<PestanaCorte>('turno');
  // Mensajes del formulario de movimientos (columna derecha), separados de los del corte (izquierda)
  const [errorMov, setErrorMov] = useState<string | null>(null);
  const [infoMov, setInfoMov] = useState<ReturnType<typeof avisoDeMovimiento> | null>(null);
  // El cajon puede tardar en responder: un segundo Enter no debe registrar el movimiento dos veces
  const [registrando, setRegistrando] = useState(false);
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

  // Corte compartido: ventas, movimientos y cortes de las otras cajas del grupo llegan por la sincronizacion
  usarDatosSync(['caja', 'tickets', 'clientes', 'ajustes'], () => {
    void cargar();
    if (!sesion.turno) void cargarFondoAjeno();
  });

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

  // Fondo unico del corte compartido: si otra caja del grupo ya lo registro, este turno abrira con $0
  const [fondoAjeno, setFondoAjeno] = useState<{ caja: string; abiertoEn: string; montoCentavos: number } | null>(null);
  const cargarFondoAjeno = useCallback(async () => {
    if (!puedeAbrir) return;
    try {
      setFondoAjeno(await window.posAPI.turnos.fondoRegistrado());
    } catch {
      setFondoAjeno(null);
    }
  }, [puedeAbrir]);
  useEffect(() => {
    if (sinTurno) void cargarFondoAjeno();
  }, [sinTurno, cargarFondoAjeno, cerrado]);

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
      const r = await window.posAPI.turnos.abrir(centavos);
      onSesion(r);
      setCerrado(null);
      setFondo('');
      setFondoTocado(false);
      if (r.avisoFondo) setInfo(r.avisoFondo);
    });

  const registrarMovimiento = async () => {
    if (registrando) return;
    setErrorMov(null);
    setInfoMov(null);
    try {
      const centavos = pesosACentavos(montoMov);
      if (!centavos) throw new Error('Monto inválido');
      const pago = tipoMov === 'pago_proveedor';
      if (pago && !proveedorMov) throw new Error('Elige el proveedor al que se le paga');
      if (!pago && conceptoMov.trim() === '') throw new Error('Escribe el concepto del movimiento');
      setRegistrando(true);
      const r = await window.posAPI.turnos.registrarMovimiento(tipoMov, centavos, conceptoMov, pago ? proveedorMov?.id : null);
      setResumen(r);
      setMovimientos(await window.posAPI.turnos.movimientos());
      setMontoMov('');
      setConceptoMov('');
      setProveedorMov(null);
      setInfoMov(avisoDeMovimiento(pago ? 'Pago a proveedor registrado' : 'Movimiento registrado', r.avisoCajon));
    } catch (e) {
      setErrorMov(mensajeError(e));
    } finally {
      setRegistrando(false);
    }
  };

  const cerrar = () =>
    ejecutar(async () => {
      const centavos = pesosACentavos(contado);
      if (centavos === null) throw new Error('Captura el efectivo contado');
      // Corte compartido: antes de contar se intenta sincronizar; los avisos nunca impiden cerrar (offline-first)
      const grupo = resumen?.grupo ?? null;
      let avisos: string[] = [];
      if (grupo) {
        setInfo('Sincronizando con las otras cajas antes del corte…');
        try {
          avisos = (await window.posAPI.turnos.prepararCorte()).avisos;
        } catch (e) {
          avisos = [mensajeError(e)];
        }
        setInfo(null);
        await cargar();
      }
      const ok = await confirmar({
        titulo: grupo ? 'Cerrar corte compartido' : 'Cerrar turno',
        mensaje: grupo ? (
          <>
            <p>
              ¿Cerrar el corte de las cajas <strong>{grupo.cajas.join(', ')}</strong> con {formatoMoneda(centavos)} contados?
            </p>
            {avisos.map((a) => (
              <p key={a} className="aviso-texto">
                {a}
              </p>
            ))}
          </>
        ) : (
          `¿Cerrar el turno con ${formatoMoneda(centavos)} contados en caja?`
        ),
        confirmar: grupo ? 'Cerrar corte' : 'Cerrar turno',
      });
      if (!ok) return;
      // Primero se guarda el corte; imprimir es una pregunta aparte que nunca lo revierte
      const guardado = await window.posAPI.turnos.cerrar(centavos);
      setCerrado(guardado);
      setContado('');
      await onRefrescar();
      const r = await preguntarImprimirCorte(
        confirmar,
        () => window.posAPI.turnos.imprimirCorte(guardado.turnoId),
        mensajeError,
      );
      if (r.error) setError(r.error);
      else if (r.impreso) setInfo('Ticket del corte enviado a la impresora.');
    });

  const usarCorteAnterior = () => {
    if (ultimoCorte?.efectivoContadoCentavos == null) return;
    setFondo(centavosATexto(ultimoCorte.efectivoContadoCentavos));
    setFondoTocado(true);
    btnAbrir.current?.focus();
  };

  // ------------------------------------------------------------------
  const vistaSinTurno = () => {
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
              {info && <div className="mensaje info">{info}</div>}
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
                {fondoAjeno && (
                  <div className="mensaje aviso">
                    El fondo de este periodo ya lo registró la caja {fondoAjeno.caja} a las {formatoHora(fondoAjeno.abiertoEn)} (
                    {formatoMoneda(fondoAjeno.montoCentavos)}): este turno abrirá con $0.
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
        </div>
      </div>
    );
  };

  const grupo = resumen?.grupo ?? null;

  const contadoCentavos = pesosACentavos(contado);
  const diferencia = resumen && contadoCentavos !== null ? contadoCentavos - resumen.efectivoEsperadoCentavos : null;

  const vistaTurno = (turno: NonNullable<Sesion['turno']>) => (
    <div className="dos-columnas">
      <section className="columna columna-holgada scroll">
        <div className="panel seccion">
          <h2>
            Turno {turno.id} · abierto {formatoFechaHora(turno.abiertoEn)}
          </h2>
          {grupo && (
            <p className="corte-grupo-linea">
              Corte compartido · cajas <strong>{grupo.cajas.join(', ')}</strong>
              {grupo.desde
                ? ` · desde ${grupo.ultimoCortePor ? `el corte de la caja ${grupo.ultimoCortePor}, ` : ''}${formatoFechaHora(grupo.desde)}`
                : ''}
            </p>
          )}
          {grupo && grupo.fondosDuplicados.length > 0 && (
            <div className="mensaje aviso">
              Fondo duplicado ignorado:{' '}
              {grupo.fondosDuplicados.map((d) => `caja ${d.caja} capturó ${formatoMoneda(d.montoCentavos)} a las ${formatoHora(d.abiertoEn)}`).join('; ')}
              . Cuenta solo el primero{grupo.fondoPor ? ` (caja ${grupo.fondoPor.caja})` : ''}.
            </div>
          )}
          {resumen && (
            <>
              <div className="resumen-turno compacto holgado">
                <Dato etiqueta="Fondo inicial" valor={resumen.fondoInicialCentavos} />
                <Dato etiqueta="Ventas efectivo" valor={resumen.ventasEfectivoCentavos} />
                <Dato etiqueta="Ventas tarjeta" valor={resumen.ventasTarjetaCentavos} />
                <Dato etiqueta="Ventas transferencia" valor={resumen.ventasTransferenciaCentavos} />
                <Dato etiqueta="Ventas a crédito" valor={resumen.ventasCreditoCentavos} />
                <Dato etiqueta="Abonos en efectivo" valor={resumen.abonosEfectivoCentavos} />
                <Dato etiqueta="Entradas" valor={resumen.entradasCentavos} />
                <Dato etiqueta="Salidas" valor={resumen.salidasCentavos} />
                <Dato etiqueta="Efectivo esperado" valor={resumen.efectivoEsperadoCentavos} clase="ok-texto" />
              </div>
              <p className="tenue">
                {resumen.numeroTickets} ticket(s) cobrados · Total ventas {formatoMoneda(resumen.totalVentasCentavos)}
                {resumen.ticketsEnEspera > 0 && ` · ${resumen.ticketsEnEspera} en espera`}
              </p>
              {grupo && grupo.porCaja.length > 0 && (
                <details className="efectivo-por-caja">
                  <summary>
                    Efectivo por caja: {grupo.porCaja.map((c) => `${c.caja} ${formatoMoneda(c.efectivoCentavos)}`).join(' · ')}
                  </summary>
                  <table className="tabla compacta">
                    <thead>
                      <tr>
                        <th>Caja</th>
                        <th className="num">Tickets</th>
                        <th className="num">Ventas</th>
                        <th className="num">Efectivo</th>
                      </tr>
                    </thead>
                    <tbody>
                      {grupo.porCaja.map((c) => (
                        <tr key={c.caja}>
                          <td>{c.caja}</td>
                          <td className="num">{c.tickets}</td>
                          <td className="num">{formatoMoneda(c.ventasCentavos)}</td>
                          <td className="num">{formatoMoneda(c.efectivoCentavos)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {grupo.fondoPor && (
                    <p className="tenue">
                      Fondo registrado por la caja {grupo.fondoPor.caja} a las {formatoHora(grupo.fondoPor.abiertoEn)}.
                    </p>
                  )}
                </details>
              )}
            </>
          )}
        </div>

        {puede('caja.corte') && (
          <div className="panel seccion">
            <h2>{grupo ? `Corte de caja · ${grupo.cajas.join(', ')}` : 'Corte de caja'}</h2>
            <label className="campo">
              <span>Efectivo contado en caja (MXN)</span>
              <CampoNumero placeholder="$0.00" valor={contado} onValor={setContado} />
            </label>
            {diferencia !== null && (
              <div className={`mensaje ${diferencia === 0 ? 'info' : 'aviso'}`}>
                Diferencia: {formatoMoneda(diferencia)} {diferencia > 0 ? '(sobrante)' : diferencia < 0 ? '(faltante)' : '(cuadra)'}
              </div>
            )}
            <button className="btn btn-peligro btn-grande corte-cerrar" onClick={() => void cerrar()}>
              {grupo ? 'Cerrar corte' : 'Cerrar turno'}
            </button>
          </div>
        )}
        {error && <div className="mensaje error">{error}</div>}
        {info && <div className="mensaje info">{info}</div>}
      </section>

      <section className="columna">
        {puede('caja.movimientos') && (
          <div className="panel seccion">
            <h2>Movimiento de efectivo</h2>
            <div className="grupo-tipo" role="radiogroup" aria-label="Tipo de movimiento">
              {TIPOS_MOVIMIENTO.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="radio"
                  aria-checked={tipoMov === t.id}
                  className={`btn btn-tecla${tipoMov === t.id ? ' activa' : ''}`}
                  onClick={() => {
                    setTipoMov(t.id);
                    setErrorMov(null);
                  }}
                >
                  {t.etiqueta}
                </button>
              ))}
            </div>
            <label className="campo">
              <span>Monto (MXN)</span>
              <CampoNumero placeholder="$0.00" valor={montoMov} onValor={setMontoMov} />
            </label>
            {tipoMov === 'pago_proveedor' && (
              <SelectorProveedor
                valor={proveedorMov}
                onCambiar={(p) => {
                  setProveedorMov(p);
                  setErrorMov(null);
                }}
              />
            )}
            <label className="campo">
              <span>{tipoMov === 'pago_proveedor' ? 'Concepto (opcional)' : 'Concepto'}</span>
              <input
                placeholder={tipoMov === 'pago_proveedor' ? 'Nota o folio de factura (opcional)' : 'Concepto (ej. pago de garrafones)'}
                maxLength={200}
                value={conceptoMov}
                onChange={(e) => setConceptoMov(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void registrarMovimiento()}
              />
            </label>
            <button className="btn" disabled={registrando} onClick={() => void registrarMovimiento()}>
              {tipoMov === 'pago_proveedor' ? 'Registrar pago a proveedor' : tipoMov === 'entrada' ? 'Registrar entrada' : 'Registrar salida'}
            </button>
            {errorMov && <div className="mensaje error">{errorMov}</div>}
            {infoMov && <div className={`mensaje ${infoMov.tipo}`}>{infoMov.texto}</div>}
          </div>
        )}
        <div className="panel scroll" style={{ flex: 1, padding: 0 }}>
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
              {movimientos.length === 0 && (
                <tr>
                  <td colSpan={grupo ? 5 : 4} className="tenue">
                    Sin movimientos de efectivo
                  </td>
                </tr>
              )}
              {movimientos.map((m) => (
                <tr key={m.id}>
                  <td>{formatoHora(m.creadoEn)}</td>
                  {grupo && <td>{m.caja ?? ''}</td>}
                  <td>{ETIQUETA_TIPO[m.tipo]}</td>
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
      </section>
    </div>
  );

  const pestanasVisibles = pestanasCorte(puede('caja.corte'));
  const activa = pestanasVisibles.some((p) => p.id === pestana) ? pestana : 'turno';
  // Ctrl+1..N. Lo capturado del turno (fondo, contado, movimiento) vive en esta pantalla: cambiar de pestana no lo pierde.
  // El dialogo de cerrar o imprimir el corte bloquea estas teclas.
  usarAtajos(mapaPestanas(pestanasVisibles, setPestana), { nivel: 1 });

  return (
    <div className="corte-pagina">
      {pestanasVisibles.length > 1 && (
        <div className="subtabs" role="tablist" aria-label="Secciones del corte">
          {pestanasVisibles.map((p, i) => (
            <button
              key={p.id}
              role="tab"
              title={tituloPestana(p.etiqueta, i)}
              aria-selected={activa === p.id}
              className={`subtab${activa === p.id ? ' activa' : ''}`}
              onClick={() => setPestana(p.id)}
            >
              {p.etiqueta}
            </button>
          ))}
        </div>
      )}
      <div className="corte-contenido">
        {activa === 'turno' && (sesion.turno ? vistaTurno(sesion.turno) : vistaSinTurno())}
        {activa === 'historial' && <HistorialCortes recarga={cerrado?.turnoId ?? 0} />}
        {activa === 'proveedores' && <ProveedoresPagos />}
        {activa === 'graficas' && <GraficasCorte />}
      </div>
      {dialogo}
    </div>
  );
}
