import { useCallback, useEffect, useState } from 'react';
import CampoNumero from '../components/CampoNumero';
import type {
  Catalogos,
  MovimientoKardex,
  ProductoDetalle,
  ProductoGuardarInput,
  ProductoListado,
  Sesion,
  TipoVenta,
} from '../types/pos';
import { centavosATexto, formatoCantidad, formatoFechaHora, formatoMoneda, pesosACentavos, textoACantidad } from '../utils/format';
import { mensajeError } from '../utils/ui';

interface Props {
  sesion: Sesion;
}

interface FilaCodigo {
  id?: number;
  codigo: string;
  presentacion: string;
  factor: string;
  precio: string;
  principal: boolean;
}

interface Formulario {
  id?: number;
  descripcion: string;
  marca: string;
  departamento: string;
  presentacion: string;
  tipoVenta: TipoVenta;
  unidadMedidaId: number;
  costo: string;
  venta: string;
  mayoreo: string;
  cantidadMayoreo: string;
  minimo: string;
  controla: boolean;
  rapido: boolean;
  activo: boolean;
  impuestoIds: number[];
  codigos: FilaCodigo[];
  inicial: string;
}

function formularioVacio(c: Catalogos): Formulario {
  return {
    descripcion: '',
    marca: '',
    departamento: '',
    presentacion: '',
    tipoVenta: 'unidad',
    unidadMedidaId: c.unidades[0]?.id ?? 1,
    costo: '',
    venta: '',
    mayoreo: '',
    cantidadMayoreo: '',
    minimo: '',
    controla: true,
    rapido: false,
    activo: true,
    impuestoIds: c.impuestos.filter((i) => i.tasaBp === 0).map((i) => i.id).slice(0, 1),
    codigos: [{ codigo: '', presentacion: 'Pieza', factor: '1', precio: '', principal: true }],
    inicial: '',
  };
}

function desdeDetalle(d: ProductoDetalle): Formulario {
  return {
    id: d.id,
    descripcion: d.descripcion,
    marca: d.marca ?? '',
    departamento: d.departamento ?? '',
    presentacion: d.presentacion ?? '',
    tipoVenta: d.tipoVenta,
    unidadMedidaId: d.unidadMedidaId,
    costo: centavosATexto(d.precioCostoCentavos),
    venta: centavosATexto(d.precioVentaCentavos),
    mayoreo: d.precioMayoreoCentavos ? centavosATexto(d.precioMayoreoCentavos) : '',
    cantidadMayoreo: d.cantidadMayoreo ? String(d.cantidadMayoreo) : '',
    minimo: d.inventarioMinimo ? String(d.inventarioMinimo) : '',
    controla: d.controlaInventario,
    rapido: d.esAccesoRapido,
    activo: d.activo,
    impuestoIds: d.impuestoIds,
    codigos: d.codigos.map((c) => ({
      id: c.id,
      codigo: c.codigoBarras,
      presentacion: c.descripcionPresentacion ?? '',
      factor: String(c.factorConversion),
      precio: c.precioVentaCentavos !== null ? centavosATexto(c.precioVentaCentavos) : '',
      principal: c.esPrincipal,
    })),
    inicial: '',
  };
}

function importe(texto: string, campo: string, obligatorio = false): number {
  if (texto.trim() === '') {
    if (obligatorio) throw new Error(`${campo} es obligatorio`);
    return 0;
  }
  const c = pesosACentavos(texto);
  if (c === null) throw new Error(`${campo}: importe inválido`);
  return c;
}

function cantidad(texto: string, campo: string): number {
  if (texto.trim() === '') return 0;
  const n = textoACantidad(texto);
  if (n === null) throw new Error(`${campo}: cantidad inválida`);
  return n;
}

function aEntrada(f: Formulario): ProductoGuardarInput {
  return {
    id: f.id,
    descripcion: f.descripcion,
    marca: f.marca || null,
    departamento: f.departamento || null,
    presentacion: f.presentacion || null,
    tipoVenta: f.tipoVenta,
    unidadMedidaId: f.unidadMedidaId,
    precioCostoCentavos: importe(f.costo, 'Precio de costo'),
    precioVentaCentavos: importe(f.venta, 'Precio de venta', true),
    precioMayoreoCentavos: importe(f.mayoreo, 'Precio de mayoreo'),
    cantidadMayoreo: cantidad(f.cantidadMayoreo, 'Cantidad de mayoreo'),
    inventarioMinimo: cantidad(f.minimo, 'Inventario mínimo'),
    controlaInventario: f.controla,
    esAccesoRapido: f.rapido,
    activo: f.activo,
    impuestoIds: f.impuestoIds,
    codigos: f.codigos
      .filter((c) => c.codigo.trim() !== '')
      .map((c) => {
        const factor = textoACantidad(c.factor);
        if (!factor) throw new Error(`Factor inválido en el código ${c.codigo}`);
        return {
          id: c.id,
          codigoBarras: c.codigo,
          descripcionPresentacion: c.presentacion || null,
          factorConversion: factor,
          precioVentaCentavos: c.precio.trim() === '' ? null : importe(c.precio, `Precio del código ${c.codigo}`),
          esPrincipal: c.principal,
        };
      }),
    inventarioInicial: f.id ? undefined : cantidad(f.inicial, 'Existencia inicial'),
  };
}

export default function CatalogoPage({ sesion }: Props) {
  const puedeEditar = sesion.permisos.includes('productos.editar');
  const puedeAjustar = sesion.permisos.includes('inventario.ajustar');
  const [catalogos, setCatalogos] = useState<Catalogos | null>(null);
  const [busqueda, setBusqueda] = useState('');
  const [lista, setLista] = useState<ProductoListado[]>([]);
  const [form, setForm] = useState<Formulario | null>(null);
  const [detalle, setDetalle] = useState<ProductoDetalle | null>(null);
  const [kardex, setKardex] = useState<MovimientoKardex[]>([]);
  const [nuevaExistencia, setNuevaExistencia] = useState('');
  const [notaAjuste, setNotaAjuste] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const listar = useCallback(async (texto: string) => {
    try {
      setLista(await window.posAPI.productos.listar(texto));
    } catch (e) {
      setError(mensajeError(e));
    }
  }, []);

  useEffect(() => {
    window.posAPI.productos.catalogos().then(setCatalogos).catch((e) => setError(mensajeError(e)));
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => void listar(busqueda), 180);
    return () => window.clearTimeout(t);
  }, [busqueda, listar]);

  const abrir = async (id: number) => {
    setError(null);
    setInfo(null);
    try {
      const [d, k] = await Promise.all([window.posAPI.productos.obtener(id), window.posAPI.productos.kardex(id)]);
      setDetalle(d);
      setForm(desdeDetalle(d));
      setKardex(k);
      setNuevaExistencia(d.inventarioActual > 0 ? String(d.inventarioActual) : '0');
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  const nuevo = () => {
    if (!catalogos) return;
    setDetalle(null);
    setKardex([]);
    setForm(formularioVacio(catalogos));
    setError(null);
    setInfo(null);
  };

  const guardar = async () => {
    if (!form) return;
    setError(null);
    setInfo(null);
    try {
      const d = await window.posAPI.productos.guardar(aEntrada(form));
      setInfo('Producto guardado');
      await abrir(d.id);
      await listar(busqueda);
      setCatalogos(await window.posAPI.productos.catalogos());
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  const ajustar = async () => {
    if (!detalle) return;
    setError(null);
    setInfo(null);
    try {
      const n = textoACantidad(nuevaExistencia);
      if (n === null) throw new Error('Captura la existencia física contada (número positivo)');
      await window.posAPI.productos.ajustarInventario(detalle.id, n, notaAjuste);
      setNotaAjuste('');
      setInfo('Inventario ajustado');
      await abrir(detalle.id);
      await listar(busqueda);
    } catch (e) {
      setError(mensajeError(e));
    }
  };

  const fijar = <K extends keyof Formulario>(campo: K, valor: Formulario[K]) =>
    setForm((f) => (f ? { ...f, [campo]: valor } : f));

  const fijarCodigo = (i: number, cambios: Partial<FilaCodigo>) =>
    setForm((f) => {
      if (!f) return f;
      const codigos = f.codigos.map((c, j) => {
        if (j === i) return { ...c, ...cambios };
        return cambios.principal ? { ...c, principal: false } : c;
      });
      return { ...f, codigos };
    });

  const unidad = catalogos?.unidades.find((u) => u.id === form?.unidadMedidaId);

  return (
    <div className="dos-columnas">
      <section className="columna">
        <div className="fila">
          <input
            autoFocus
            placeholder="Buscar por descripción, marca o código…"
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
          />
          {puedeEditar && (
            <button className="btn btn-ok fijo" onClick={nuevo}>
              Nuevo producto
            </button>
          )}
        </div>
        <div className="panel scroll" style={{ flex: 1, padding: 0 }}>
          <table className="tabla">
            <thead>
              <tr>
                <th>Producto</th>
                <th className="num">Precio</th>
                <th className="num">Existencia</th>
              </tr>
            </thead>
            <tbody>
              {lista.map((p) => (
                <tr key={p.id} className={detalle?.id === p.id ? 'sel' : undefined} onMouseDown={() => void abrir(p.id)}>
                  <td className={p.activo ? undefined : 'tenue'}>
                    {p.nombreCompleto}
                    {!p.activo && <span className="insignia">inactivo</span>}
                    <div className="tenue" style={{ fontSize: 13 }}>
                      {p.codigoPrincipal ?? 'sin código'}
                    </div>
                  </td>
                  <td className="num">
                    {formatoMoneda(p.precioVentaCentavos)}
                    {p.tipoVenta === 'granel' ? `/${p.unidadClave}` : ''}
                  </td>
                  <td className={`num${p.tipoVenta !== 'paquete' && p.inventarioActual <= p.inventarioMinimo ? ' aviso-texto' : ''}`}>
                    {p.tipoVenta === 'paquete' ? '—' : formatoCantidad(p.inventarioActual)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="columna scroll">
        {error && <div className="mensaje error">{error}</div>}
        {info && <div className="mensaje info">{info}</div>}
        {!form || !catalogos ? (
          <div className="panel vacio">Selecciona un producto o crea uno nuevo.</div>
        ) : (
          <>
            <fieldset className="panel seccion" disabled={!puedeEditar} style={{ margin: 0 }}>
              <h2>{form.id ? 'Editar producto' : 'Nuevo producto'}</h2>
              <label className="campo">
                <span>Descripción</span>
                <input maxLength={160} value={form.descripcion} onChange={(e) => fijar('descripcion', e.target.value)} />
              </label>
              <div className="rejilla-3">
                <label className="campo">
                  <span>Marca</span>
                  <input list="lista-marcas" value={form.marca} onChange={(e) => fijar('marca', e.target.value)} />
                </label>
                <label className="campo">
                  <span>Presentación</span>
                  <input placeholder="600 ml, 1 kg…" value={form.presentacion} onChange={(e) => fijar('presentacion', e.target.value)} />
                </label>
                <label className="campo">
                  <span>Departamento</span>
                  <input list="lista-deptos" value={form.departamento} onChange={(e) => fijar('departamento', e.target.value)} />
                </label>
              </div>
              <datalist id="lista-marcas">
                {catalogos.marcas.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
              <datalist id="lista-deptos">
                {catalogos.departamentos.map((d) => (
                  <option key={d} value={d} />
                ))}
              </datalist>
              <div className="rejilla-3">
                <label className="campo">
                  <span>Tipo de venta</span>
                  <select value={form.tipoVenta} onChange={(e) => fijar('tipoVenta', e.target.value as TipoVenta)}>
                    <option value="unidad">Por unidad</option>
                    <option value="granel">A granel</option>
                    <option value="paquete">Paquete</option>
                  </select>
                </label>
                <label className="campo">
                  <span>Unidad</span>
                  <select value={form.unidadMedidaId} onChange={(e) => fijar('unidadMedidaId', Number(e.target.value))}>
                    {catalogos.unidades.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.clave} · {u.nombre}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="campo">
                  <span>Impuestos</span>
                  <div className="fila" style={{ minHeight: 44 }}>
                    {catalogos.impuestos.map((i) => (
                      <label key={i.id} className="check fijo">
                        <input
                          type="checkbox"
                          checked={form.impuestoIds.includes(i.id)}
                          onChange={(e) =>
                            fijar(
                              'impuestoIds',
                              e.target.checked ? [...form.impuestoIds, i.id] : form.impuestoIds.filter((x) => x !== i.id),
                            )
                          }
                        />
                        {i.nombre}
                      </label>
                    ))}
                  </div>
                </label>
              </div>
              <div className="rejilla-3">
                <label className="campo">
                  <span>Precio de costo</span>
                  <CampoNumero valor={form.costo} onValor={(v) => fijar('costo', v)} placeholder="$0.00" />
                </label>
                <label className="campo">
                  <span>Precio de venta{form.tipoVenta === 'granel' ? ` por ${unidad?.clave ?? ''}` : ''}</span>
                  <CampoNumero valor={form.venta} onValor={(v) => fijar('venta', v)} placeholder="$0.00" />
                </label>
                <label className="campo">
                  <span>Inventario mínimo</span>
                  <CampoNumero valor={form.minimo} onValor={(v) => fijar('minimo', v)} placeholder="0" />
                </label>
              </div>
              <div className="rejilla-3">
                <label className="campo">
                  <span>Precio de mayoreo</span>
                  <CampoNumero valor={form.mayoreo} onValor={(v) => fijar('mayoreo', v)} placeholder="$0.00" />
                </label>
                <label className="campo">
                  <span>Mayoreo desde (cantidad)</span>
                  <CampoNumero valor={form.cantidadMayoreo} onValor={(v) => fijar('cantidadMayoreo', v)} placeholder="0 = sin mayoreo" />
                </label>
                {!form.id && form.tipoVenta !== 'paquete' && puedeAjustar ? (
                  <label className="campo">
                    <span>Existencia inicial</span>
                    <CampoNumero valor={form.inicial} onValor={(v) => fijar('inicial', v)} placeholder="0" />
                  </label>
                ) : (
                  <span />
                )}
              </div>
              <div className="fila">
                <label className="check fijo">
                  <input type="checkbox" checked={form.controla} disabled={form.tipoVenta === 'paquete'} onChange={(e) => fijar('controla', e.target.checked)} />
                  Controla inventario
                </label>
                <label className="check fijo">
                  <input type="checkbox" checked={form.rapido} onChange={(e) => fijar('rapido', e.target.checked)} />
                  Acceso rápido en caja
                </label>
                <label className="check fijo">
                  <input type="checkbox" checked={form.activo} onChange={(e) => fijar('activo', e.target.checked)} />
                  Activo
                </label>
              </div>

              <h3>Códigos de barras y presentaciones</h3>
              <table className="tabla">
                <thead>
                  <tr>
                    <th>Código</th>
                    <th>Presentación</th>
                    <th style={{ width: 80 }}>Factor</th>
                    <th style={{ width: 120 }}>Precio propio</th>
                    <th style={{ width: 70 }}>Principal</th>
                    <th style={{ width: 50 }} />
                  </tr>
                </thead>
                <tbody>
                  {form.codigos.map((c, i) => (
                    <tr key={c.id ?? `n${i}`}>
                      <td>
                        <input value={c.codigo} maxLength={40} onChange={(e) => fijarCodigo(i, { codigo: e.target.value })} />
                      </td>
                      <td>
                        <input value={c.presentacion} placeholder="Pieza / Caja 24" onChange={(e) => fijarCodigo(i, { presentacion: e.target.value })} />
                      </td>
                      <td>
                        <CampoNumero valor={c.factor} onValor={(v) => fijarCodigo(i, { factor: v })} />
                      </td>
                      <td>
                        <CampoNumero valor={c.precio} placeholder="auto" onValor={(v) => fijarCodigo(i, { precio: v })} />
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <input type="radio" name="principal" checked={c.principal} onChange={() => fijarCodigo(i, { principal: true })} />
                      </td>
                      <td>
                        <button
                          className="btn"
                          title="Quitar código"
                          onClick={() => fijar('codigos', form.codigos.filter((_, j) => j !== i))}
                        >
                          ×
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="fila">
                <button
                  className="btn fijo"
                  onClick={() =>
                    fijar('codigos', [
                      ...form.codigos,
                      { codigo: '', presentacion: '', factor: '1', precio: '', principal: form.codigos.length === 0 },
                    ])
                  }
                >
                  Agregar código
                </button>
                <span className="tenue" style={{ fontSize: 13 }}>
                  Factor = unidades base que descuenta (caja de 24 = 24). Precio propio vacío = factor × precio de venta.
                </span>
              </div>
              <button className="btn btn-ok btn-grande" onClick={() => void guardar()}>
                Guardar producto
              </button>
            </fieldset>

            {detalle && detalle.controlaInventario && (
              <div className="panel seccion">
                <h2>
                  Inventario: {formatoCantidad(detalle.inventarioActual)} {unidad?.clave ?? ''}
                </h2>
                {puedeAjustar && (
                  <div className="fila">
                    <CampoNumero className="fijo" style={{ width: 160 }} valor={nuevaExistencia} onValor={setNuevaExistencia} />
                    <input placeholder="Motivo del ajuste (conteo físico, merma…)" value={notaAjuste} onChange={(e) => setNotaAjuste(e.target.value)} />
                    <button className="btn fijo" onClick={() => void ajustar()}>
                      Ajustar existencia
                    </button>
                  </div>
                )}
                <table className="tabla">
                  <thead>
                    <tr>
                      <th>Fecha</th>
                      <th>Movimiento</th>
                      <th className="num">Cantidad</th>
                      <th className="num">Saldo</th>
                      <th>Usuario</th>
                    </tr>
                  </thead>
                  <tbody>
                    {kardex.slice(0, 30).map((k) => (
                      <tr key={k.id}>
                        <td>{formatoFechaHora(k.creadoEn)}</td>
                        <td>
                          {k.tipoMovimiento.replace(/_/g, ' ')}
                          {k.nota && <div className="tenue" style={{ fontSize: 13 }}>{k.nota}</div>}
                        </td>
                        <td className={`num ${k.cantidad < 0 ? 'error-texto' : 'ok-texto'}`}>{formatoCantidad(k.cantidad)}</td>
                        <td className="num">{formatoCantidad(k.stockResultante)}</td>
                        <td>{k.usuario}</td>
                      </tr>
                    ))}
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
