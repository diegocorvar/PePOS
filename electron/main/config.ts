// Configuracion local de la estacion en userData/config.json (hoy: aceleracion por GPU, que es de cada PC).
// Los datos del negocio (encabezado del ticket) son GLOBALES: viven en la tabla `ajustes` (claves `negocio_*`) y
// viajan en los respaldos y entre cajas; `negocio` se conserva aqui solo para heredarlo mientras la base no lo tenga.
// La impresora y el cajon (locales de cada PC) viven en `ajustes` (`impresora_*`, `cajon_*`); `impresora` se
// conserva aqui solo para heredar la configuracion anterior.
import fs from 'node:fs';
import path from 'node:path';
import { hayBaseAbierta } from '../db/connection';
import { escribirNegocio, hayNegocioGuardado, leerNegocio } from '../db/repositories/ajustes';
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
    abrirCajonConEfectivo: true,
    cortarPapel: true,
  },
  aceleracionGpu: false,
};

let ruta = '';
let actual: ConfigApp = structuredClone(DEFAULT);
/** El archivo existia y se pudo leer (sus datos de negocio son del usuario, no los de fabrica). */
let leidoDeArchivo = false;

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
    leidoDeArchivo = true;
  } catch {
    actual = structuredClone(DEFAULT);
  }
  return actual;
}

/** Con la base abierta, los datos del negocio salen de `ajustes` (globales); el archivo solo aporta lo heredado. */
export function obtenerConfig(): ConfigApp {
  const config = structuredClone(actual);
  if (hayBaseAbierta()) config.negocio = leerNegocio(actual.negocio);
  return config;
}

/** Primera vez en v5: el negocio que estaba en config.json pasa a la base para que sea el mismo en todas las cajas. */
export function sembrarNegocioEnBase(): void {
  if (leidoDeArchivo && hayBaseAbierta() && !hayNegocioGuardado()) escribirNegocio(actual.negocio);
}

export function guardarConfig(nueva: unknown): ConfigApp {
  const normalizada = normalizarConfig(nueva);
  if (hayBaseAbierta()) {
    escribirNegocio(normalizada.negocio);
    actual = { ...normalizada, negocio: actual.negocio }; // el archivo conserva solo lo heredado
  } else {
    actual = normalizada;
  }
  fs.mkdirSync(path.dirname(ruta), { recursive: true });
  const temporal = `${ruta}.tmp`;
  fs.writeFileSync(temporal, JSON.stringify(actual, null, 2), 'utf8');
  fs.renameSync(temporal, ruta);
  return obtenerConfig();
}
