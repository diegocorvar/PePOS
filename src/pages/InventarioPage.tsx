import { useCallback, useEffect, useRef, useState } from 'react';
import CampoNumero from '../components/CampoNumero';
import type { MovimientoKardex, ProductoDetalle, ProductoListado, Sesion } from '../types/pos';
import { centavosATexto, formatoCantidad, formatoFechaHora, formatoMoneda, pesosACentavos, textoACantidad } from '../utils/format';
import { mensajeError } from '../utils/ui';

interface Props {
  sesion: Sesion;
}

const TIPOS_KARDEX: Record<string, string> = {
  inventario_inicial: 'Inventario inicial',
  entrada_compra: 'Entrada de compra',
  venta: 'Venta',
  cancelacion_venta: 'Cancelación',
  devolucion: 'Devolución',
  ajuste_manual: 'Ajuste manual',
  merma: 'Merma',
};

/** F4 Inventario: entradas de compra, ajustes de existencia y kardex por producto. */
export default function InventarioPage({ sesion }: Props) {
  const puedeAjustar = sesion.permisos.includes('inventario.ajustar');
  const [texto, setTexto] = useState('');
  const [lista, setLista] = useState<ProductoListado[]>([]);
  const [sel, setSel] = useState(0);
  /** Texto al que corresponde `lista` (Enter no debe elegir un resultado de una busqueda anterior) */
  const [consultado, setConsultado] = useState('');
  const [detalle, setDetalle] = useState<ProductoDetalle | null>(null);
  const [kardex, setKardex] = useState<MovimientoKardex[]>([]);
  const [cantidad, setCantidad] = useState('');
  const [costo, setCosto] = useState('');
  const [notaEntrada, setNotaEntrada] = useState('');
  const [existencia, setExistencia] = useState('');
  const [notaAjuste, setNotaAjuste] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const buscador = useRef<HTMLInputElement>(null);
  const campoCantidad = useRef<HTMLInputElement>(null);
  const consulta = useRef(0);

  useEffect(() => {
    const id = ++consulta.current;
    const t = window.setTimeout(() => {
      window.posAPI.productos
        .listar(texto)
        .then((r) => {
          if (id !== consulta.current) return;
          setLista(r);
          setConsultado(texto);
          setSel(0);
        })
        .catch((e) => setError(mensajeError(e)));
    }, 150);
    return () => window.clearTimeout(t);
  }, [texto]);

  const abrir = useCallback(async (id: number) => {
    try {
      const [d, k] = await Promise.all([window.posAPI.productos.obtener(id), window.posAPI.productos.kardex(id)]);
      setDetalle(d);
      setKardex(k);
      setExistencia(String(d.inventarioActual));
      setCosto(d.precioCostoCentavos > 0 ? centavosATexto(d.precioCostoCentavos) : '');
      setCantidad('');
      setNotaEntrada('');
      setNotaAjuste('');
      setError(null);
    } catch (e) {
      setError(mensajeError(e));
    }
  }, []);

  const ejecutar = async (fn: () => Promise<ProductoDetalle>, mensaje: string) => {
    setError(null);
    setInfo(null);
    try {
      const d = await fn();
      setInfo(mensaje);
      await abrir(d.id);
      void window.posAPI.productos.listar(texto).then(setLista);
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  const registrarEntrada = () => {
    if (!detalle) return;
    const n = textoACantidad(cantidad);
    if (n === null || n <= 0) return setError('Captura la cantidad que entra');
    const nuevoCosto = costo.trim() === '' ? null : pesosACentavos(costo);
    if (costo.trim() !== '' && nuevoCosto === null) return setError('Costo inválido');
    void ejecutar(
      () => window.posAPI.productos.entradaCompra(detalle.id, n, nuevoCosto, notaEntrada),
      `Entrada registrada: +${formatoCantidad(n)} ${detalle.descripcion}`,
    );
  };

  const ajustar = () => {
    if (!detalle) return;
    const n = textoACantidad(existencia);
    if (n === null) return setError('Existencia inválida');
    void ejecutar(() => window.posAPI.productos.ajustarInventario(detalle.id, n, notaAjuste), 'Inventario ajustado');
  };

  return (
    <div className="dos-columnas">
      <section className="columna">
        <input
          ref={buscador}
          autoFocus
          placeholder="Buscar producto por marca, nombre, presentación o código…"
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setSel((s) => Math.min(s + 1, lista.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSel((s) => Math.max(s - 1, 0));
            } else if (e.key === 'Enter' && lista[sel] && consultado === texto) {
              e.preventDefault();
              void abrir(lista[sel].id).then(() => campoCantidad.current?.focus());
            }
          }}
        />
        <div className="panel scroll" style={{ flex: 1, padding: 0 }}>
          <table className="tabla">
            <thead>
              <tr>
                <th>Producto</th>
                <th className="num">Existencia</th>
                <th className="num">Mínimo</th>
              </tr>
            </thead>
            <tbody>
              {lista.map((p, i) => (
                <tr
                  key={p.id}
                  className={i === sel ? 'sel' : undefined}
                  onMouseDown={() => {
                    setSel(i);
                    void abrir(p.id);
                  }}
                >
                  <td>{p.nombreCompleto}</td>
                  <td className={`num${p.inventarioActual <= p.inventarioMinimo ? ' aviso-texto' : ''}`}>
                    {formatoCantidad(p.inventarioActual, p.tipoVenta === 'granel')}
                  </td>
                  <td className="num tenue">{formatoCantidad(p.inventarioMinimo)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="columna scroll">
        {!detalle ? (
          <div className="panel vacio">Elige un producto para registrar entradas, ajustar su existencia o ver su kardex.</div>
        ) : (
          <>
            <div className="panel seccion">
              <h2>
                {[detalle.marca, detalle.descripcion, detalle.presentacion].filter(Boolean).join(' ')}
              </h2>
              <div className="cobro-resumen">
                <div className="caja-dato">
                  <div className="etiqueta">Existencia</div>
                  <div className="valor">{formatoCantidad(detalle.inventarioActual, detalle.tipoVenta === 'granel')}</div>
                </div>
                <div className="caja-dato">
                  <div className="etiqueta">Costo actual</div>
                  <div className="valor">{formatoMoneda(detalle.precioCostoCentavos)}</div>
                </div>
              </div>
            </div>

            {puedeAjustar && detalle.controlaInventario ? (
              <>
                <div className="panel seccion">
                  <h3>Entrada de compra</h3>
                  <div className="fila">
                    <CampoNumero ref={campoCantidad} placeholder="Cantidad que entra" valor={cantidad} onValor={setCantidad} onKeyDown={(e) => e.key === 'Enter' && registrarEntrada()} />
                    <CampoNumero placeholder="Nuevo costo (opcional)" valor={costo} onValor={setCosto} onKeyDown={(e) => e.key === 'Enter' && registrarEntrada()} />
                  </div>
                  <div className="fila">
                    <input placeholder="Nota (proveedor, factura…)" maxLength={200} value={notaEntrada} onChange={(e) => setNotaEntrada(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && registrarEntrada()} />
                    <button className="btn btn-ok fijo" onClick={registrarEntrada}>
                      Registrar entrada
                    </button>
                  </div>
                </div>
                <div className="panel seccion">
                  <h3>Ajuste de existencia</h3>
                  <div className="fila">
                    <CampoNumero placeholder="Existencia real" valor={existencia} onValor={setExistencia} onKeyDown={(e) => e.key === 'Enter' && ajustar()} />
                    <input placeholder="Motivo (conteo físico, merma…)" maxLength={200} value={notaAjuste} onChange={(e) => setNotaAjuste(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && ajustar()} />
                    <button className="btn fijo" onClick={ajustar}>
                      Ajustar
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <div className="mensaje aviso">
                {detalle.controlaInventario ? 'No tienes permiso para registrar entradas ni ajustes.' : 'Este producto no controla inventario.'}
              </div>
            )}
            {error && <div className="mensaje error">{error}</div>}
            {info && <div className="mensaje info">{info}</div>}

            <div className="panel" style={{ padding: 0 }}>
              <table className="tabla">
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Movimiento</th>
                    <th className="num">Cantidad</th>
                    <th className="num">Existencia</th>
                    <th>Nota</th>
                  </tr>
                </thead>
                <tbody>
                  {kardex.slice(0, 40).map((k) => (
                    <tr key={k.id}>
                      <td>{formatoFechaHora(k.creadoEn)}</td>
                      <td>{TIPOS_KARDEX[k.tipoMovimiento] ?? k.tipoMovimiento}</td>
                      <td className={`num ${k.cantidad > 0 ? 'ok-texto' : 'error-texto'}`}>
                    {k.cantidad > 0 ? '+' : ''}
                        {formatoCantidad(k.cantidad)}
                      </td>
                      <td className="num">{formatoCantidad(k.stockResultante)}</td>
                      <td className="tenue">{k.nota ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {!detalle && error && <div className="mensaje error">{error}</div>}
      </section>
    </div>
  );
}
