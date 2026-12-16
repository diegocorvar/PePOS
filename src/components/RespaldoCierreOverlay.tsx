import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, HardDriveDownload } from 'lucide-react';
import { bloquearEntrada } from '../utils/atajos';
import { formatoCantidad } from '../utils/format';

/** La barra llega a TOPE_POR_TIEMPO en RITMO_MS si la copia va al dia; el 100% solo con el respaldo escrito. */
const RITMO_MS = 2700;
const TOPE_POR_TIEMPO = 95;
/** A partir de aqui la copia va lenta: se muestra su avance real y se pide no apagar */
const LENTO_MS = 3000;

function mensaje(ok: boolean | null, ms: number, barra: number): string {
  if (ok === true) return 'Respaldo guardado correctamente. Cerrando PePOS…';
  if (ok === false) return 'No se pudo completar el respaldo. Se registró en errores.log.';
  if (ms >= LENTO_MS) return 'Finalizando escritura en disco, no apagues el equipo…';
  if (barra < 25) return 'Verificando integridad de la base de datos…';
  if (barra < 50) return 'Guardando ventas y tickets…';
  if (barra < 75) return 'Almacenando productos e inventario…';
  return 'Guardando cortes y movimientos de caja…';
}

/**
 * Pantalla opaca de respaldo al cerrar PePOS. Main decide cuando empieza y
 * cuando se cierra la ventana; aqui solo se muestra y se bloquea la interfaz.
 */
export default function RespaldoCierreOverlay() {
  const [archivo, setArchivo] = useState<string | null>(null);
  const [real, setReal] = useState(0);
  const [ok, setOk] = useState<boolean | null>(null);
  const [ms, setMs] = useState(0);
  const barraAnterior = useRef(0);
  const visible = archivo !== null;

  useEffect(
    () =>
      window.posAPI.cierre.suscribir((e) => {
        if (e.tipo === 'progreso') setReal(e.porcentaje);
        else setArchivo(e.archivo);
        if (e.tipo === 'terminado') setOk(e.ok);
      }),
    [],
  );

  useEffect(() => {
    if (!visible) return;
    bloquearEntrada();
    // Sin foco ni clics en nada de lo que queda debajo
    const raiz = document.getElementById('root');
    if (raiz) raiz.inert = true;
    requestAnimationFrame(() => void window.posAPI.cierre.pantallaLista().catch(() => undefined));
  }, [visible]);

  useEffect(() => {
    if (!visible || ok !== null) return;
    const inicio = performance.now();
    const reloj = window.setInterval(() => setMs(performance.now() - inicio), 100);
    return () => window.clearInterval(reloj);
  }, [visible, ok]);

  if (!visible) return null;

  // Nunca retrocede; si la copia fallo se queda donde iba
  if (ok === true) barraAnterior.current = 100;
  else if (ok === null) {
    barraAnterior.current = Math.max(barraAnterior.current, Math.min((ms / RITMO_MS) * TOPE_POR_TIEMPO, real * (TOPE_POR_TIEMPO / 100)));
  }
  const barra = barraAnterior.current;
  const lento = ok === null && ms >= LENTO_MS;
  const estado = ok === null ? '' : ok ? ' listo' : ' fallo';

  return createPortal(
    <div className="cierre">
      <div className={`cierre-tarjeta${estado}`} role="alertdialog" aria-modal="true" aria-labelledby="cierre-titulo">
        {ok === null && <HardDriveDownload size={44} strokeWidth={2} aria-hidden="true" />}
        {ok === true && <CheckCircle2 size={44} strokeWidth={2} aria-hidden="true" />}
        {ok === false && <AlertTriangle size={44} strokeWidth={2} aria-hidden="true" />}
        <h2 id="cierre-titulo">{ok === null ? 'Creando respaldo de seguridad' : ok ? 'Respaldo completado' : 'Aviso de respaldo'}</h2>
        <p className="cierre-archivo">
          {ok === true && '✓ Respaldo guardado ('}
          <span>{archivo}</span>
          {ok === true && ')'}
        </p>
        <p className="cierre-estado" role="status">
          {mensaje(ok, ms, barra)}
        </p>
        <div
          className="cierre-barra"
          role="progressbar"
          aria-label="Avance del respaldo"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.floor(barra)}
        >
          <div style={{ width: `${barra}%` }} />
        </div>
        <p className="cierre-nota">{lento && `${formatoCantidad(Math.floor(real))}% copiado · No cierres ni apagues el equipo.`}</p>
      </div>
    </div>,
    document.body,
  );
}
