import { useEffect, useRef, useState } from 'react';
import { PackagePlus } from 'lucide-react';
import CampoNumero from './CampoNumero';
import Icono from './Icono';
import Modal from './Modal';
import { BuscadorRapido, HistorialRapido, conHistorial, usarBusquedaRapida, type EntradaHistorial } from './RapidoComun';
import type { ProductoListado } from '../types/pos';
import { centavosATexto, formatoCantidad, formatoMoneda, pesosACentavos, textoACantidad } from '../utils/format';
import { existenciaPrevia } from '../utils/existencia';
import { mensajeError, pitido } from '../utils/ui';

interface Props {
  /** Producto con el que abre (desde la fila seleccionada de F4); sin él abre en el buscador */
  inicial?: ProductoListado | null;
  /** `huboCambios`: se registró al menos una entrada, hay que refrescar F4 */
  onCerrar: (huboCambios: boolean) => void;
}

/** "pzas" para piezas; la clave de la unidad en minúsculas (kg, lt) para el resto */
function etiquetaUnidad(p: ProductoListado, n: number): string {
  return p.unidadClave === 'PZA' ? (n === 1 ? 'pza' : 'pzas') : p.unidadClave.toLowerCase();
}

/**
 * Entrada de mercancía en bucle: escanear o buscar → cantidad (Enter registra) → el foco vuelve al buscador.
 * La nota (proveedor / factura) se conserva mientras el modal siga abierto. El costo solo se actualiza si
 * se modifica respecto al actual. Esc: borra la búsqueda, luego vuelve del paso 2 al buscador, luego cierra.
 */
export default function RapidStockEntryModal({ inicial = null, onCerrar }: Props) {
  const b = usarBusquedaRapida();
  const [producto, setProducto] = useState<ProductoListado | null>(inicial);
  const [precargado, setPrecargado] = useState(inicial !== null);
  const [cantidad, setCantidad] = useState('');
  const [costo, setCosto] = useState(inicial && inicial.precioCostoCentavos > 0 ? centavosATexto(inicial.precioCostoCentavos) : '');
  /** Nota / proveedor: NO se limpia entre productos */
  const [nota, setNota] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [historial, setHistorial] = useState<EntradaHistorial[]>([]);
  const [guardando, setGuardando] = useState(false);
  const hubo = useRef(false);
  const campoCantidad = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (producto) campoCantidad.current?.focus();
  }, [producto]);

  const elegir = (p: ProductoListado) => {
    if (!p.controlaInventario) {
      pitido('error');
      b.reiniciar();
      setError(`${p.nombreCompleto}: no controla inventario`);
      return;
    }
    setAviso(null);
    setError(null);
    b.reiniciar();
    setPrecargado(false);
    setCantidad('');
    setCosto(p.precioCostoCentavos > 0 ? centavosATexto(p.precioCostoCentavos) : '');
    setProducto(p);
  };

  const volverABuscar = () => {
    setProducto(null);
    setPrecargado(false);
    setError(null);
  };

  const registrar = async () => {
    if (!producto || guardando) return;
    const n = textoACantidad(cantidad);
    if (n === null || n <= 0) {
      campoCantidad.current?.focus();
      return setError('Captura la cantidad que entra');
    }
    if (!producto.permiteDecimales && !Number.isInteger(n)) {
      campoCantidad.current?.focus();
      return setError('La cantidad debe ser un número entero para este producto');
    }
    const nuevoCosto = costo.trim() === '' ? null : pesosACentavos(costo);
    if (costo.trim() !== '' && nuevoCosto === null) return setError('Costo inválido');
    const cambioCosto = nuevoCosto !== null && nuevoCosto !== producto.precioCostoCentavos;
    setGuardando(true);
    setError(null);
    try {
      const d = await window.posAPI.productos.entradaCompra(producto.id, n, cambioCosto ? nuevoCosto : null, nota);
      hubo.current = true;
      const unidad = etiquetaUnidad(producto, n);
      const cantidadTexto = formatoCantidad(n, producto.permiteDecimales && !Number.isInteger(n));
      const saldo = (x: number) => formatoCantidad(x, producto.permiteDecimales && !Number.isInteger(x));
      const costoTexto = cambioCosto
        ? ` · costo ${formatoMoneda(producto.precioCostoCentavos)} → ${formatoMoneda(nuevoCosto as number)}`
        : '';
      setAviso(
        `✓ +${cantidadTexto} ${unidad} a ${producto.nombreCompleto} (Existencia: ${saldo(existenciaPrevia(d.inventarioActual, n))} → ${saldo(d.inventarioActual)})${costoTexto}`,
      );
      setHistorial((h) => conHistorial(h, `+${cantidadTexto} ${unidad} · ${producto.nombreCompleto}`));
      setProducto(null);
      setCantidad('');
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

  const alEnter = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.repeat) {
      e.preventDefault();
      void registrar();
    }
  };

  return (
    <Modal
      titulo="Entrada rápida de mercancía"
      ayuda={producto ? 'Enter registra · Esc otro producto' : '↑↓ elegir · Enter aceptar · Esc cerrar'}
      atajos={{ Escape: escape }}
      onCerrar={() => onCerrar(hubo.current)}
      pie={
        <>
          <button className="btn" onClick={() => onCerrar(hubo.current)}>
            Cerrar
          </button>
          {producto && (
            <button className="btn btn-ok" disabled={guardando} onClick={() => void registrar()}>
              <Icono de={PackagePlus} />
              Registrar entrada
            </button>
          )}
        </>
      }
    >
      {aviso && !producto && <div className="mensaje info" role="status">{aviso}</div>}
      {!producto ? (
        <>
          <BuscadorRapido b={b} detalle="existencia" onElegir={elegir} />
          {error && <div className="mensaje error">{error}</div>}
          {nota.trim() !== '' && (
            <div className="tenue">
              Nota activa: <strong>{nota.trim()}</strong>
            </div>
          )}
          <HistorialRapido titulo="Entradas de esta sesión" items={historial} />
        </>
      ) : (
        <>
          <div className="rapido-producto">
            <strong>{producto.nombreCompleto}</strong>
            <span className="sub">{producto.codigoPrincipal ?? 'sin código'}</span>
          </div>
          <div className="cobro-resumen">
            <div className="caja-dato">
              <div className="etiqueta">Existencia actual</div>
              <div className={`valor${producto.inventarioActual < 0 ? ' error-texto' : ''}`}>
                {formatoCantidad(producto.inventarioActual, producto.permiteDecimales)}
              </div>
            </div>
            <div className="caja-dato">
              <div className="etiqueta">Costo actual</div>
              <div className="valor">{formatoMoneda(producto.precioCostoCentavos)}</div>
            </div>
          </div>
          <div className="rapido-campos">
            <label className="campo">
              <span className="etiqueta-venta">Cantidad que entra ({etiquetaUnidad(producto, 2)})</span>
              <CampoNumero
                ref={campoCantidad}
                className="input-cantidad"
                placeholder="0"
                valor={cantidad}
                onValor={setCantidad}
                onFocus={(e) => e.currentTarget.select()}
                onKeyDown={alEnter}
              />
            </label>
            <label className="campo">
              <span>Costo unitario</span>
              <div className="campo-precio">
                <span className="prefijo">$</span>
                <CampoNumero valor={costo} onValor={setCosto} placeholder="0.00" onFocus={(e) => e.currentTarget.select()} onKeyDown={alEnter} />
              </div>
            </label>
          </div>
          <label className="campo">
            <span>Nota / proveedor (se conserva para el siguiente producto)</span>
            <input
              placeholder="Proveedor, factura…"
              maxLength={200}
              value={nota}
              onChange={(e) => setNota(e.target.value)}
              onKeyDown={alEnter}
            />
          </label>
          {error && <div className="mensaje error">{error}</div>}
        </>
      )}
    </Modal>
  );
}
