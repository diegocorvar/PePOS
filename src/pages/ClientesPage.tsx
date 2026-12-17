import { useCallback, useEffect, useRef, useState } from 'react';
import { usarDatosSync } from '../utils/datosSync';
import CampoNumero from '../components/CampoNumero';
import type { Cliente, MetodoAbono, MovimientoCuenta, Sesion } from '../types/pos';
import { centavosATexto, formatoFecha, formatoMoneda, pesosACentavos } from '../utils/format';
import { mensajeError } from '../utils/ui';

interface Props {
  sesion: Sesion;
}

interface Formulario {
  id?: number;
  nombre: string;
  telefono: string;
  direccion: string;
  limite: string;
  activo: boolean;
}

const VACIO: Formulario = { nombre: '', telefono: '', direccion: '', limite: '', activo: true };

const TIPOS: Record<MovimientoCuenta['tipo'], string> = {
  saldo_inicial: 'Saldo inicial',
  cargo: 'Compra a crédito',
  abono: 'Abono',
  devolucion: 'Devolución',
};

export default function ClientesPage({ sesion }: Props) {
  const puedeEditar = sesion.permisos.includes('clientes.editar');
  const puedeAbonar = sesion.permisos.includes('clientes.abonar') && sesion.turno !== null;
  const [busqueda, setBusqueda] = useState('');
  const [lista, setLista] = useState<Cliente[]>([]);
  const [actual, setActual] = useState<Cliente | null>(null);
  const [form, setForm] = useState<Formulario | null>(null);
  const [cuenta, setCuenta] = useState<MovimientoCuenta[]>([]);
  const [abono, setAbono] = useState('');
  const [metodo, setMetodo] = useState<MetodoAbono>('efectivo');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const listar = useCallback(async (texto: string) => {
    try {
      setLista(await window.posAPI.clientes.buscar(texto));
    } catch (e) {
      setError(mensajeError(e));
    }
  }, []);

  const busquedaActual = useRef(busqueda);
  busquedaActual.current = busqueda;
  // Clientes y abonos de otras cajas: se recarga solo la lista (el formulario abierto no se toca)
  usarDatosSync(['clientes'], () => void listar(busquedaActual.current));

  useEffect(() => {
    const t = window.setTimeout(() => void listar(busqueda), 180);
    return () => window.clearTimeout(t);
  }, [busqueda, listar]);

  const abrir = async (c: Cliente) => {
    setError(null);
    setInfo(null);
    setActual(c);
    setForm({
      id: c.id,
      nombre: c.nombre,
      telefono: c.telefono ?? '',
      direccion: c.direccion ?? '',
      limite: c.limiteCreditoCentavos ? centavosATexto(c.limiteCreditoCentavos) : '',
      activo: c.activo,
    });
    try {
      setCuenta(await window.posAPI.clientes.estadoCuenta(c.id));
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  const guardar = async () => {
    if (!form) return;
    setError(null);
    try {
      const limite = form.limite.trim() === '' ? 0 : pesosACentavos(form.limite);
      if (limite === null) throw new Error('Límite de crédito inválido');
      const c = await window.posAPI.clientes.guardar({
        id: form.id,
        nombre: form.nombre,
        telefono: form.telefono || null,
        direccion: form.direccion || null,
        limiteCreditoCentavos: limite,
        activo: form.activo,
      });
      setInfo('Cliente guardado');
      await abrir(c);
      await listar(busqueda);
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  const abonar = async () => {
    if (!actual) return;
    setError(null);
    try {
      const monto = pesosACentavos(abono);
      if (!monto) throw new Error('Monto de abono inválido');
      const c = await window.posAPI.clientes.abonar(actual.id, monto, metodo, '');
      setAbono('');
      setInfo(`Abono de ${formatoMoneda(monto)} registrado. Nuevo saldo: ${formatoMoneda(c.saldoCentavos)}`);
      await abrir(c);
      await listar(busqueda);
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  let saldoCorrido = 0;

  return (
    <div className="dos-columnas">
      <section className="columna">
        <div className="fila">
          <input autoFocus placeholder="Buscar cliente por nombre o teléfono…" value={busqueda} onChange={(e) => setBusqueda(e.target.value)} />
          {puedeEditar && (
            <button
              className="btn btn-ok fijo"
              onClick={() => {
                setActual(null);
                setCuenta([]);
                setForm({ ...VACIO });
              }}
            >
              Nuevo cliente
            </button>
          )}
        </div>
        <div className="panel scroll" style={{ flex: 1, padding: 0 }}>
          <table className="tabla">
            <thead>
              <tr>
                <th>Cliente</th>
                <th className="num">Saldo</th>
              </tr>
            </thead>
            <tbody>
              {lista.map((c) => (
                <tr key={c.id} className={actual?.id === c.id ? 'sel' : undefined} onMouseDown={() => void abrir(c)}>
                  <td className={c.activo ? undefined : 'tenue'}>
                    {c.nombre}
                    {c.telefono && <div className="tenue" style={{ fontSize: 13 }}>{c.telefono}</div>}
                  </td>
                  <td className={`num${c.saldoCentavos > 0 ? ' aviso-texto' : ''}`}>{formatoMoneda(c.saldoCentavos)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="columna scroll">
        {error && <div className="mensaje error">{error}</div>}
        {info && <div className="mensaje info">{info}</div>}
        {!form ? (
          <div className="panel vacio">Selecciona un cliente o crea uno nuevo.</div>
        ) : (
          <>
            <fieldset className="panel seccion" disabled={!puedeEditar} style={{ margin: 0 }}>
              <h2>{form.id ? form.nombre : 'Nuevo cliente'}</h2>
              <label className="campo">
                <span>Nombre</span>
                <input maxLength={120} value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })} />
              </label>
              <div className="rejilla-2">
                <label className="campo">
                  <span>Teléfono</span>
                  <input maxLength={40} value={form.telefono} onChange={(e) => setForm({ ...form, telefono: e.target.value })} />
                </label>
                <label className="campo">
                  <span>Límite de crédito (0 = sin límite)</span>
                  <CampoNumero valor={form.limite} onValor={(v) => setForm({ ...form, limite: v })} placeholder="$0.00" />
                </label>
              </div>
              <label className="campo">
                <span>Dirección</span>
                <input maxLength={160} value={form.direccion} onChange={(e) => setForm({ ...form, direccion: e.target.value })} />
              </label>
              <label className="check">
                <input type="checkbox" checked={form.activo} onChange={(e) => setForm({ ...form, activo: e.target.checked })} />
                Activo
              </label>
              <button className="btn btn-ok" onClick={() => void guardar()}>
                Guardar cliente
              </button>
            </fieldset>

            {actual && (
              <div className="panel seccion">
                <h2>Saldo: {formatoMoneda(actual.saldoCentavos)}</h2>
                {puedeAbonar ? (
                  <div className="fila">
                    <CampoNumero placeholder="$0.00" valor={abono} onValor={setAbono} onKeyDown={(e) => e.key === 'Enter' && void abonar()} />
                    <select className="fijo" style={{ width: 170 }} value={metodo} onChange={(e) => setMetodo(e.target.value as MetodoAbono)}>
                      <option value="efectivo">Efectivo</option>
                      <option value="tarjeta">Tarjeta</option>
                      <option value="transferencia">Transferencia</option>
                    </select>
                    <button className="btn btn-ok fijo" onClick={() => void abonar()}>
                      Registrar abono
                    </button>
                  </div>
                ) : (
                  <p className="tenue">Para registrar abonos se necesita un turno abierto y el permiso correspondiente.</p>
                )}
                <table className="tabla">
                  <thead>
                    <tr>
                      <th>Fecha</th>
                      <th>Movimiento</th>
                      <th className="num">Importe</th>
                      <th className="num">Saldo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cuenta.map((m) => {
                      saldoCorrido += m.montoCentavos;
                      return (
                        <tr key={m.referencia}>
                          <td>{m.fecha ? formatoFecha(m.fecha) : '—'}</td>
                          <td>{TIPOS[m.tipo]}</td>
                          <td className={`num ${m.montoCentavos < 0 ? 'ok-texto' : ''}`}>{formatoMoneda(m.montoCentavos)}</td>
                          <td className="num">{formatoMoneda(saldoCorrido)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
