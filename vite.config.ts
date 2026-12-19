import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// CSP estricta solo en el build: en desarrollo el plugin de React inyecta un
// preambulo inline para HMR que una CSP sin 'unsafe-inline' bloquearia.
function cspProduccion(): Plugin {
  return {
    name: 'pepos-csp',
    apply: 'build',
    transformIndexHtml(html) {
      const csp =
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'";
      return html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`);
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), cspProduccion()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome130', // Chromium de Electron 33
    sourcemap: false,
    reportCompressedSize: false,
    rollupOptions: {
      output: {
        // React aparte: el codigo de PePOS cambia en cada version y React no. Se cargan igual al abrir (sin carga diferida).
        manualChunks: { react: ['react', 'react-dom', 'react-dom/client'] },
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
