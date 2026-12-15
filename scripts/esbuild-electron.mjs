// Configuracion compartida de esbuild para el proceso main y el preload.
// - main: CommonJS para Node 20 (Electron 33); better-sqlite3 queda externo
//   porque es un modulo nativo que se carga desde node_modules.
// - preload: CommonJS en un solo archivo (requisito de sandbox: true; solo
//   puede hacer require('electron')).
export const salidas = [
  { entryPoints: ['electron/main/index.ts'], outfile: 'dist-electron/main/index.js' },
  { entryPoints: ['electron/preload/index.ts'], outfile: 'dist-electron/preload/index.js' },
];

export function opciones(entrada, produccion) {
  return {
    ...entrada,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['electron', 'better-sqlite3'],
    sourcemap: produccion ? false : 'inline',
    minify: produccion,
    legalComments: 'none',
    logLevel: 'warning',
  };
}
