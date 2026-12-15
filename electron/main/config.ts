// Configuracion local de la estacion (impresora, datos del negocio) en
// userData/config.json. No va en la BD: es propia de cada PC/caja.
import fs from 'node:fs';
import path from 'node:path';
import type { ConfigApp, ConfigImpresora, ConfigNegocio } from '../../src/types/pos';

const DEFAULT: ConfigApp = {
  negocio: {
    nombre: 'Abarrotes',
    direccion: '',
    telefono: '',
    rfc: '',
    mensajePie: '¡Gracias por su compra!',
  },
  impresora: {
    tipo: 'ninguna',
    destino: '',
    anchoPapel: 58,
    imprimirAutomatico: true,
    abrirCajonConEfectivo: true,
    cortarPapel: true,
  },
  aceleracionGpu: false,
};

let ruta = '';
let actual: ConfigApp = structuredClone(DEFAULT);

function texto(v: unknown, def: string, max = 200): string {
  return typeof v === 'string' ? v.slice(0, max) : def;
}
function booleano(v: unknown, def: boolean): boolean {
  return typeof v === 'boolean' ? v : def;
}

/** Valida y completa con valores por defecto (el archivo o el renderer pueden traer basura). */
export function normalizarConfig(entrada: unknown): ConfigApp {
  const e = (entrada ?? {}) as Partial<ConfigApp>;
  const n = (e.negocio ?? {}) as Partial<ConfigNegocio>;
  const i = (e.impresora ?? {}) as Partial<ConfigImpresora>;
  const tipos: ConfigImpresora['tipo'][] = ['ninguna', 'windows', 'red', 'archivo'];
  return {
    negocio: {
      nombre: texto(n.nombre, DEFAULT.negocio.nombre, 80),
      direccion: texto(n.direccion, '', 160),
      telefono: texto(n.telefono, '', 40),
      rfc: texto(n.rfc, '', 20),
      mensajePie: texto(n.mensajePie, DEFAULT.negocio.mensajePie, 160),
    },
    impresora: {
      tipo: tipos.includes(i.tipo as ConfigImpresora['tipo']) ? (i.tipo as ConfigImpresora['tipo']) : 'ninguna',
      destino: texto(i.destino, '', 260).trim(),
      anchoPapel: i.anchoPapel === 80 ? 80 : 58,
      imprimirAutomatico: booleano(i.imprimirAutomatico, DEFAULT.impresora.imprimirAutomatico),
      abrirCajonConEfectivo: booleano(i.abrirCajonConEfectivo, DEFAULT.impresora.abrirCajonConEfectivo),
      cortarPapel: booleano(i.cortarPapel, DEFAULT.impresora.cortarPapel),
    },
    aceleracionGpu: booleano(e.aceleracionGpu, false),
  };
}

/** Se llama antes de app.ready (decide la aceleracion por GPU). */
export function cargarConfig(carpetaUsuario: string): ConfigApp {
  ruta = path.join(carpetaUsuario, 'config.json');
  try {
    actual = normalizarConfig(JSON.parse(fs.readFileSync(ruta, 'utf8')));
  } catch {
    actual = structuredClone(DEFAULT);
  }
  return actual;
}

export function obtenerConfig(): ConfigApp {
  return structuredClone(actual);
}

export function guardarConfig(nueva: unknown): ConfigApp {
  actual = normalizarConfig(nueva);
  fs.mkdirSync(path.dirname(ruta), { recursive: true });
  const temporal = `${ruta}.tmp`;
  fs.writeFileSync(temporal, JSON.stringify(actual, null, 2), 'utf8');
  fs.renameSync(temporal, ruta);
  return obtenerConfig();
}
