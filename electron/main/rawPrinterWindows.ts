// =====================================================================
// Envio de bytes en modo RAW a una impresora instalada (winspool.drv) o a
// un puerto serie, sin modulos nativos: un PowerShell oculto compila el
// P/Invoke una sola vez y se queda esperando trabajos. Arrancarlo en cada
// pulso tardaria varios segundos en el Core 2 Duo de la caja.
//
// Protocolo por stdin/stdout, una linea por mensaje:
//   entrada  "RAW|COM <base64 destino> <base64 datos>"
//   salida   "LISTO" al arrancar; "OK" o "ERR <base64 codigo|paso|detalle>"
// El nombre de la impresora viaja como dato: nunca forma parte de un comando.
// El proceso termina solo cuando se cierra su stdin (al salir de PePOS).
// =====================================================================
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Tiempo maximo de un envio: una impresora colgada no debe congelar la caja */
const ESPERA_TRABAJO_MS = 8000;
/** Arranque en frio de PowerShell + compilacion del P/Invoke en un equipo lento */
const ESPERA_ARRANQUE_MS = 15000;

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class PePOSRaw {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DOCINFO { public string pDocName; public string pOutputFile; public string pDatatype; }

  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool OpenPrinterW(string nombre, out IntPtr h, IntPtr predeterminados);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern int StartDocPrinterW(IntPtr h, int nivel, ref DOCINFO doc);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool WritePrinter(IntPtr h, byte[] datos, int tam, out int escritos);
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool GetPrinterW(IntPtr h, int nivel, IntPtr buffer, int tam, out int necesarios);

  static Exception Fallo(string paso) {
    int codigo = Marshal.GetLastWin32Error();
    return new Exception(codigo + "|" + paso + "|" + new Win32Exception(codigo).Message);
  }

  // PRINTER_INFO_2: 13 punteros y despues Attributes, 4 DWORD y Status.
  // Sin esto Windows encola en silencio lo de una impresora apagada y lo suelta despues.
  static void Revisar(IntPtr h) {
    int necesarios;
    GetPrinterW(h, 2, IntPtr.Zero, 0, out necesarios);
    if (necesarios <= 0) return;
    IntPtr buffer = Marshal.AllocHGlobal(necesarios);
    try {
      if (!GetPrinterW(h, 2, buffer, necesarios, out necesarios)) return;
      int atributos = Marshal.ReadInt32(buffer, 13 * IntPtr.Size);
      int estado = Marshal.ReadInt32(buffer, 13 * IntPtr.Size + 20);
      if ((atributos & 0x400) != 0 || (estado & 0x80) != 0) throw new Exception("0|SINCONEXION|");
      if ((estado & 0x10) != 0) throw new Exception("0|SINPAPEL|");
    } finally { Marshal.FreeHGlobal(buffer); }
  }

  public static void Enviar(string impresora, byte[] datos) {
    IntPtr h;
    if (!OpenPrinterW(impresora, out h, IntPtr.Zero)) throw Fallo("OpenPrinter");
    try {
      Revisar(h);
      DOCINFO doc = new DOCINFO();
      doc.pDocName = "PePOS";
      doc.pDatatype = "RAW";
      if (StartDocPrinterW(h, 1, ref doc) == 0) throw Fallo("StartDocPrinter");
      try {
        if (!StartPagePrinter(h)) throw Fallo("StartPagePrinter");
        int escritos;
        if (!WritePrinter(h, datos, datos.Length, out escritos)) throw Fallo("WritePrinter");
        if (escritos != datos.Length) throw new Exception("0|INCOMPLETO|");
        if (!EndPagePrinter(h)) throw Fallo("EndPagePrinter");
      } finally { EndDocPrinter(h); }
    } finally { ClosePrinter(h); }
  }
}
'@
[Console]::Out.WriteLine('LISTO')
while ($null -ne ($linea = [Console]::In.ReadLine())) {
  try {
    $p = $linea.Split(' ')
    $destino = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($p[1]))
    $datos = [Convert]::FromBase64String($p[2])
    if ($p[0] -eq 'RAW') {
      [PePOSRaw]::Enviar($destino, $datos)
    } else {
      $puerto = New-Object System.IO.Ports.SerialPort $destino, 9600, None, 8, One
      $puerto.WriteTimeout = 3000
      try { $puerto.Open(); $puerto.Write($datos, 0, $datos.Length) } finally { $puerto.Dispose() }
    }
    [Console]::Out.WriteLine('OK')
  } catch {
    $e = $_.Exception
    while ($e.InnerException) { $e = $e.InnerException }
    [Console]::Out.WriteLine('ERR ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($e.Message)))
  }
}
`;

interface Trabajador {
  proceso: ChildProcessWithoutNullStreams;
  listo: Promise<void>;
  /** Resuelve el trabajo en curso con la linea de respuesta */
  responder: ((linea: string | Error) => void) | null;
}

let carpeta = '';
let trabajador: Trabajador | null = null;
let cola: Promise<unknown> = Promise.resolve();

/** `carpetaUsuario`: donde se escribe el script (userData). */
export function prepararRaw(carpetaUsuario: string): void {
  carpeta = carpetaUsuario;
}

function iniciar(): Trabajador {
  if (trabajador) return trabajador;
  const ruta = path.join(carpeta, 'impresion-raw.ps1');
  fs.mkdirSync(carpeta, { recursive: true });
  fs.writeFileSync(ruta, SCRIPT, 'utf8');
  // Ruta completa: no depender del PATH
  const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const proceso = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ruta], {
    windowsHide: true,
    stdio: 'pipe',
  });

  let alArrancar: (error?: Error) => void = () => undefined;
  const nuevo: Trabajador = {
    proceso,
    responder: null,
    listo: new Promise<void>((resolve, reject) => {
      const reloj = setTimeout(() => alArrancar(new Error('El servicio de impresión no arrancó a tiempo')), ESPERA_ARRANQUE_MS);
      alArrancar = (error) => {
        clearTimeout(reloj);
        if (error) {
          descartar(nuevo);
          reject(error);
        } else resolve();
      };
    }),
  };
  nuevo.listo.catch(() => undefined);

  let pendiente = '';
  let salidaError = '';
  proceso.stdout.setEncoding('utf8').on('data', (trozo: string) => {
    pendiente += trozo;
    const lineas = pendiente.split(/\r?\n/);
    pendiente = lineas.pop() ?? '';
    for (const linea of lineas) {
      if (linea === 'LISTO') alArrancar();
      else if (linea) nuevo.responder?.(linea);
    }
  });
  proceso.stderr.setEncoding('utf8').on('data', (trozo: string) => {
    salidaError = (salidaError + trozo).slice(-2000);
  });
  proceso.stdin.on('error', () => undefined); // EPIPE si el proceso muere: lo cubre 'exit'
  const terminado = (detalle: string) => {
    const error = new Error(`El servicio de impresión de PePOS se detuvo${detalle}`);
    if (salidaError) console.error('[raw]', salidaError.trim());
    alArrancar(error);
    nuevo.responder?.(error);
    descartar(nuevo);
  };
  proceso.on('error', (e) => terminado(`: ${e.message}`));
  proceso.on('exit', () => terminado(''));

  trabajador = nuevo;
  return nuevo;
}

function descartar(t: Trabajador): void {
  if (trabajador === t) trabajador = null;
  if (t.proceso.exitCode === null) t.proceso.kill();
}

/** Arranca el proceso por adelantado para que la primera venta no espere. */
export function calentarRaw(): void {
  if (process.platform !== 'win32') return;
  try {
    iniciar();
  } catch (error) {
    // Nunca impide abrir PePOS: el error saldra al imprimir
    console.error('[raw] no se pudo arrancar', error);
  }
}

export function cerrarRaw(): void {
  if (trabajador) descartar(trabajador);
}

function traducirError(respuesta: string, destino: string, tipo: 'RAW' | 'COM'): Error {
  const texto = Buffer.from(respuesta, 'base64').toString('utf8');
  if (tipo === 'COM') {
    return new Error(`No se pudo escribir en el puerto ${destino}: revisa que exista y que ningún programa lo esté usando (${texto})`);
  }
  const [codigo, paso, ...resto] = texto.split('|');
  if (paso === 'SINCONEXION') return new Error(`La impresora «${destino}» está sin conexión o apagada`);
  if (paso === 'SINPAPEL') return new Error(`La impresora «${destino}» no tiene papel`);
  if (paso === 'INCOMPLETO') return new Error(`La impresora «${destino}» no recibió el trabajo completo`);
  switch (codigo) {
    case '1801':
      return new Error(`La impresora «${destino}» no existe en Windows`);
    case '5':
      return new Error(`Windows denegó el acceso a la impresora «${destino}»`);
    case '1722':
    case '1726':
      return new Error('El servicio de cola de impresión de Windows no responde');
    case '1804':
      return new Error(`El controlador de «${destino}» no acepta RAW: usa el modo «Gráfico Windows»`);
  }
  // Errores no previstos: se muestra lo que dice Windows
  return new Error(paso ? `Windows (${paso}, error ${codigo}): ${resto.join('|')}` : texto);
}

async function ejecutar(tipo: 'RAW' | 'COM', destino: string, datos: Buffer): Promise<void> {
  if (process.platform !== 'win32') throw new Error('La impresión RAW solo está disponible en Windows');
  const t = iniciar();
  await t.listo;
  await new Promise<void>((resolve, reject) => {
    const reloj = setTimeout(() => {
      t.responder = null;
      descartar(t); // el siguiente trabajo arranca un proceso limpio
      reject(new Error(`«${destino}» no respondió en ${ESPERA_TRABAJO_MS / 1000} segundos`));
    }, ESPERA_TRABAJO_MS);
    t.responder = (linea) => {
      clearTimeout(reloj);
      t.responder = null;
      if (linea instanceof Error) reject(linea);
      else if (linea === 'OK') resolve();
      else reject(traducirError(linea.replace(/^ERR /, ''), destino, tipo));
    };
    t.proceso.stdin.write(`${tipo} ${Buffer.from(destino, 'utf8').toString('base64')} ${datos.toString('base64')}\n`);
  });
}

/** Un trabajo a la vez: el proceso responde en el mismo orden en que recibe. */
function encolar(fn: () => Promise<void>): Promise<void> {
  const tarea = cola.then(fn);
  cola = tarea.catch(() => undefined);
  return tarea;
}

export function enviarRawImpresora(impresora: string, datos: Buffer): Promise<void> {
  return encolar(() => ejecutar('RAW', impresora, datos));
}

export function enviarPuertoSerie(puerto: string, datos: Buffer): Promise<void> {
  if (!/^COM[1-9]\d{0,2}$/.test(puerto)) return Promise.reject(new Error(`Puerto serie no válido: «${puerto}»`));
  return encolar(() => ejecutar('COM', puerto, datos));
}
