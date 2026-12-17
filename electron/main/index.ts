// =====================================================================
// Proceso principal: ciclo de vida de la ventana, atajos de ventana,
// arranque de la base de datos y registro de IPC.
// =====================================================================
import { app, BrowserWindow, Menu, dialog, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { closeDatabase, initDatabase } from '../db/connection';
import { CANAL } from '../canales';
import { enCaptura, fijarCaptura } from './captura';
import { hayCierreEnCurso, registrarCierre, vigilarCierre } from './cierre';
import { cargarConfig, sembrarNegocioEnBase } from './config';
import { cargarIdentidadTerminal } from './terminal';
import { registrarIpc } from './ipc';
import { fijarPantallaCompleta, seguirCambiosDePantalla } from './pantalla';
import { ajustesCajon } from './cajon';
import { ajustesImpresora } from './impresora';
import { calentarRaw, cerrarRaw, prepararRaw } from './rawPrinterWindows';
import { detenerSync, iniciarSync } from './sync/servicio';

const URL_DESARROLLO = process.env.VITE_DEV_SERVER_URL;
const esDesarrollo = !app.isPackaged;

let ventana: BrowserWindow | null = null;

// Mismo ID que appId en electron-builder.yml: Windows agrupa la ventana con su acceso directo
app.setAppUserModelId('mx.pepos.app');

// Pruebas: datos aislados (BD, respaldos, config y candado propios). Debe fijarse antes de pedir el candado.
if (esDesarrollo && process.env.POS_USER_DATA) {
  const carpeta = path.resolve(process.env.POS_USER_DATA);
  fs.mkdirSync(carpeta, { recursive: true });
  app.setPath('userData', carpeta);
}

// Una sola instancia: dos procesos sobre la misma BD y el mismo cajon = problemas.
// La segunda sale aqui mismo, sin abrir SQLite, sin ventana y sin respaldo de salida.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Debe decidirse antes de app.ready. Las GPU Intel GMA 4500 del dc7900 suelen
  // estar en la lista negra de Chromium; el render por software es mas estable.
  const config = cargarConfig(app.getPath('userData'));
  if (!config.aceleracionGpu) app.disableHardwareAcceleration();

  app.on('second-instance', () => {
    console.info('[pepos] otro intento de abrir PePOS: se muestra la ventana actual');
    if (!ventana || ventana.isDestroyed()) return;
    if (ventana.isMinimized()) ventana.restore();
    if (arranqueEnSegundoPlano()) {
      ventana.showInactive(); // pruebas: sin robar el foco
      return;
    }
    ventana.show();
    ventana.focus();
  });

  app.whenReady().then(arrancar).catch((error) => {
    dialog.showErrorBox('PePOS', `Error al iniciar: ${error instanceof Error ? error.message : String(error)}`);
    app.quit();
  });

  registrarCierre();
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    detenerSync();
    cerrarRaw();
    closeDatabase();
  });
}

/** Carpeta de los .sql: desempaquetada del asar si existe (asarUnpack). */
function carpetaSql(): string {
  const base = path.join(app.getAppPath(), 'electron', 'db');
  const desempaquetada = base.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  return fs.existsSync(path.join(desempaquetada, 'schema.sql')) ? desempaquetada : base;
}

function rutaBd(): string {
  if (process.env.POS_DB_PATH) return path.resolve(process.env.POS_DB_PATH);
  return esDesarrollo
    ? path.join(app.getAppPath(), 'data', 'pos_dev.db')
    : path.join(app.getPath('userData'), 'pos.db');
}

/** Base migrada incluida en el instalador (extraResources → resources/seed). Solo empaquetado. */
function rutaSemilla(): string | undefined {
  return esDesarrollo ? undefined : path.join(process.resourcesPath, 'seed', 'pos_eleventa.db');
}

function origenPermitido(url: string): boolean {
  if (URL_DESARROLLO && url.startsWith(URL_DESARROLLO)) return true;
  return url.startsWith('file://');
}

async function arrancar(): Promise<void> {
  Menu.setApplicationMenu(null); // sin menu: F5/Ctrl+R no recargan la ventana

  initDatabase({
    rutaBd: rutaBd(),
    carpetaSql: carpetaSql(),
    rutaSemilla: rutaSemilla(),
    cargarDemo: esDesarrollo || process.env.POS_DEMO === '1',
  });
  // Quien es esta PC (terminal.json, fuera de la base) y los datos globales del negocio
  const terminal = cargarIdentidadTerminal(app.getPath('userData'));
  if (terminal.error) console.error(`[pepos] ${terminal.error}`);
  sembrarNegocioEnBase();

  // Sin camara, microfono, notificaciones, etc.
  session.defaultSession.setPermissionRequestHandler((_wc, _permiso, responder) => responder(false));

  prepararRaw(app.getPath('userData'));
  registrarIpc(origenPermitido);
  iniciarSync();
  crearVentana();
  calentarSiHaceFalta();
}

/** Si la caja imprime o abre el cajon en RAW, el servicio arranca antes de la primera venta. */
function calentarSiHaceFalta(): void {
  const impresora = ajustesImpresora();
  const cajon = ajustesCajon();
  const imprimeRaw = impresora.tipo === 'windows' && impresora.modo === 'raw';
  const cajonRaw =
    cajon.modelo !== 'ninguno' && (cajon.conexion === 'serie' || (cajon.conexion === 'usb' && cajon.impresora !== ''));
  if (imprimeRaw || cajonRaw) calentarRaw();
}

/** POS_BACKGROUND=1 o --background: la ventana no roba el foco al arrancar (pruebas y capturas). */
function arranqueEnSegundoPlano(): boolean {
  return process.env.POS_BACKGROUND === '1' || process.argv.includes('--background');
}

function crearVentana(): void {
  if (ventana && !ventana.isDestroyed()) return; // nunca una segunda ventana
  const segundoPlano = arranqueEnSegundoPlano();
  ventana = new BrowserWindow({
    width: 1280,
    height: 800,
    // Fuera de pantalla completa debe caber en un monitor de 1024 de ancho
    minWidth: 960,
    minHeight: 600,
    // Sin marco: la pantalla completa se hace en pantalla.ts (nunca con fullscreen, duplica Alt+Tab).
    // thickFrame: false quita borde, sombra y animaciones de ventana.
    frame: false,
    thickFrame: false,
    show: false,
    title: 'PePOS',
    icon: path.join(app.getAppPath(), 'build', 'icon.png'),
    backgroundColor: '#F4F5F7',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      devTools: esDesarrollo,
    },
  });

  ventana.once('ready-to-show', () => {
    if (!ventana) return;
    // Uso normal: pantalla completa (F11 no la alterna, es Mayoreo; se sale con los controles de la barra).
    // En segundo plano (pruebas y capturas) solo el área de trabajo, sin robar el foco.
    fijarPantallaCompleta(ventana, !segundoPlano);
    if (segundoPlano) ventana.showInactive();
    else ventana.show();
  });
  seguirCambiosDePantalla(ventana);
  vigilarCierre(ventana);

  const wc = ventana.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (evento, url) => {
    if (!origenPermitido(url)) evento.preventDefault();
  });

  // Atajos de ventana (no globales del SO: no deben robar teclas a otras apps).
  // F5 (recargar), F11 (pantalla completa), F12 (DevTools) y Ctrl+P (imprimir)
  // se bloquean aqui, antes de que Chromium los procese. Como preventDefault
  // tambien impide que la pagina reciba la tecla, la accion se reenvia al
  // renderer por IPC (mismo nombre que usa su bus de atajos). Mapa Eleventa:
  // F5 Cambiar ticket, F11 Mayoreo, F12 Cobrar, Ctrl+P Articulo comun.
  wc.on('before-input-event', (evento, input) => {
    // Respaldando para salir: ninguna tecla llega ya a la pagina
    if (hayCierreEnCurso()) {
      evento.preventDefault();
      return;
    }
    if (input.type !== 'keyDown' || enCaptura()) return;
    const tecla = input.key.toLowerCase();
    const sinModificador = !input.control && !input.alt && !input.shift && !input.meta;

    if (esDesarrollo && input.control && input.shift && tecla === 'i') {
      // DevTools solo en desarrollo (Ctrl+Shift+I), siempre acoplado: suelto seria otra ventana en Alt+Tab
      if (wc.isDevToolsOpened()) wc.closeDevTools();
      else wc.openDevTools({ mode: 'bottom' });
      evento.preventDefault();
      return;
    }

    let atajo: string | null = null;
    if (input.key === 'F5' || input.key === 'F11' || input.key === 'F12') {
      if (sinModificador) atajo = input.key;
      evento.preventDefault(); // incluso con modificadores (Ctrl+F5, Shift+F5...)
    } else if (input.control && !input.alt && !input.shift && tecla === 'p') {
      atajo = 'Ctrl+P';
      evento.preventDefault();
    } else if (input.control && (tecla === 'r' || tecla === 'w')) {
      evento.preventDefault(); // evita recargas/cierres accidentales a media venta
    }

    if (atajo && !input.isAutoRepeat && !wc.isDestroyed()) wc.send(CANAL.atajo, atajo);
  });

  // Una recarga (HMR o caida del renderer) no debe dejar los atajos sin interceptar
  wc.on('did-start-loading', () => fijarCaptura(false));

  wc.on('render-process-gone', (_e, detalle) => {
    console.error('[renderer] proceso terminado', detalle.reason);
    if (detalle.reason !== 'clean-exit') wc.reload();
  });

  if (URL_DESARROLLO) {
    void ventana.loadURL(URL_DESARROLLO);
  } else {
    void ventana.loadFile(path.join(__dirname, '../../dist/index.html'));
  }

  ventana.on('closed', () => {
    ventana = null;
  });
}
