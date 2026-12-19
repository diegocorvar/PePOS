// Orquesta tickets, cortes y apertura del cajon con los ajustes vigentes.
// Las fallas de impresora NUNCA revierten una venta: se devuelven como aviso.
import fs from 'node:fs/promises';
import { ajustesCajon } from './cajon';
import { obtenerConfig } from './config';
import { ajustesImpresora } from './impresora';
import { imprimirHtml } from './impresionGrafica';
import { enviarPuertoSerie } from './rawPrinterWindows';
import { enviarBytes } from './salidaImpresora';
import { datosImpresion } from '../db/repositories/tickets';
import { resumenCorte } from '../db/repositories/corteGrupo';
import { sql } from '../db/connection';
import { ErrorNegocio } from '../db/repositories/comun';
import { documentoCorte, documentoPrueba, documentoTicket, type LineaDocumento } from '../services/documento';
import { aEscPos } from '../services/escpos';
import { aHtml } from '../services/htmlTicket';
import { bytesDeModelo, MODELOS_CAJON } from '../../src/utils/cajonModelos';
import { anchoImprimibleMm } from '../../src/utils/papel';
import type { AjustesImpresora } from '../../src/types/pos';

const SIN_IMPRESORA = 'No hay impresora configurada (Configuración → Impresora y cajón)';

export function impresoraConfigurada(): boolean {
  const { tipo, destino } = ajustesImpresora();
  return tipo !== 'ninguna' && destino !== '';
}

/** El modo grafico solo aplica a impresoras instaladas; red y archivo reciben ESC/POS. */
function esGrafico(a: AjustesImpresora): boolean {
  return a.tipo === 'windows' && a.modo === 'grafico' && !a.destino.startsWith('\\\\');
}

async function imprimirDocumento(lineas: LineaDocumento[], a: AjustesImpresora): Promise<void> {
  if (esGrafico(a)) await imprimirHtml(a.destino, aHtml(lineas, a), anchoImprimibleMm(a.anchoPapel));
  else await enviarBytes(a.tipo, a.destino, aEscPos(lineas, a));
}

export async function imprimirTicket(ticketId: number): Promise<void> {
  if (!impresoraConfigurada()) throw new ErrorNegocio(SIN_IMPRESORA);
  const a = ajustesImpresora();
  await imprimirDocumento(documentoTicket(datosImpresion(ticketId), a, obtenerConfig().negocio), a);
}

/** Devuelve el texto de exito para Configuracion. */
export async function probarTicket(): Promise<string> {
  if (!impresoraConfigurada()) throw new ErrorNegocio('Elige primero una impresora');
  const a = ajustesImpresora();
  const modo = esGrafico(a) ? 'Gráfico Windows' : 'ESC/POS (RAW)';
  await imprimirDocumento(documentoPrueba(a, obtenerConfig().negocio, a.destino, modo), a);
  return `Ticket de prueba enviado a ${a.destino} (${a.columnas} columnas)`;
}

/** Abre el cajon con los ajustes guardados y devuelve a donde y como se envio. */
export async function abrirCajon(): Promise<string> {
  const c = ajustesCajon();
  if (c.modelo === 'ninguno') throw new ErrorNegocio('No hay un cajón configurado (Configuración → Impresora y cajón)');
  const hecho = (destino: string) => `Pulso enviado a ${destino} (${MODELOS_CAJON[c.modelo].etiqueta})`;

  // Sin secuencia propia: un espacio basta para que el controlador dispare el cajon
  const porImpresion = c.modelo === 'impresion';
  const bytes = porImpresion ? [0x20, 0x0a] : bytesDeModelo(c.modelo, c.secuencia);
  if (!bytes) throw new ErrorNegocio('Escribe la secuencia hexadecimal del cajón');
  const datos = Buffer.from(bytes);

  if (c.conexion === 'serie') {
    if (porImpresion) throw new ErrorNegocio('«Apertura a través de impresión» necesita la conexión por impresora');
    await enviarPuertoSerie(c.puerto, datos);
    return hecho(c.puerto);
  }
  if (c.conexion === 'archivo') {
    if (!c.archivo) throw new ErrorNegocio('Indica la ruta del archivo de salida del cajón');
    await fs.appendFile(c.archivo, datos);
    return hecho(c.archivo);
  }

  // Por impresora: la de tickets, u otra instalada si el cajon esta en una segunda
  const a = ajustesImpresora();
  const tipo = c.impresora ? 'windows' : a.tipo;
  const destino = c.impresora || a.destino;
  if (porImpresion && tipo === 'windows' && destino && !destino.startsWith('\\\\')) {
    await imprimirHtml(destino, aHtml([{ texto: ' ' }], a), anchoImprimibleMm(a.anchoPapel));
  } else {
    await enviarBytes(tipo, destino, datos);
  }
  return hecho(destino);
}

export async function imprimirCorte(turnoId: number): Promise<void> {
  if (!impresoraConfigurada()) return;
  const a = ajustesImpresora();
  const r = resumenCorte(turnoId);
  const cajero = sql(
    'SELECT u.nombre_completo FROM turnos_caja t JOIN usuarios u ON u.id = t.usuario_apertura_id WHERE t.id = ?',
  )
    .pluck()
    .get(turnoId) as string;
  await imprimirDocumento(
    documentoCorte(
      {
        turnoId,
        cajero,
        abiertoEn: r.abiertoEn,
        cerradoEn: r.cerradoEn,
        numeroTickets: r.numeroTickets,
        filas: [
          ['Fondo inicial', r.fondoInicialCentavos],
          ['Ventas efectivo', r.ventasEfectivoCentavos],
          ['Ventas tarjeta', r.ventasTarjetaCentavos],
          ['Ventas transferencia', r.ventasTransferenciaCentavos],
          ['Ventas credito', r.ventasCreditoCentavos],
          ['Abonos efectivo', r.abonosEfectivoCentavos],
          ['Entradas', r.entradasCentavos],
          ['Salidas', -r.salidasCentavos],
          ['Devoluciones efectivo', -r.devolucionesEfectivoCentavos],
          ['Total ventas', r.totalVentasCentavos],
        ],
        esperadoCentavos: r.efectivoEsperadoCentavos,
        contadoCentavos: r.efectivoContadoCentavos,
        diferenciaCentavos: r.diferenciaCentavos,
        cajas: r.grupo ? r.grupo.cajas.join(', ') : null,
        porCaja: r.grupo ? r.grupo.porCaja.map((c) => [`Efectivo caja ${c.caja}`, c.efectivoCentavos] as [string, number]) : [],
      },
      a,
      obtenerConfig().negocio,
    ),
    a,
  );
}
