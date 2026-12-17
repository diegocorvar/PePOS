// Preferencias guardadas en SQLite (tabla ajustes): van incluidas en los respaldos.
//
// Dos clases de claves (la sincronizacion multi-caja solo captura la primera, ver triggers trg_sync_ajustes_*):
//   GLOBALES de la tienda -> prefijo `negocio_` (nombre, direccion, telefono, RFC y pie del ticket): iguales en todas las cajas.
//   LOCALES de cada PC    -> `impresora_*` y `cajon_*` (impresora termica, columnas, cajon, puerto, atajo): NUNCA se sincronizan.
// Tambien son locales y viven fuera de la base: `aceleracionGpu` (config.json), la ventana y la carpeta de respaldos.
import { sql, transaccion } from '../connection';
import type { ConfigNegocio } from '../../../src/types/pos';
import { esModeloCajon, type ModeloCajon } from '../../../src/utils/cajonModelos';
import type { AjustesCajon, AjustesImpresora, AperturaCajon, ConexionCajon } from '../../../src/types/pos';

/** Claves globales del negocio en la tabla ajustes. */
export const CLAVES_NEGOCIO: Record<keyof ConfigNegocio, string> = {
  nombre: 'negocio_nombre',
  direccion: 'negocio_direccion',
  telefono: 'negocio_telefono',
  rfc: 'negocio_rfc',
  mensajePie: 'negocio_mensaje_pie',
};

export const MODOS_APERTURA: readonly AperturaCajon[] = ['manual', 'f12', 'al_cobrar'];

function leer(clave: string): string | undefined {
  return sql('SELECT valor FROM ajustes WHERE clave = ?').pluck().get(clave) as string | undefined;
}

function escribir(clave: string, valor: string): void {
  sql('INSERT INTO ajustes (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor').run(
    clave,
    valor,
  );
}

/** Datos del negocio; `porDefecto` (lo heredado de config.json) cubre lo que aun no se haya guardado. */
export function leerNegocio(porDefecto: ConfigNegocio): ConfigNegocio {
  const r = { ...porDefecto };
  for (const campo of Object.keys(CLAVES_NEGOCIO) as (keyof ConfigNegocio)[]) {
    const valor = leer(CLAVES_NEGOCIO[campo]);
    if (valor !== undefined) r[campo] = valor;
  }
  return r;
}

export function hayNegocioGuardado(): boolean {
  return leer(CLAVES_NEGOCIO.nombre) !== undefined;
}

export function escribirNegocio(n: ConfigNegocio): void {
  transaccion(() => {
    for (const campo of Object.keys(CLAVES_NEGOCIO) as (keyof ConfigNegocio)[]) escribir(CLAVES_NEGOCIO[campo], n[campo]);
  });
}

/** `porDefecto` aplica mientras la tienda no haya guardado un modo o un modelo. */
export function leerAjustesCajon(porDefecto: { aperturaAuto: AperturaCajon; modelo: ModeloCajon }): AjustesCajon {
  const apertura = leer('cajon_apertura_auto') as AperturaCajon | undefined;
  const modelo = leer('cajon_modelo');
  return {
    aperturaAuto: apertura && MODOS_APERTURA.includes(apertura) ? apertura : porDefecto.aperturaAuto,
    soloEfectivo: leer('cajon_solo_efectivo') !== '0',
    atajo: leer('cajon_atajo') || null,
    modelo: esModeloCajon(modelo) ? modelo : porDefecto.modelo,
    secuencia: leer('cajon_secuencia') ?? '',
    conexion: (leer('cajon_conexion') as ConexionCajon | undefined) ?? 'usb',
    impresora: leer('cajon_impresora') ?? '',
    puerto: leer('cajon_puerto') || 'COM1',
    archivo: leer('cajon_archivo') ?? '',
  };
}

export function escribirAjustesCajon(a: AjustesCajon): void {
  transaccion(() => {
    escribir('cajon_apertura_auto', a.aperturaAuto);
    escribir('cajon_solo_efectivo', a.soloEfectivo ? '1' : '0');
    escribir('cajon_atajo', a.atajo ?? '');
    escribir('cajon_modelo', a.modelo);
    escribir('cajon_secuencia', a.secuencia);
    escribir('cajon_conexion', a.conexion);
    escribir('cajon_impresora', a.impresora);
    escribir('cajon_puerto', a.puerto);
    escribir('cajon_archivo', a.archivo);
  });
}

/** Clave de la tabla por cada preferencia de la impresora */
const CLAVES_IMPRESORA: Record<keyof AjustesImpresora, string> = {
  tipo: 'impresora_tipo',
  destino: 'impresora_destino',
  anchoPapel: 'impresora_ancho',
  columnas: 'impresora_columnas',
  tamanoFuente: 'impresora_fuente_tamano',
  modo: 'impresora_modo',
  fuente: 'impresora_fuente',
  fuenteNormalTotales: 'impresora_totales_normal',
  negritas: 'impresora_negritas',
  cortarPapel: 'impresora_cortar',
};
const NUMERICAS = new Set<string>(['anchoPapel', 'columnas', 'tamanoFuente']);
const BOOLEANAS = new Set<string>(['fuenteNormalTotales', 'negritas', 'cortarPapel']);

/** Solo lo guardado, ya con su tipo; main/impresora.ts completa y valida. */
export function leerAjustesImpresora(): Record<string, unknown> {
  const guardados: Record<string, unknown> = {};
  for (const [campo, clave] of Object.entries(CLAVES_IMPRESORA)) {
    const valor = leer(clave);
    if (valor === undefined) continue;
    guardados[campo] = NUMERICAS.has(campo) ? Number(valor) : BOOLEANAS.has(campo) ? valor === '1' : valor;
  }
  return guardados;
}

export function escribirAjustesImpresora(a: AjustesImpresora): void {
  transaccion(() => {
    for (const [campo, clave] of Object.entries(CLAVES_IMPRESORA)) {
      const valor = a[campo as keyof AjustesImpresora];
      escribir(clave, typeof valor === 'boolean' ? (valor ? '1' : '0') : String(valor));
    }
  });
}
