// Desarrollo: Vite (renderer con HMR) + esbuild en modo watch (main/preload)
// + Electron, que se reinicia al cambiar el codigo del proceso main.
import { spawn } from 'node:child_process';
import { context } from 'esbuild';
import { createServer } from 'vite';
import electron from 'electron';
import { opciones, salidas } from './esbuild-electron.mjs';

const servidor = await createServer({ configFile: 'vite.config.ts' });
await servidor.listen();
const url = servidor.resolvedUrls?.local[0] ?? 'http://localhost:5173/';
servidor.printUrls();

let hijo = null;
let reiniciando = false;

function iniciarElectron() {
  hijo = spawn(electron, ['.'], {
    stdio: 'inherit',
    env: { ...process.env, VITE_DEV_SERVER_URL: url },
  });
  hijo.on('exit', (codigo) => {
    if (reiniciando) return;
    // 75: PePOS pide reabrirse (p. ej. tras restaurar un respaldo)
    if (codigo === 75) return iniciarElectron();
    void servidor.close();
    process.exit(codigo ?? 0);
  });
}

function reiniciarElectron() {
  if (!hijo) return iniciarElectron();
  // main y preload se recompilan a la vez: un segundo aviso no debe abrir otro Electron
  if (reiniciando) return;
  reiniciando = true;
  hijo.once('exit', () => {
    reiniciando = false;
    iniciarElectron();
  });
  hijo.kill();
}

let pendientes = salidas.length;
let listo = false;
const contextos = await Promise.all(
  salidas.map((s) =>
    context({
      ...opciones(s, false),
      plugins: [
        {
          name: 'reinicio-electron',
          setup(b) {
            b.onEnd((r) => {
              if (r.errors.length > 0) return;
              if (!listo) {
                pendientes -= 1;
                if (pendientes === 0) {
                  listo = true;
                  iniciarElectron();
                }
              } else {
                console.log('[dev] cambio en main/preload: reiniciando Electron');
                reiniciarElectron();
              }
            });
          },
        },
      ],
    }),
  ),
);
await Promise.all(contextos.map((c) => c.watch()));

const salir = async () => {
  await Promise.all(contextos.map((c) => c.dispose()));
  await servidor.close();
  hijo?.kill();
  process.exit(0);
};
process.on('SIGINT', salir);
process.on('SIGTERM', salir);
