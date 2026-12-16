import { useEffect, useState } from 'react';
import { Printer, RefreshCw } from 'lucide-react';
import CampoDiferido from './CampoDiferido';
import Icono from '../Icono';
import type { AjustesImpresora, ImpresoraDetectada, ModoImpresion, TipoImpresora } from '../../types/pos';
import { columnasFuenteA, columnasFuenteB, FUENTES_TICKET, MAXIMO_COLUMNAS, MINIMO_COLUMNAS } from '../../utils/papel';
import { mensajeError } from '../../utils/ui';

const PREAJUSTES: { etiqueta: string; anchoPapel: 58 | 80; columnas: number }[] = [
  { etiqueta: '58 mm (32)', anchoPapel: 58, columnas: 32 },
  { etiqueta: '58 mm (35)', anchoPapel: 58, columnas: 35 },
  { etiqueta: '80 mm (48)', anchoPapel: 80, columnas: 48 },
];

type Aviso = { tipo: 'info' | 'error'; texto: string } | null;

interface Props {
  ajustes: AjustesImpresora;
  /** null mientras se detectan */
  impresoras: ImpresoraDetectada[] | null;
  onGuardar: (cambios: Partial<AjustesImpresora>) => Promise<void>;
  onDetectar: () => void;
}

/** Impresora de tickets: cual es, como se le habla y como sale el ticket. */
export default function ImpresoraAjustes({ ajustes: a, impresoras, onGuardar, onDetectar }: Props) {
  const [aviso, setAviso] = useState<Aviso>(null);
  const [probando, setProbando] = useState(false);
  useEffect(() => setAviso(null), [a]);

  const instalada = a.tipo === 'windows' || a.tipo === 'ninguna';
  const elegida = a.tipo === 'windows' ? a.destino : '';
  const detectada = impresoras?.find((p) => p.name === elegida);
  const compartida = elegida.startsWith('\\\\');
  const perdida = elegida !== '' && !compartida && impresoras !== null && !detectada;
  const raw = !instalada || a.modo === 'raw' || compartida;
  const fuenteB = a.columnas > columnasFuenteA(a.anchoPapel);
  const noCabe = a.columnas > columnasFuenteB(a.anchoPapel);

  const probar = async () => {
    setProbando(true);
    setAviso(null);
    try {
      setAviso({ tipo: 'info', texto: await window.posAPI.impresoras.probarTicket() });
    } catch (e) {
      setAviso({ tipo: 'error', texto: mensajeError(e) });
    } finally {
      setProbando(false);
    }
  };

  const numero = (texto: string, campo: 'columnas' | 'tamanoFuente') => {
    const n = Number(texto);
    if (texto.trim() !== '' && Number.isFinite(n)) void onGuardar({ [campo]: n });
  };

  return (
    <div className="panel seccion">
      <h2>
        <Icono de={Printer} /> Impresora de tickets
      </h2>
      <span className="tenue">Los cambios se guardan al momento.</span>

      <label className="campo">
        <span>Conexión</span>
        <select
          value={instalada ? 'windows' : a.tipo}
          onChange={(e) => void onGuardar({ tipo: e.target.value === 'windows' ? 'ninguna' : (e.target.value as TipoImpresora), destino: '' })}
        >
          <option value="windows">Impresora instalada en Windows (USB)</option>
          <option value="red">Impresora de red (TCP 9100)</option>
          <option value="archivo">Archivo (pruebas)</option>
        </select>
      </label>

      {instalada ? (
        <>
          <div className="campo">
            <span>
              Impresora
              {detectada?.isDefault && <em className="etiqueta-predeterminada">Predeterminada del sistema</em>}
            </span>
            <div className="fila envuelve">
              <select
                aria-label="Impresora"
                value={elegida}
                onChange={(e) => void onGuardar({ tipo: e.target.value ? 'windows' : 'ninguna', destino: e.target.value })}
              >
                <option value="">- Ninguna -</option>
                {elegida !== '' && !detectada && <option value={elegida}>{elegida}</option>}
                {impresoras?.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.displayName}
                    {p.isDefault ? ' (predeterminada)' : ''}
                  </option>
                ))}
              </select>
              <button className="btn fijo" disabled={impresoras === null} onClick={onDetectar}>
                <Icono de={RefreshCw} />
                Detectar impresoras
              </button>
            </div>
          </div>
          {perdida && (
            <div className="mensaje aviso" role="alert">
              «{elegida}»: No detectada actualmente en Windows. Revisa el cable o el controlador, o elige otra.
            </div>
          )}
        </>
      ) : (
        <label className="campo">
          <span>{a.tipo === 'red' ? 'IP y puerto, ej. 192.168.1.50:9100' : 'Archivo donde se guardan los bytes'}</span>
          <CampoDiferido maxLength={260} valor={a.destino} onConfirmar={(destino) => void onGuardar({ destino })} />
        </label>
      )}

      <h3>Formato del ticket</h3>
      <div className="rejilla-2">
        <label className="campo">
          <span>Columnas</span>
          <CampoDiferido
            type="number"
            min={MINIMO_COLUMNAS}
            max={MAXIMO_COLUMNAS}
            valor={String(a.columnas)}
            onConfirmar={(v) => numero(v, 'columnas')}
          />
        </label>
        <label className="campo">
          <span>Ancho de papel</span>
          <select value={a.anchoPapel} onChange={(e) => void onGuardar({ anchoPapel: e.target.value === '80' ? 80 : 58 })}>
            <option value={58}>58 mm</option>
            <option value={80}>80 mm</option>
          </select>
        </label>
      </div>
      <div className="preajustes">
        {PREAJUSTES.map((p) => {
          const activo = p.columnas === a.columnas && p.anchoPapel === a.anchoPapel;
          return (
            <button
              key={p.etiqueta}
              className={`btn${activo ? ' activa' : ''}`}
              aria-pressed={activo}
              onClick={() => void onGuardar({ anchoPapel: p.anchoPapel, columnas: p.columnas })}
            >
              {p.etiqueta}
            </button>
          );
        })}
      </div>

      {instalada && !compartida && (
        <label className="campo">
          <span>Modo de impresión</span>
          <select value={a.modo} onChange={(e) => void onGuardar({ modo: e.target.value as ModoImpresion })}>
            <option value="raw">Texto directo / ESC-POS (RAW)</option>
            <option value="grafico">Gráfico Windows (silencioso)</option>
          </select>
        </label>
      )}
      <div className="rejilla-2">
        <label className="campo">
          <span>Fuente normal</span>
          <select value={a.fuente} disabled={raw} onChange={(e) => void onGuardar({ fuente: e.target.value as AjustesImpresora['fuente'] })}>
            {FUENTES_TICKET.map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        </label>
        <label className="campo">
          <span>Tamaño de fuente</span>
          <CampoDiferido type="number" min={6} max={14} disabled={raw} valor={String(a.tamanoFuente)} onConfirmar={(v) => numero(v, 'tamanoFuente')} />
        </label>
      </div>
      <span className="tenue nota">
        {raw
          ? `RAW usa la fuente interna de la impresora${fuenteB ? `: con ${a.columnas} columnas, la angosta (B)` : ''}. Es el modo más rápido.`
          : 'Si las columnas no caben con ese tamaño, la letra se reduce hasta que quepan.'}
      </span>
      {raw && noCabe && (
        <div className="mensaje aviso">
          En papel de {a.anchoPapel} mm caben como máximo {columnasFuenteB(a.anchoPapel)} columnas: las líneas se partirán.
        </div>
      )}

      <label className="check">
        <input type="checkbox" checked={a.fuenteNormalTotales} onChange={(e) => void onGuardar({ fuenteNormalTotales: e.target.checked })} />
        Usar fuente "normal" para los totales
      </label>
      <label className="check">
        <input type="checkbox" checked={a.negritas} onChange={(e) => void onGuardar({ negritas: e.target.checked })} />
        Poner todas las letras en negritas
      </label>
      <label className="check">
        <input type="checkbox" checked={a.cortarPapel} onChange={(e) => void onGuardar({ cortarPapel: e.target.checked })} />
        Cortar papel al terminar
      </label>

      <button className="btn btn-grande" disabled={probando || a.tipo === 'ninguna' || !a.destino} onClick={() => void probar()}>
        <Icono de={Printer} />
        {probando ? 'Enviando…' : 'Imprimir ticket de prueba'}
      </button>
      {aviso && (
        <div className={`mensaje ${aviso.tipo}`} role="status">
          {aviso.texto}
        </div>
      )}
    </div>
  );
}
