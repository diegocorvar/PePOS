import { useEffect, useMemo, useRef, useState } from 'react';
import { Save } from 'lucide-react';
import CampoNumero from './CampoNumero';
import Icono from './Icono';
import Modal from './Modal';
import { BuscadorRapido, HistorialRapido, conHistorial, usarBusquedaRapida, type EntradaHistorial } from './RapidoComun';
import type { ProductoListado } from '../types/pos';
import { centavosATexto, formatoMoneda, pesosACentavos } from '../utils/format';
import { calcularGanancia } from '../utils/ganancia';
import { mensajeError } from '../utils/ui';

interface Props {
  /** Producto con el que abre (desde la fila seleccionada de F4); sin él abre en el buscador */
  inicial?: ProductoListado | null;
  /** `huboCambios`: se guardó al menos un precio, hay que refrescar F4 */
  onCerrar: (huboCambios: boolean) => void;
}

/**
 * Cambiar precios en bucle: escanear o buscar → costo (Enter) → venta (Enter guarda) → el foco vuelve al
 * buscador sin cerrar el modal. Esc: borra la búsqueda, luego vuelve del paso 2 al buscador, luego cierra.
 */
export default function RapidPriceModal({ inicial = null, onCerrar }: Props) {
  const b = usarBusquedaRapida();
  const [producto, setProducto] = useState<ProductoListado | null>(inicial);
  /** Abrió con un producto y aún no usó el buscador: Esc cierra en lugar de volver */
  const [precargado, setPrecargado] = useState(inicial !== null);
  const [costo, setCosto] = useState(inicial && inicial.precioCostoCentavos > 0 ? centavosATexto(inicial.precioCostoCentavos) : '');
  const [venta, setVenta] = useState(inicial ? centavosATexto(inicial.precioVentaCentavos) : '');
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [historial, setHistorial] = useState<EntradaHistorial[]>([]);
  const [guardando, setGuardando] = useState(false);
  const hubo = useRef(false);
  const campoCosto = useRef<HTMLInputElement>(null);
  const campoVenta = useRef<HTMLInputElement>(null);

  const cargar = (p: ProductoListado) => {
    setProducto(p);
    setCosto(p.precioCostoCentavos > 0 ? centavosATexto(p.precioCostoCentavos) : '');
    setVenta(centavosATexto(p.precioVentaCentavos));
    setError(null);
  };

  // Con el producto precargado (o recién elegido) el foco va al costo, con el texto seleccionado
  useEffect(() => {
    if (!producto) return;
    campoCosto.current?.focus();
    campoCosto.current?.select();
  }, [producto]);

  const costoCentavos = costo.trim() === '' ? 0 : pesosACentavos(costo);
  const ventaCentavos = venta.trim() === '' ? null : pesosACentavos(venta);
  const ganancia = useMemo(
    () => (costoCentavos === null ? null : calcularGanancia(costoCentavos, ventaCentavos)),
    [costoCentavos, ventaCentavos],
  );

  const volverABuscar = () => {
    setProducto(null);
    setPrecargado(false);
    setError(null);
  };

  const guardar = async () => {
    if (!producto || guardando) return;
    if (costoCentavos === null) return setError('Costo inválido');
    if (ventaCentavos === null || ventaCentavos <= 0) {
      campoVenta.current?.focus();
      return setError('Captura el precio de venta');
    }
    setGuardando(true);
    setError(null);
    try {
      const cambioVenta = ventaCentavos !== producto.precioVentaCentavos;
      const cambioCosto = costoCentavos !== producto.precioCostoCentavos;
      if (cambioVenta || cambioCosto) {
        await window.posAPI.productos.cambiarPrecios(producto.id, costoCentavos, ventaCentavos);
        hubo.current = true;
      }
      const costoTexto = cambioCosto
        ? ` · costo ${formatoMoneda(producto.precioCostoCentavos)} → ${formatoMoneda(costoCentavos)}`
        : '';
      const texto = !cambioVenta && !cambioCosto
        ? `Sin cambios: ${producto.nombreCompleto} (${formatoMoneda(ventaCentavos)})`
        : `Actualizado: ${producto.nombreCompleto} (${formatoMoneda(producto.precioVentaCentavos)} → ${formatoMoneda(ventaCentavos)})${costoTexto}`;
      setAviso(`✓ ${texto}`);
      if (cambioVenta || cambioCosto) setHistorial((h) => conHistorial(h, texto));
      // Siguiente producto: se limpia y el buscador (que se vuelve a montar) toma el foco
      setProducto(null);
      setPrecargado(false);
      b.reiniciar();
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setGuardando(false);
    }
  };

  const escape = () => {
    if (producto) {
      if (precargado) onCerrar(hubo.current);
      else volverABuscar();
    } else if (b.conTexto) b.reiniciar();
    else onCerrar(hubo.current);
  };

  return (
    <Modal
      titulo="Cambiar precios"
      ayuda={producto ? 'Enter siguiente · Esc otro producto' : '↑↓ elegir · Enter aceptar · Esc cerrar'}
      atajos={{ Escape: escape }}
      onCerrar={() => onCerrar(hubo.current)}
      pie={
        <>
          <button className="btn" onClick={() => onCerrar(hubo.current)}>
            Cerrar
          </button>
          {producto && (
            <button className="btn btn-ok" disabled={guardando} onClick={() => void guardar()}>
              <Icono de={Save} />
              Guardar precio
            </button>
          )}
        </>
      }
    >
      {aviso && !producto && <div className="mensaje info" role="status">{aviso}</div>}
      {!producto ? (
        <>
          <BuscadorRapido
            b={b}
            detalle="precios"
            onElegir={(p) => {
              setAviso(null);
              b.reiniciar();
              setPrecargado(false);
              cargar(p);
            }}
          />
          <HistorialRapido titulo="Últimos cambios de esta sesión" items={historial} />
        </>
      ) : (
        <>
          <div className="rapido-producto">
            <strong>{producto.nombreCompleto}</strong>
            <span className="sub">{producto.codigoPrincipal ?? 'sin código'}</span>
          </div>
          <div className="rapido-campos">
            <label className="campo">
              <span>Precio de compra / costo</span>
              <div className="campo-precio">
                <span className="prefijo">$</span>
                <CampoNumero
                  ref={campoCosto}
                  valor={costo}
                  onValor={setCosto}
                  placeholder="0.00"
                  onFocus={(e) => e.currentTarget.select()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.repeat) {
                      e.preventDefault();
                      campoVenta.current?.focus();
                    }
                  }}
                />
              </div>
            </label>
            <label className="campo">
              <span className="etiqueta-venta">
                Precio de venta{producto.tipoVenta === 'granel' ? ` por ${producto.unidadClave}` : ''}
              </span>
              <div className="campo-precio">
                <span className="prefijo">$</span>
                <CampoNumero
                  ref={campoVenta}
                  className="venta"
                  valor={venta}
                  onValor={setVenta}
                  placeholder="0.00"
                  onFocus={(e) => e.currentTarget.select()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.repeat) {
                      e.preventDefault();
                      void guardar();
                    }
                  }}
                />
              </div>
            </label>
          </div>
          <div className={`ganancia${!ganancia ? ' neutra' : ganancia.perdida ? ' perdida' : ''}`} aria-live="polite">
            {!ganancia ? (
              'Captura el precio de venta'
            ) : ganancia.perdida ? (
              <>
                {ganancia.texto}
                <span className="ganancia-pct">· vende al costo o por debajo</span>
              </>
            ) : ganancia.sinCosto ? (
              <>
                {ganancia.texto}
                <span className="ganancia-pct">· sin costo capturado</span>
              </>
            ) : (
              <>
                {ganancia.texto}
                <span className="ganancia-pct">· {ganancia.porcentaje} ganancia</span>
              </>
            )}
          </div>
          {error && <div className="mensaje error">{error}</div>}
        </>
      )}
      {error && !producto && <div className="mensaje error">{error}</div>}
    </Modal>
  );
}
