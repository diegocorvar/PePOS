// =====================================================================
// Formateadores estrictos es-MX / MXN.
// El SO destino tiene configuracion regional de Espana: NUNCA usar el
// locale por defecto. Las instancias Intl se crean una sola vez (crearlas
// es costoso en CPUs antiguas).
// Se usa tanto en el renderer como en el proceso main (tickets impresos).
// =====================================================================

export const LOCALE = 'es-MX';
export const MONEDA = 'MXN';

const fmtMoneda = new Intl.NumberFormat(LOCALE, {
  style: 'currency',
  currency: MONEDA,
  currencyDisplay: 'narrowSymbol',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const fmtMonedaEntera = new Intl.NumberFormat(LOCALE, {
  style: 'currency',
  currency: MONEDA,
  currencyDisplay: 'narrowSymbol',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

const fmtNumero2 = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtCantidad = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 0, maximumFractionDigits: 3 });
const fmtCantidadGranel = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 3, maximumFractionDigits: 3 });

const fmtFechaHora = new Intl.DateTimeFormat(LOCALE, {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const fmtFecha = new Intl.DateTimeFormat(LOCALE, { day: '2-digit', month: '2-digit', year: 'numeric' });
const fmtHora = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit', hour12: false });

/** 123456 -> "$1,234.56" */
export function formatoMoneda(centavos: number): string {
  return fmtMoneda.format(centavos / 100);
}

/** 123456 -> "$1,235" (sin centavos, para los ejes de las graficas) */
export function formatoMonedaEntera(centavos: number): string {
  return fmtMonedaEntera.format(centavos / 100);
}

/** 123456 -> "1,234.56" (sin simbolo, para columnas de ticket) */
export function formatoImporte(centavos: number): string {
  return fmtNumero2.format(centavos / 100);
}

/** Folio con su serie: ('A', 94207) -> "A-94207". Sin folio (ticket cancelado antes de cobrarse) -> "Sin folio". */
export function formatoFolio(serie: string, folio: number | null): string {
  return folio === null ? 'Sin folio' : `${serie}-${folio}`;
}

/** Cantidad con hasta 3 decimales; granel siempre con 3 */
export function formatoCantidad(cantidad: number, granel = false): string {
  return (granel ? fmtCantidadGranel : fmtCantidad).format(cantidad);
}

/** 33.333 -> "33.3%" (margen de ganancia) */
const fmtPorcentaje = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export function formatoPorcentaje(valor: number): string {
  return `${fmtPorcentaje.format(valor)}%`;
}

/** 33.3333 -> "33.33" para precargar el input de porcentaje (sin separador de miles; "-" si es negativo) */
const fmtPorcentajeEditable = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2, useGrouping: false });
export function porcentajeATexto(valor: number): string {
  return fmtPorcentajeEditable.format(Math.abs(valor) < 0.005 ? 0 : valor);
}

/** "33.5" | "33,5" | "40%" -> numero con hasta 2 decimales; "" o invalido -> null */
export function textoAPorcentaje(texto: string): number | null {
  const t = normalizarDecimal(texto.replace(/%/g, ''), 2);
  if (t === '' || !/^(\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** 12.34 -> "12.3" (velocidades y promedios con un decimal, sin simbolo) */
const fmtDecimal1 = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export function formatoDecimal1(valor: number): string {
  return fmtDecimal1.format(valor);
}

/** 2048 -> "2.0 KB" | 52428800 -> "50.0 MB" (tamano de archivos) */
export function formatoTamano(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${fmtDecimal1.format(mb)} MB` : `${fmtDecimal1.format(bytes / 1024)} KB`;
}

/** Orden alfabetico es-MX (ignora mayusculas y acentos; "2 l" antes que "10 l"). */
const colador = new Intl.Collator(LOCALE, { sensitivity: 'base', numeric: true });
export function compararTexto(a: string, b: string): number {
  return colador.compare(a, b);
}

/** Tasa en puntos base -> "16 %" */
export function formatoTasa(tasaBp: number): string {
  return `${fmtCantidad.format(tasaBp / 100)} %`;
}

/**
 * SQLite guarda 'YYYY-MM-DD HH:MM:SS' en hora local. Se arma la fecha por
 * componentes (no con Date.parse, que la interpretaria como UTC).
 */
export function fechaDesdeSqlite(texto: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(texto);
  if (!m) return new Date(NaN);
  return new Date(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0, m[6] ? +m[6] : 0);
}

export function formatoFechaHora(valor: string | Date): string {
  const d = typeof valor === 'string' ? fechaDesdeSqlite(valor) : valor;
  return Number.isNaN(d.getTime()) ? '' : fmtFechaHora.format(d);
}

export function formatoFecha(valor: string | Date): string {
  const d = typeof valor === 'string' ? fechaDesdeSqlite(valor) : valor;
  return Number.isNaN(d.getTime()) ? '' : fmtFecha.format(d);
}

export function formatoHora(valor: string | Date): string {
  const d = typeof valor === 'string' ? fechaDesdeSqlite(valor) : valor;
  return Number.isNaN(d.getTime()) ? '' : fmtHora.format(d);
}

/**
 * Normaliza texto numerico capturado. Con configuracion regional de Espana
 * la tecla decimal del teclado numerico escribe ',' en lugar de '.'.
 *  - Si hay '.' y ',' -> las comas son separador de miles (es-MX): se quitan.
 *  - Si solo hay UNA ',' seguida de 1..maxDecimales digitos -> es decimal.
 *  - Cualquier otra coma se toma como separador de miles.
 */
function normalizarDecimal(texto: string, maxDecimales: number): string {
  let t = texto.trim().replace(/[\s$]/g, '');
  if (t.includes('.') && t.includes(',')) {
    t = t.replace(/,/g, '');
  } else if (t.includes(',')) {
    const partes = t.split(',');
    const decimalRe = new RegExp(`^\\d{1,${maxDecimales}}$`);
    t = partes.length === 2 && decimalRe.test(partes[1]) ? `${partes[0]}.${partes[1]}` : partes.join('');
  }
  return t;
}

/**
 * Texto en pesos -> centavos enteros SIN pasar por flotantes.
 * "12.5" -> 1250 | "1,234.50" -> 123450 | "12,50" -> 1250 | "" -> null
 */
export function pesosACentavos(texto: string): number | null {
  const t = normalizarDecimal(texto, 2);
  if (t === '') return null;
  const m = /^(\d+)(?:\.(\d{0,2}))?$/.exec(t);
  if (!m) return null;
  const enteros = Number(m[1]);
  const dec = (m[2] ?? '').padEnd(2, '0');
  const total = enteros * 100 + Number(dec);
  return Number.isSafeInteger(total) ? total : null;
}

/** Texto de cantidad (kg, piezas) -> numero con hasta 3 decimales. */
export function textoACantidad(texto: string): number | null {
  const t = normalizarDecimal(texto, 3);
  if (t === '') return null;
  if (!/^\d+(?:\.\d{0,3})?$/.test(t) && !/^\.\d{1,3}$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** 0.6666667 -> "0.667" para el campo de peso o volumen (3 decimales, sin separador de miles) */
const fmtCantidadEditable = new Intl.NumberFormat('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3, useGrouping: false });
export function cantidadATexto(cantidad: number): string {
  return fmtCantidadEditable.format(cantidad);
}

/** Centavos -> texto editable "1234.50" (para precargar inputs) */
export function centavosATexto(centavos: number): string {
  const signo = centavos < 0 ? '-' : '';
  const abs = Math.abs(centavos);
  return `${signo}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

const fmtReloj = new Intl.DateTimeFormat(LOCALE, {
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
});

/** "15 dic, 02:46 p.m." (siempre es-MX, sin importar la region del sistema) */
export function formatoReloj(valor: Date): string {
  return fmtReloj.format(valor);
}

const fmtPared = new Map<string, Intl.DateTimeFormat>();

/**
 * Hora de pared de un instante en una zona IANA, como 'YYYY-MM-DD HH:MM:SS' (el mismo formato de los
 * campos de fecha de SQLite). Sirve para comparar el reloj de la PC con el del servidor sin confundir
 * la diferencia de zona horaria con un reloj desfasado.
 */
export function paredEnZona(instanteMs: number, zona: string): string {
  let f = fmtPared.get(zona);
  if (!f) {
    f = new Intl.DateTimeFormat(LOCALE, {
      timeZone: zona,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    fmtPared.set(zona, f);
  }
  const p: Record<string, string> = {};
  for (const parte of f.formatToParts(new Date(instanteMs))) p[parte.type] = parte.value;
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}
