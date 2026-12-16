// Modo "Grafico Windows": una ventana oculta pinta el ticket y lo imprime en
// silencio con el controlador de la impresora. Sirve para las que no aceptan RAW
// y para abrir el cajon "a traves de impresion".
import { BrowserWindow } from 'electron';
import { marcarAuxiliar, ventanaPrincipal } from './ventanaPrincipal';

const ESPERA_MS = 15000;
const MICRAS_POR_PIXEL = 25400 / 96;

// Si las columnas no caben al tamano elegido se reduce la letra; devuelve el alto del ticket
const AJUSTAR = `(() => {
  const cuerpo = document.body;
  let ancho = 0;
  for (const linea of cuerpo.children) {
    const rango = document.createRange();
    rango.selectNodeContents(linea);
    ancho = Math.max(ancho, rango.getBoundingClientRect().width);
  }
  if (ancho > cuerpo.clientWidth) cuerpo.style.fontSize = (parseFloat(getComputedStyle(cuerpo).fontSize) * cuerpo.clientWidth / ancho) + 'px';
  return Math.ceil(cuerpo.getBoundingClientRect().height);
})()`;

function conLimite<T>(promesa: Promise<T>, mensaje: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const reloj = setTimeout(() => reject(new Error(mensaje)), ESPERA_MS);
    promesa.then(resolve, reject).finally(() => clearTimeout(reloj));
  });
}

export async function imprimirHtml(impresora: string, html: string, anchoMm: number): Promise<void> {
  // Con un nombre inexistente Chromium da un error generico: se revisa antes
  const principal = ventanaPrincipal();
  if (principal) {
    const instaladas = await conLimite(principal.webContents.getPrintersAsync(), 'Windows no respondió al buscar impresoras');
    if (!instaladas.some((p) => p.name === impresora)) throw new Error(`La impresora «${impresora}» no existe en Windows`);
  }

  const oculta = new BrowserWindow({
    show: false,
    skipTaskbar: true,
    width: 400,
    height: 600,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  marcarAuxiliar(oculta);
  try {
    await conLimite(
      (async () => {
        await oculta.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        const alto = (await oculta.webContents.executeJavaScript(AJUSTAR)) as number;
        await new Promise<void>((resolve, reject) => {
          oculta.webContents.print(
            {
              silent: true,
              deviceName: impresora,
              margins: { marginType: 'none' },
              pageSize: { width: anchoMm * 1000, height: Math.max(10_000, Math.ceil(alto * MICRAS_POR_PIXEL)) },
            },
            (ok, motivo) => (ok ? resolve() : reject(new Error(`Windows no pudo imprimir en «${impresora}»: ${motivo}`))),
          );
        });
      })(),
      `«${impresora}» no respondió en ${ESPERA_MS / 1000} segundos`,
    );
  } finally {
    oculta.destroy();
  }
}
