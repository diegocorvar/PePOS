// Transporte de bytes hacia la impresora de tickets:
//  - windows: impresora instalada, en RAW por winspool.drv (o un recurso compartido \\equipo\nombre)
//  - red:     impresora Ethernet, socket TCP (9100 por defecto)
//  - archivo: se agregan al final de un archivo (pruebas sin impresora)
import fs from 'node:fs/promises';
import net from 'node:net';
import { enviarRawImpresora } from './rawPrinterWindows';
import type { TipoImpresora } from '../../src/types/pos';

function enviarRed(destino: string, datos: Buffer): Promise<void> {
  const [host, puertoTexto] = destino.split(':');
  const puerto = Number(puertoTexto || 9100);
  if (!host || !Number.isInteger(puerto)) return Promise.reject(new Error('Destino de red inválido (usa IP:puerto)'));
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

/** Los errores de Node llegan en ingles: al cajero se le dice en espanol que fallo y donde. */
async function escribir(destino: string, operacion: Promise<void>): Promise<void> {
  try {
    await operacion;
  } catch (error) {
    console.error('[impresora]', error);
    throw new Error(`No se pudo escribir en ${destino} (revisa que exista y esté disponible)`);
  }
}

export async function enviarBytes(tipo: TipoImpresora, destino: string, datos: Buffer): Promise<void> {
  if (tipo === 'ninguna' || !destino) throw new Error('No hay impresora configurada (Configuración → Impresora y cajón)');
  if (tipo === 'red') await enviarRed(destino, datos);
  else if (tipo === 'archivo') await escribir(destino, fs.appendFile(destino, datos));
  // Recurso compartido (configuraciones anteriores): se sigue escribiendo directo
  else if (destino.startsWith('\\\\')) await escribir(destino, fs.writeFile(destino, datos, { signal: AbortSignal.timeout(8000) }));
  else await enviarRawImpresora(destino, datos);
}
