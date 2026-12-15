// Compila main y preload para produccion.
import { build } from 'esbuild';
import { rmSync } from 'node:fs';
import { opciones, salidas } from './esbuild-electron.mjs';

rmSync('dist-electron', { recursive: true, force: true });
await Promise.all(salidas.map((s) => build(opciones(s, true))));
console.log('main y preload compilados en dist-electron/');
