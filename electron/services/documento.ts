// =====================================================================
// Contenido de ticket, corte y prueba como lineas de texto de N columnas.
// El mismo documento sale como ESC/POS (escpos.ts) o como HTML para el modo
// grafico (htmlTicket.ts): las columnas configuradas mandan en los dos.
// =====================================================================
import type { AjustesImpresora, ConfigNegocio } from '../../src/types/pos';
import { formatoCantidad, formatoFechaHora, formatoFolio, formatoImporte, formatoMoneda } from '../../src/utils/format';
import type { TicketImpresion } from '../db/repositories/tickets';

export interface LineaDocumento {
  texto: string;
  negrita?: boolean;
  /** Doble alto y ancho: cada caracter ocupa dos columnas */
  grande?: boolean;
}

export type FormatoDocumento = Pick<AjustesImpresora, 'columnas' | 'fuenteNormalTotales'>;

class Documento {
  readonly lineas: LineaDocumento[] = [];
  readonly columnas: number;

  constructor(private readonly formato: FormatoDocumento) {
    this.columnas = formato.columnas;
  }

  linea(texto = '', negrita = false): this {
    this.lineas.push({ texto: texto.slice(0, this.columnas), negrita });
    return this;
  }

  /** Se centra con espacios: asi queda igual en RAW y en grafico, sin depender del ancho fisico */
  centrada(texto: string, negrita = false): this {
    const t = texto.slice(0, this.columnas);
    return this.linea(' '.repeat(Math.floor((this.columnas - t.length) / 2)) + t, negrita);
  }

  separador(caracter = '-'): this {
    return this.linea(caracter.repeat(this.columnas));
  }

  /** Texto a la izquierda y a la derecha en la misma linea */
  dosColumnas(izq: string, der: string, negrita = false, columnas = this.columnas): this {
    const espacio = columnas - der.length;
    const izquierda = izq.length > espacio - 1 ? izq.slice(0, Math.max(0, espacio - 1)) : izq;
    return this.linea(izquierda + ' '.repeat(Math.max(1, columnas - izquierda.length - der.length)) + der, negrita);
  }

  /** El total: en doble tamano, salvo que se pidan los totales en fuente normal */
  total(izq: string, der: string): this {
    const mitad = Math.floor(this.columnas / 2);
    // Un importe que no cabe al doble tampoco se recorta: pasa a fuente normal
    if (this.formato.fuenteNormalTotales || izq.length + der.length + 1 > mitad) return this.dosColumnas(izq, der, true);
    this.dosColumnas(izq, der, true, mitad);
    this.lineas[this.lineas.length - 1].grande = true;
    return this;
  }

  /** Parte un texto largo en varias lineas del ancho del papel */
  parrafo(texto: string, centrado = false): this {
    const poner = (t: string) => (centrado ? this.centrada(t) : this.linea(t));
    let actual = '';
    for (const palabra of texto.split(/\s+/).filter(Boolean)) {
      if ((actual + ' ' + palabra).trim().length > this.columnas) {
        if (actual) poner(actual);
        actual = palabra.slice(0, this.columnas);
      } else {
        actual = (actual + ' ' + palabra).trim();
      }
    }
    if (actual) poner(actual);
    return this;
  }
}

const NOMBRE_METODO: Record<string, string> = {
  efectivo: 'Efectivo',
  tarjeta: 'Tarjeta',
  transferencia: 'Transferencia',
  credito: 'Credito',
  vales: 'Vales',
};

function encabezado(doc: Documento, negocio: ConfigNegocio): void {
  doc.parrafo(negocio.nombre || 'PePOS', true);
  if (negocio.direccion) doc.parrafo(negocio.direccion, true);
  if (negocio.telefono) doc.centrada(`Tel. ${negocio.telefono}`);
  if (negocio.rfc) doc.centrada(`RFC ${negocio.rfc}`);
}

export function documentoTicket(t: TicketImpresion, formato: FormatoDocumento, negocio: ConfigNegocio): LineaDocumento[] {
  const doc = new Documento(formato);
  encabezado(doc, negocio);
  doc.separador();
  const folio = `Folio: ${t.folio === null ? '-' : formatoFolio(t.serie, t.folio)}`;
  const fecha = formatoFechaHora(t.fecha);
  // En papel angosto no caben juntos sin recortar el folio
  if (folio.length + fecha.length < doc.columnas) doc.dosColumnas(folio, fecha);
  else doc.linea(folio).linea(fecha);
  doc.linea(`Atendio: ${t.cajero}`);
  if (t.cliente) doc.linea(`Cliente: ${t.cliente}`);
  doc.separador();

  for (const l of t.lineas) {
    doc.linea(l.descripcion);
    const cantidad = `${formatoCantidad(l.cantidad, l.porPeso)} ${l.porPeso ? l.unidad : 'x'} ${formatoImporte(l.precioCentavos)}`;
    doc.dosColumnas(`  ${cantidad}`, formatoImporte(l.importeCentavos));
  }
  doc.separador();

  if (t.impuestos.length > 0) {
    doc.dosColumnas('Subtotal', formatoMoneda(t.subtotalCentavos));
    for (const i of t.impuestos) doc.dosColumnas(i.nombre, formatoMoneda(i.montoCentavos));
  }
  doc.total('TOTAL', formatoMoneda(t.totalCentavos));

  for (const p of t.pagos) {
    doc.dosColumnas(NOMBRE_METODO[p.metodo] ?? p.metodo, formatoMoneda(p.montoCentavos));
    if (p.recibidoCentavos !== null) doc.dosColumnas('  Recibido', formatoMoneda(p.recibidoCentavos));
  }
  if (t.cambioCentavos > 0) doc.dosColumnas('Cambio', formatoMoneda(t.cambioCentavos), true);
  doc.separador();
  const articulos = t.lineas.reduce((s, l) => s + l.articulos, 0);
  doc.linea(`Articulos: ${formatoCantidad(articulos)}`);
  if (negocio.mensajePie) doc.parrafo(negocio.mensajePie, true);
  return doc.lineas;
}

export interface DatosCorte {
  turnoId: number;
  cajero: string;
  abiertoEn: string;
  cerradoEn: string | null;
  filas: [string, number][];
  esperadoCentavos: number;
  contadoCentavos: number | null;
  diferenciaCentavos: number | null;
  numeroTickets: number;
  /** Corte compartido: cajas del grupo ("A, B") y efectivo de cada una */
  cajas?: string | null;
  porCaja?: [string, number][];
}

export function documentoCorte(c: DatosCorte, formato: FormatoDocumento, negocio: ConfigNegocio): LineaDocumento[] {
  const doc = new Documento(formato);
  encabezado(doc, negocio);
  doc.separador();
  doc.centrada(`CORTE DE CAJA - TURNO ${c.turnoId}`, true);
  doc.linea(`Cajero: ${c.cajero}`);
  doc.linea(`Apertura: ${formatoFechaHora(c.abiertoEn)}`);
  if (c.cerradoEn) doc.linea(`Cierre:   ${formatoFechaHora(c.cerradoEn)}`);
  doc.linea(`Tickets:  ${c.numeroTickets}`);
  if (c.cajas) doc.linea(`Cajas:    ${c.cajas} (corte compartido)`);
  doc.separador();
  for (const [concepto, monto] of c.filas) doc.dosColumnas(concepto, formatoMoneda(monto));
  if (c.porCaja && c.porCaja.length > 0) {
    doc.separador();
    for (const [concepto, monto] of c.porCaja) doc.dosColumnas(concepto, formatoMoneda(monto));
  }
  doc.separador();
  doc.dosColumnas('Efectivo esperado', formatoMoneda(c.esperadoCentavos), true);
  if (c.contadoCentavos !== null) doc.dosColumnas('Efectivo contado', formatoMoneda(c.contadoCentavos));
  if (c.diferenciaCentavos !== null) doc.dosColumnas('Diferencia', formatoMoneda(c.diferenciaCentavos));
  return doc.lineas;
}

/** Ticket de diagnostico: la regla muestra si las columnas configuradas caben sin partir la linea. */
export function documentoPrueba(formato: FormatoDocumento, negocio: ConfigNegocio, destino: string, modo: string): LineaDocumento[] {
  const doc = new Documento(formato);
  encabezado(doc, negocio);
  doc.separador('=');
  doc.centrada('PRUEBA DE IMPRESION', true);
  doc.linea(`Fecha: ${formatoFechaHora(new Date())}`);
  doc.parrafo(`Impresora: ${destino}`);
  doc.linea(`Modo: ${modo}`);
  doc.linea(`Columnas: ${doc.columnas}`);
  // Regla: decenas arriba, unidades abajo; la ultima posicion es la columna N
  const posiciones = Array.from({ length: doc.columnas }, (_, i) => i + 1);
  doc.linea(posiciones.map((n) => (n % 10 === 0 ? String(n / 10) : ' ')).join(''));
  doc.linea(posiciones.map((n) => n % 10).join(''));
  doc.separador();
  doc.linea('Acentos: áéíóú ñ Ñ ¿? ¡!');
  doc.dosColumnas('Importe de prueba', formatoMoneda(123456));
  doc.total('TOTAL', formatoMoneda(123456));
  doc.separador('=');
  return doc.lineas;
}
