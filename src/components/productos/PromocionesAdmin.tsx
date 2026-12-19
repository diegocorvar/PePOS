import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pencil, Save, Search, Trash2, X } from 'lucide-react';
import type { ProductoBusqueda, ProductoPromocion, Promocion, Sesion } from '../../types/pos';
import { cantidadATexto, centavosATexto, formatoCantidad, formatoMoneda, pesosACentavos, textoACantidad } from '../../utils/format';
import { mensajeError, normalizarBusqueda } from '../../utils/ui';
import { usarDatosSync } from '../../utils/datosSync';
import { avisar } from '../../utils/toasts';
import {
  MAX_NOMBRE_PROMOCION,
  promocionBajoCosto,
  validarPromocion,
  type CampoPromocion,
  type ErrorPromocion,
} from '../../utils/promociones';
import { usarConfirmacion } from '../ConfirmModal';
import CampoNumero from '../CampoNumero';
import Icono from '../Icono';
import BuscarProductoPromoModal from './BuscarProductoPromoModal';

interface Borrador {
  id?: number;
  nombre: string;
  producto: ProductoPromocion | null;
  desde: string;
  hasta: string;
  precio: string;
}

const VACIO: Borrador = { nombre: '', producto: null, desde: '', hasta: '', precio: '' };

function aBorrador(p: Promocion, producto: ProductoPromocion | null): Borrador {
  return {
    id: p.id,
    nombre: p.nombre ?? '',
    producto,
    desde: p.porPeso ? cantidadATexto(p.desde) : String(p.desde),
    hasta: p.hasta === null ? '' : p.porPeso ? cantidadATexto(p.hasta) : String(p.hasta),
    precio: centavosATexto(p.precioCentavos),
  };
}

function cantidad(texto: string): number | null {
  return texto.trim() === '' ? null : textoACantidad(texto);
}

/** Texto con unidad: «3 pzas», «1.500 kg» */
function conUnidad(n: number, porPeso: boolean, unidad: string): string {
  return `${formatoCantidad(n, porPeso)} ${porPeso ? unidad.toLowerCase() : n === 1 ? 'pza' : 'pzas'}`;
}

/**
 * F3 > Promociones: precio por cantidad de un producto (tabla promociones_cantidad, que ya viaja en la ficha).
 * F1 la aplica sola cuando la cantidad de la linea cae en el rango; un codigo con precio propio la ignora y,
 * dentro del rango, manda sobre el mayoreo automatico. Eliminar es baja logica.
 */
export default function PromocionesAdmin({ sesion, onCaptura }: { sesion: Sesion; onCaptura: (sinGuardar: boolean) => void }) {
  const puedeEditar = sesion.permisos.includes('productos.editar');
  const [lista, setLista] = useState<Promocion[] | null>(null);
  const [filtro, setFiltro] = useState('');
  const [b, setB] = useState<Borrador>(VACIO);
  /** Como se abrio la captura (vacia o una promocion a editar): distinto de esto = sin guardar */
  const [base, setBase] = useState<Borrador>(VACIO);
  const [error, setError] = useState<ErrorPromocion | null>(null);
  const [errorLista, setErrorLista] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [buscando, setBuscando] = useState<string | null>(null);
  const [textoProducto, setTextoProducto] = useState('');
  const { confirmar, dialogo } = usarConfirmacion();
  const vigente = useRef(true);
  const nombreRef = useRef<HTMLInputElement>(null);
  const productoRef = useRef<HTMLInputElement>(null);
  const desdeRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLDivElement>(null);

  const cargar = useCallback(() => {
    window.posAPI.promociones
      .listar()
      .then((l) => {
        if (!vigente.current) return;
        setLista(l);
        setErrorLista(null);
      })
      .catch((e) => vigente.current && setErrorLista(mensajeError(e)));
  }, []);

  useEffect(() => {
    vigente.current = true;
    cargar();
    return () => {
      vigente.current = false;
    };
  }, [cargar]);

  // Otra caja cambio el catalogo: se recarga la tabla y los datos del producto elegido (precios, rangos), sin tocar lo capturado
  const productoId = b.producto?.productoId ?? null;
  usarDatosSync(['catalogo'], () => {
    cargar();
    if (productoId === null) return;
    window.posAPI.promociones
      .producto(productoId)
      .then((p) => vigente.current && setB((x) => (x.producto?.productoId === productoId ? { ...x, producto: p ?? x.producto } : x)))
      .catch(() => undefined);
  });

  const cambiar = (parcial: Partial<Borrador>) => {
    setB((x) => ({ ...x, ...parcial }));
    setError(null);
  };

  const elegirProducto = async (p: ProductoBusqueda) => {
    setBuscando(null);
    try {
      const datos = await window.posAPI.promociones.producto(p.productoId);
      if (!datos) throw new Error('El producto ya no existe');
      cambiar({ producto: datos });
      setTextoProducto('');
      window.setTimeout(() => desdeRef.current?.focus(), 0);
    } catch (e) {
      setError({ campo: 'producto', mensaje: mensajeError(e) });
    }
  };

  /** Enter en el campo de producto: un codigo escaneado con una sola coincidencia se usa directo; si no, se abre el buscador */
  const buscarProducto = async () => {
    const t = textoProducto.trim();
    if (t === '') return setBuscando('');
    try {
      const r = await window.posAPI.productos.buscar(t);
      if (r.length === 1 && /^\d{4,}$/.test(t)) return void elegirProducto(r[0]);
      setBuscando(t);
    } catch (e) {
      setError({ campo: 'producto', mensaje: mensajeError(e) });
    }
  };

  const prod = b.producto;
  const porPeso = prod?.porPeso ?? false;
  const precioCentavos = pesosACentavos(b.precio);
  const hayCambios = b.id !== undefined || b.nombre !== '' || prod !== null || b.desde !== '' || b.hasta !== '' || b.precio !== '';

  const huella = (x: Borrador) => JSON.stringify([x.id, x.nombre, x.producto?.productoId, x.desde, x.hasta, x.precio]);
  const sinGuardar = huella(b) !== huella(base);
  useEffect(() => onCaptura(sinGuardar), [sinGuardar, onCaptura]);
  useEffect(() => () => onCaptura(false), [onCaptura]);

  const limpiar = () => {
    setB(VACIO);
    setBase(VACIO);
    setTextoProducto('');
    setError(null);
    window.setTimeout(() => nombreRef.current?.focus(), 0);
  };

  const guardar = async () => {
    if (ocupado || !puedeEditar) return;
    if (!prod) return setError({ campo: 'producto', mensaje: 'Elige el producto (escanea el código o búscalo)' });
    const desde = cantidad(b.desde);
    const hasta = cantidad(b.hasta);
    if (desde === null) return setError({ campo: 'desde', mensaje: 'Captura «Desde» (cantidad mínima de la promoción)' });
    if (b.hasta.trim() !== '' && hasta === null) return setError({ campo: 'hasta', mensaje: '«Hasta» no es una cantidad válida' });
    if (precioCentavos === null) return setError({ campo: 'precio', mensaje: 'Captura el precio unitario de la promoción' });
    const datos = { id: b.id, nombre: b.nombre, productoId: prod.productoId, desde, hasta, precioCentavos };
    const otras = prod.promociones.map((r) => ({ id: r.id, desde: r.desde, hasta: r.hasta }));
    const e = validarPromocion(datos, porPeso, otras, (n) => formatoCantidad(n, porPeso));
    if (e) return setError(e);
    setOcupado(true);
    try {
      const guardada = await window.posAPI.promociones.guardar(datos);
      avisar('exito', b.id === undefined ? `Promoción «${guardada.nombre}» guardada` : `Cambios de «${guardada.nombre}» guardados`);
      limpiar();
      cargar();
    } catch (err) {
      setError({ campo: 'desde', mensaje: mensajeError(err) });
    } finally {
      setOcupado(false);
    }
  };

  const editar = async (p: Promocion) => {
    if (hayCambios && b.id !== p.id) {
      const ok = await confirmar({
        titulo: 'Descartar captura',
        mensaje: 'La promoción que estás capturando no se ha guardado. ¿Descartarla y editar otra?',
        confirmar: 'Descartar',
        cancelar: 'Seguir editando',
        peligro: true,
      });
      if (!ok) return;
    }
    try {
      const producto = await window.posAPI.promociones.producto(p.productoId);
      const cargada = aBorrador(p, producto);
      setB(cargada);
      setBase(cargada);
      setTextoProducto('');
      setError(null);
      formRef.current?.scrollIntoView({ block: 'nearest' });
      window.setTimeout(() => nombreRef.current?.focus(), 0);
    } catch (e) {
      setErrorLista(mensajeError(e));
    }
  };

  const eliminar = async (p: Promocion) => {
    const ok = await confirmar({
      titulo: 'Eliminar promoción',
      mensaje: `Se eliminará «${p.nombre ?? 'sin nombre'}» de ${p.producto}. Las ventas que ya la usaron no cambian.`,
      confirmar: 'Eliminar',
      peligro: true,
    });
    if (!ok) return;
    try {
      await window.posAPI.promociones.eliminar(p.id);
      avisar('exito', `Promoción «${p.nombre ?? 'sin nombre'}» eliminada`);
      if (b.id === p.id) limpiar();
      cargar();
    } catch (e) {
      setErrorLista(mensajeError(e));
      cargar();
    }
  };

  const visibles = useMemo(() => {
    const clave = normalizarBusqueda(filtro);
    if (!lista || clave === '') return lista ?? [];
    return lista.filter((p) => normalizarBusqueda(`${p.nombre ?? ''} ${p.producto} ${p.codigoPrincipal ?? ''}`).includes(clave));
  }, [lista, filtro]);

  const marca = (campo: CampoPromocion) => (error?.campo === campo ? 'campo con-error' : 'campo');
  const alEnter = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.repeat) {
      e.preventDefault();
      void guardar();
    }
  };
  const pasoCantidad = porPeso ? '0.500' : '3';
  const bajoCosto = prod !== null && precioCentavos !== null && promocionBajoCosto(precioCentavos, prod.precioCostoCentavos);
  const sinDescuento = prod !== null && precioCentavos !== null && precioCentavos >= prod.precioVentaCentavos;

  return (
    <div className="pagina-scroll promos">
      {puedeEditar && (
        <section ref={formRef} className="panel seccion promo-form" aria-label="Promoción">
          <h2>{b.id === undefined ? 'Nueva promoción' : 'Editar promoción'}</h2>
          <div className="promo-campos">
            <label className={`${marca('nombre')} promo-nombre`}>
              <span>Nombre</span>
              <input
                ref={nombreRef}
                autoFocus
                maxLength={MAX_NOMBRE_PROMOCION}
                placeholder="Ej. 3 o más refrescos"
                value={b.nombre}
                onChange={(e) => cambiar({ nombre: e.target.value })}
                onKeyDown={alEnter}
              />
            </label>
            <div className={`${marca('producto')} promo-producto`}>
              <span>Producto / código</span>
              <div className="promo-producto-fila">
                <input
                  ref={productoRef}
                  aria-label="Producto o código"
                  placeholder={prod ? 'Escanea o busca otro producto…' : 'Escanea el código o escribe y pulsa Enter'}
                  maxLength={100}
                  value={textoProducto}
                  onChange={(e) => {
                    setTextoProducto(e.target.value);
                    setError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' || e.repeat) return;
                    e.preventDefault();
                    void buscarProducto();
                  }}
                />
                <button type="button" className="btn" onClick={() => setBuscando(textoProducto.trim())}>
                  <Icono de={Search} />
                  Buscar
                </button>
              </div>
              {prod && (
                <div className="promo-elegido">
                  <strong>{prod.nombreCompleto}</strong>
                  <span className="tenue">{prod.codigoPrincipal ?? 'Sin código'}</span>
                  {!prod.activo && <span className="insignia inactivo">Inactivo</span>}
                </div>
              )}
            </div>
            <label className={marca('desde')}>
              <span>Desde ({porPeso ? prod?.unidadClave.toLowerCase() : 'pzas'})</span>
              <CampoNumero
                ref={desdeRef}
                placeholder={pasoCantidad}
                valor={b.desde}
                onValor={(v) => cambiar({ desde: v })}
                onKeyDown={alEnter}
              />
            </label>
            <label className={marca('hasta')}>
              <span>Hasta (vacío = en adelante)</span>
              <CampoNumero placeholder="en adelante" valor={b.hasta} onValor={(v) => cambiar({ hasta: v })} onKeyDown={alEnter} />
            </label>
            <label className={marca('precio')}>
              <span>Precio unitario de promoción{porPeso && prod ? ` (por ${prod.unidadClave.toLowerCase()})` : ''}</span>
              <CampoNumero placeholder="$0.00" valor={b.precio} onValor={(v) => cambiar({ precio: v })} onKeyDown={alEnter} />
            </label>
          </div>
          {prod && (
            <div className="promo-referencia">
              <span>
                Precio normal <strong className="num">{formatoMoneda(prod.precioVentaCentavos)}</strong>
              </span>
              <span>
                Precio costo <strong className="num">{formatoMoneda(prod.precioCostoCentavos)}</strong>
              </span>
              <span className="tenue">
                {prod.precioMayoreoCentavos > 0
                  ? prod.cantidadMayoreo > 0
                    ? `Mayoreo ${formatoMoneda(prod.precioMayoreoCentavos)} desde ${conUnidad(prod.cantidadMayoreo, porPeso, prod.unidadClave)}: dentro del rango de la promoción manda la promoción`
                    : `Mayoreo ${formatoMoneda(prod.precioMayoreoCentavos)} solo manual (F11)`
                  : 'Sin precio de mayoreo'}
              </span>
            </div>
          )}
          {bajoCosto && <div className="mensaje aviso">El precio de promoción queda por debajo del costo ({formatoMoneda(prod!.precioCostoCentavos)}).</div>}
          {!bajoCosto && sinDescuento && <div className="mensaje aviso">El precio de promoción no es menor que el precio normal.</div>}
          <div className="promo-pie">
            {error && (
              <div className="mensaje error" role="alert">
                {error.mensaje}
              </div>
            )}
            <div className="promo-botones">
              {b.id !== undefined && (
                <button type="button" className="btn" onClick={limpiar}>
                  <Icono de={X} />
                  Cancelar edición
                </button>
              )}
              <button type="button" className="btn btn-ok" disabled={ocupado} onClick={() => void guardar()}>
                <Icono de={Save} />
                {b.id === undefined ? 'Guardar promoción' : 'Guardar cambios'}
              </button>
            </div>
          </div>
        </section>
      )}

      <section className="panel seccion promo-lista" aria-label="Promociones activas">
        <header className="promo-cabecera">
          <h2>Promociones activas</h2>
          <span className="tenue num">{lista ? lista.length : '…'}</span>
          <input
            className="promo-filtro"
            data-buscador
            aria-label="Filtrar promociones"
            placeholder="Filtrar por nombre, producto o código…"
            value={filtro}
            onChange={(e) => setFiltro(e.target.value)}
          />
        </header>
        {errorLista && <div className="mensaje error">{errorLista}</div>}
        {lista && visibles.length === 0 ? (
          <div className="vacio tenue">{lista.length === 0 ? 'Aún no hay promociones' : 'Sin coincidencias'}</div>
        ) : (
          <table className="tabla tabla-promos">
            <thead>
              <tr>
                <th>Nombre</th>
                <th>Producto / código</th>
                <th className="num">Desde</th>
                <th className="num">Hasta</th>
                <th className="num">Precio promoción</th>
                {puedeEditar && <th aria-label="Acciones" />}
              </tr>
            </thead>
            <tbody>
              {visibles.map((p) => (
                <tr key={p.id} className={b.id === p.id ? 'sel' : undefined}>
                  <td>{p.nombre ?? <span className="tenue">Sin nombre</span>}</td>
                  <td>
                    <div>{p.producto}</div>
                    <div className="tenue promo-codigo">
                      {p.codigoPrincipal ?? 'Sin código'}
                      {!p.productoActivo && <span className="insignia inactivo">Inactivo</span>}
                    </div>
                  </td>
                  <td className="num">{conUnidad(p.desde, p.porPeso, p.unidadClave)}</td>
                  <td className="num">{p.hasta === null ? <span className="tenue">en adelante</span> : conUnidad(p.hasta, p.porPeso, p.unidadClave)}</td>
                  <td className="num">
                    {formatoMoneda(p.precioCentavos)}
                    {p.porPeso ? `/${p.unidadClave.toLowerCase()}` : ''}
                    <div className="tenue promo-normal">normal {formatoMoneda(p.precioVentaCentavos)}</div>
                  </td>
                  {puedeEditar && (
                    <td className="promo-acciones">
                      <button className="btn btn-icono" title="Editar" aria-label={`Editar ${p.nombre ?? 'promoción'}`} onClick={() => void editar(p)}>
                        <Icono de={Pencil} />
                      </button>
                      <button className="btn btn-icono" title="Eliminar" aria-label={`Eliminar ${p.nombre ?? 'promoción'}`} onClick={() => void eliminar(p)}>
                        <Icono de={Trash2} tono="rojo" />
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {buscando !== null && (
        <BuscarProductoPromoModal
          textoInicial={buscando}
          onElegir={(p) => void elegirProducto(p)}
          onCerrar={() => {
            setBuscando(null);
            window.setTimeout(() => productoRef.current?.focus(), 0);
          }}
        />
      )}
      {dialogo}
    </div>
  );
}
