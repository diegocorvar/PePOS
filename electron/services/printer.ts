// =====================================================================
// Abstraccion ESC/POS para impresoras termicas de 58 mm / 80 mm y pulso
// de cajon de dinero (RJ11 conectado a la impresora).
//
// Transportes (sin modulos nativos adicionales):
//  - windows: impresora COMPARTIDA en Windows, se escribe RAW al recurso
//             compartido (\\localhost\NombreCompartido). La impresora debe
//             estar compartida; funciona con driver "Generic / Text Only" o
//             con el driver del fabricante.
//  - red:     impresora Ethernet, socket TCP RAW (puerto 9100 por defecto).
//  - archivo: escribe los bytes a un archivo (pruebas sin impresora).
// =====================================================================
import fs from 'node:fs/promises';
import net from 'node:net';
import type { ConfigImpresora, ConfigNegocio } from '../../src/types/pos';
import { formatoCantidad, formatoFechaHora, formatoImporte, formatoMoneda } from '../../src/utils/format';
import type { TicketImpresion } from '../db/repositories/tickets';

const ESC = 0x1b;
const GS = 0x1d;

// Mapa Unicode -> CP850 (pagina de codigos 2 en impresoras compatibles Epson)
const CP850: Record<string, number> = {
  'á': 0xa0, 'é': 0x82, 'í': 0xa1, 'ó': 0xa2, 'ú': 0xa3, 'ñ': 0xa4, 'Ñ': 0xa5, 'ü': 0x81, 'Ü': 0x9a,
  'Á': 0xb5, 'É': 0x90, 'Í': 0xd6, 'Ó': 0xe0, 'Ú': 0xe9, '¿': 0xa8, '¡': 0xad, '°': 0xf8, '·': 0xfa,
};

function codificar(texto: string): number[] {
  const bytes: number[] = [];
  for (const ch of texto) {
    const code = ch.charCodeAt(0);
    if (code >= 0x20 && code < 0x7f) bytes.push(code);
    else if (CP850[ch] !== undefined) bytes.push(CP850[ch]);
    else if (ch === '\n') bytes.push(0x0a);
    else {
      const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
      const c = base.charCodeAt(0);
      bytes.push(base.length > 0 && c >= 0x20 && c < 0x7f ? c : 0x3f);
    }
  }
  return bytes;
}

export class EscPos {
  private readonly bytes: number[] = [];
  readonly columnas: number;

  constructor(anchoPapel: 58 | 80) {
    this.columnas = anchoPapel === 80 ? 48 : 32;
    this.bytes.push(ESC, 0x40); // inicializar
    this.bytes.push(ESC, 0x74, 2); // pagina de codigos CP850
  }

  alinear(modo: 'izq' | 'centro' | 'der'): this {
    this.bytes.push(ESC, 0x61, modo === 'izq' ? 0 : modo === 'centro' ? 1 : 2);
    return this;
  }

  negrita(activa: boolean): this {
    this.bytes.push(ESC, 0x45, activa ? 1 : 0);
    return this;
  }

  /** Doble alto y ancho (para el total) */
  grande(activa: boolean): this {
    this.bytes.push(GS, 0x21, activa ? 0x11 : 0x00);
    return this;
  }

  texto(t: string): this {
    this.bytes.push(...codificar(t));
    return this;
  }

  linea(t = ''): this {
    return this.texto(t).texto('\n');
  }

  separador(caracter = '-'): this {
    return this.linea(caracter.repeat(this.columnas));
  }

  /** Texto a la izquierda y a la derecha en la misma linea */
  dosColumnas(izq: string, der: string, columnas = this.columnas): this {
    const espacio = columnas - der.length;
    const izquierda = izq.length > espacio - 1 ? izq.slice(0, Math.max(0, espacio - 1)) : izq;
    return this.linea(izquierda + ' '.repeat(Math.max(1, columnas - izquierda.length - der.length)) + der);
  }

  /** Parte un texto largo en varias lineas del ancho del papel */
  parrafo(t: string): this {
    const palabras = t.split(/\s+/).filter(Boolean);
    let actual = '';
    for (const p of palabras) {
      if ((actual + ' ' + p).trim().length > this.columnas) {
        if (actual) this.linea(actual);
        actual = p.slice(0, this.columnas);
      } else {
        actual = (actual + ' ' + p).trim();
      }
    }
    if (actual) this.linea(actual);
    return this;
  }

  avanzar(lineas: number): this {
    this.bytes.push(ESC, 0x64, Math.min(255, lineas));
    return this;
  }

  cortar(): this {
    this.bytes.push(GS, 0x56, 0x42, 0x00); // corte parcial con avance
    return this;
  }

  /** Pulso al pin 2 del conector del cajon (ESC p m t1 t2) */
  pulsoCajon(): this {
    this.bytes.push(ESC, 0x70, 0x00, 0x19, 0xfa);
    return this;
  }

  buffer(): Buffer {
    return Buffer.from(this.bytes);
  }
}

// ---------------------------------------------------------------------
// Transporte
// ---------------------------------------------------------------------
function enviarRed(destino: string, datos: Buffer): Promise<void> {
  const [host, puertoTexto] = destino.split(':');
  const puerto = Number(puertoTexto || 9100);
  if (!host || !Number.isInteger(puerto)) return Promise.reject(new Error('Destino de red invalido (usa IP:puerto)'));
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port: puerto });
    socket.setTimeout(5000);
    socket.once('connect', () => socket.end(datos));
    socket.once('timeout', () => {
      socket.destroy();
      reject(new Error(`La impresora ${destino} no responde`));
    });
    socket.once('error', (e) => reject(new Error(`Impresora de red: ${e.message}`)));
    socket.once('close', (conError) => {
      if (!conError) resolve();
    });
  });
}

export async function enviar(config: ConfigImpresora, datos: Buffer): Promise<void> {
  switch (config.tipo) {
    case 'ninguna':
      return;
    case 'windows':
      if (!config.destino.startsWith('\\\\')) {
        throw new Error('Para impresora de Windows usa la ruta del recurso compartido, ej. \\\\localhost\\TICKETS');
      }
      await fs.writeFile(config.destino, datos);
      return;
    case 'red':
      await enviarRed(config.destino, datos);
      return;
    case 'archivo':
      if (!config.destino) throw new Error('Indica la ruta del archivo de salida');
      await fs.appendFile(config.destino, datos);
      return;
    default:
      throw new Error('Tipo de impresora no soportado');
  }
}

// ---------------------------------------------------------------------
// Documentos
// ---------------------------------------------------------------------
const NOMBRE_METODO: Record<string, string> = {
  efectivo: 'Efectivo',
  tarjeta: 'Tarjeta',
  transferencia: 'Transferencia',
  credito: 'Credito',
  vales: 'Vales',
};

function encabezado(doc: EscPos, negocio: ConfigNegocio): void {
  doc.alinear('centro').negrita(true).parrafo(negocio.nombre || 'PePOS').negrita(false);
  if (negocio.direccion) doc.parrafo(negocio.direccion);
  if (negocio.telefono) doc.linea(`Tel. ${negocio.telefono}`);
  if (negocio.rfc) doc.linea(`RFC ${negocio.rfc}`);
  doc.alinear('izq');
}

function finalizar(doc: EscPos, config: ConfigImpresora, abrirCajon: boolean): Buffer {
  doc.avanzar(4);
  if (config.cortarPapel) doc.cortar();
  if (abrirCajon) doc.pulsoCajon();
  return doc.buffer();
}

export function documentoTicket(
  t: TicketImpresion,
  config: ConfigImpresora,
  negocio: ConfigNegocio,
  abrirCajon: boolean,
): Buffer {
  const doc = new EscPos(config.anchoPapel);
  encabezado(doc, negocio);
  doc.separador();
  doc.dosColumnas(`Folio: ${t.folio ?? '-'}`, formatoFechaHora(t.fecha));
  doc.linea(`Atendio: ${t.cajero}`);
  if (t.cliente) doc.linea(`Cliente: ${t.cliente}`);
  doc.separador();

  for (const l of t.lineas) {
    doc.linea(l.descripcion.slice(0, doc.columnas));
    const cantidad = `${formatoCantidad(l.cantidad, l.granel)} ${l.granel ? l.unidad : 'x'} ${formatoImporte(l.precioCentavos)}`;
    doc.dosColumnas(`  ${cantidad}`, formatoImporte(l.importeCentavos));
  }
  doc.separador();

  if (t.impuestos.length > 0) {
    doc.dosColumnas('Subtotal', formatoMoneda(t.subtotalCentavos));
    for (const i of t.impuestos) doc.dosColumnas(i.nombre, formatoMoneda(i.montoCentavos));
  }
  const totalTexto = formatoMoneda(t.totalCentavos);
  doc.negrita(true).grande(true).dosColumnas('TOTAL', totalTexto, Math.floor(doc.columnas / 2)).grande(false).negrita(false);

  for (const p of t.pagos) {
    doc.dosColumnas(NOMBRE_METODO[p.metodo] ?? p.metodo, formatoMoneda(p.montoCentavos));
    if (p.recibidoCentavos !== null) doc.dosColumnas('  Recibido', formatoMoneda(p.recibidoCentavos));
  }
  if (t.cambioCentavos > 0) doc.negrita(true).dosColumnas('Cambio', formatoMoneda(t.cambioCentavos)).negrita(false);
  doc.separador();
  const articulos = t.lineas.reduce((s, l) => s + (l.granel ? 1 : l.cantidad), 0);
  doc.linea(`Articulos: ${formatoCantidad(articulos)}`);
  if (negocio.mensajePie) doc.alinear('centro').parrafo(negocio.mensajePie).alinear('izq');
  return finalizar(doc, config, abrirCajon);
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
}

export function documentoCorte(c: DatosCorte, config: ConfigImpresora, negocio: ConfigNegocio): Buffer {
  const doc = new EscPos(config.anchoPapel);
  encabezado(doc, negocio);
  doc.separador();
  doc.alinear('centro').negrita(true).linea(`CORTE DE CAJA - TURNO ${c.turnoId}`).negrita(false).alinear('izq');
  doc.linea(`Cajero: ${c.cajero}`);
  doc.linea(`Apertura: ${formatoFechaHora(c.abiertoEn)}`);
  if (c.cerradoEn) doc.linea(`Cierre:   ${formatoFechaHora(c.cerradoEn)}`);
  doc.linea(`Tickets:  ${c.numeroTickets}`);
  doc.separador();
  for (const [concepto, monto] of c.filas) doc.dosColumnas(concepto, formatoMoneda(monto));
  doc.separador();
  doc.negrita(true).dosColumnas('Efectivo esperado', formatoMoneda(c.esperadoCentavos)).negrita(false);
  if (c.contadoCentavos !== null) doc.dosColumnas('Efectivo contado', formatoMoneda(c.contadoCentavos));
  if (c.diferenciaCentavos !== null) doc.dosColumnas('Diferencia', formatoMoneda(c.diferenciaCentavos));
  return finalizar(doc, config, false);
}

export function documentoPrueba(config: ConfigImpresora, negocio: ConfigNegocio): Buffer {
  const doc = new EscPos(config.anchoPapel);
  encabezado(doc, negocio);
  doc.separador();
  doc.linea('Prueba de impresion');
  doc.linea(`Fecha: ${formatoFechaHora(new Date())}`);
  doc.dosColumnas('Importe de prueba', formatoMoneda(123456));
  doc.linea('Acentos: áéíóú ñ Ñ ¿? ¡!');
  doc.separador('=');
  return finalizar(doc, config, false);
}

export function documentoCajon(config: ConfigImpresora): Buffer {
  return new EscPos(config.anchoPapel).pulsoCajon().buffer();
}
