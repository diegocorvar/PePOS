// =====================================================================
// Atajo configurable para abrir el cajon: normalizacion y validacion.
// Modulo puro (sin DOM ni React): lo usan el renderer (grabador y bus de
// atajos) y el proceso main (antes de guardar).
// =====================================================================

/** Campos de un KeyboardEvent que hacen falta para nombrar una combinacion. */
export interface TeclaEvento {
  code: string;
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

/**
 * Teclas con funcion en PePOS. Los mapas de App y CajaPage se comprueban contra
 * estas claves (`satisfies`): un atajo nuevo que no se anote aqui no compila.
 */
export const ATAJOS_PEPOS = {
  F1: 'Ventas',
  F2: 'Clientes',
  F3: 'Productos',
  F4: 'Inventario',
  F5: 'Cambiar ticket',
  F6: 'Pendiente',
  F7: 'Entradas',
  F8: 'Salidas',
  F10: 'Buscar',
  F11: 'Mayoreo',
  F12: 'Cobrar',
  Insert: 'Varios',
  Delete: 'Borrar art.',
  'Ctrl+P': 'Art. común',
  'Ctrl+Enter': 'Guardar producto',
  'Ctrl+E': 'Ir al buscador',
  'Ctrl+1': 'Sub-pestaña 1',
  'Ctrl+2': 'Sub-pestaña 2',
  'Ctrl+3': 'Sub-pestaña 3',
  'Ctrl+4': 'Sub-pestaña 4',
  'Ctrl+Shift+I': 'Herramientas de desarrollo',
  Enter: 'Agregar producto',
  Escape: 'Cerrar / limpiar',
  ArrowUp: 'Seleccionar línea',
  ArrowDown: 'Seleccionar línea',
  '+': 'Aumentar cantidad',
  '-': 'Disminuir cantidad',
} as const;

export type TeclaPePOS = keyof typeof ATAJOS_PEPOS;

const WINDOWS = 'Reservada por Windows';
const EDICION = 'Reservada para editar texto';
const NAVEGADOR = 'Reservada por el navegador interno';

const RESERVADOS: Record<string, [motivo: string, accion: string]> = {
  'Alt+Tab': [WINDOWS, 'cambiar de ventana'],
  'Alt+Shift+Tab': [WINDOWS, 'cambiar de ventana'],
  'Alt+F4': [WINDOWS, 'cerrar la ventana'],
  'Alt+Space': [WINDOWS, 'menú de la ventana'],
  'Alt+Escape': [WINDOWS, 'cambiar de ventana'],
  'Alt+Enter': [WINDOWS, 'propiedades o pantalla completa'],
  'Ctrl+Escape': [WINDOWS, 'menú Inicio'],
  'Ctrl+Shift+Escape': [WINDOWS, 'Administrador de tareas'],
  'Ctrl+Alt+Delete': [WINDOWS, 'pantalla de seguridad'],
  'Shift+F10': [WINDOWS, 'menú contextual'],

  'Ctrl+C': [EDICION, 'copiar'],
  'Ctrl+V': [EDICION, 'pegar'],
  'Ctrl+Shift+V': [EDICION, 'pegar sin formato'],
  'Ctrl+X': [EDICION, 'cortar'],
  'Ctrl+A': [EDICION, 'seleccionar todo'],
  'Ctrl+Z': [EDICION, 'deshacer'],
  'Ctrl+Y': [EDICION, 'rehacer'],
  'Ctrl+Shift+Z': [EDICION, 'rehacer'],
  'Ctrl+Backspace': [EDICION, 'borrar palabra'],
  'Ctrl+Delete': [EDICION, 'borrar palabra'],
  'Ctrl+ArrowLeft': [EDICION, 'saltar palabra'],
  'Ctrl+ArrowRight': [EDICION, 'saltar palabra'],
  'Ctrl+ArrowUp': [EDICION, 'saltar párrafo'],
  'Ctrl+ArrowDown': [EDICION, 'saltar párrafo'],
  'Ctrl+Home': [EDICION, 'ir al inicio'],
  'Ctrl+End': [EDICION, 'ir al final'],

  'Ctrl+R': [NAVEGADOR, 'recargar'],
  'Ctrl+Shift+R': [NAVEGADOR, 'recargar'],
  'Ctrl+W': [NAVEGADOR, 'cerrar'],
  'Ctrl+F4': [NAVEGADOR, 'cerrar'],
  'Ctrl+Q': [NAVEGADOR, 'salir'],
  'Ctrl+N': [NAVEGADOR, 'ventana nueva'],
  'Ctrl+Shift+N': [NAVEGADOR, 'ventana privada'],
  'Ctrl+T': [NAVEGADOR, 'pestaña nueva'],
  'Ctrl+Shift+T': [NAVEGADOR, 'reabrir pestaña'],
  'Ctrl+F': [NAVEGADOR, 'buscar en la página'],
  'Ctrl+H': [NAVEGADOR, 'historial'],
  'Ctrl+J': [NAVEGADOR, 'descargas'],
  'Ctrl+S': [NAVEGADOR, 'guardar'],
  'Ctrl+O': [NAVEGADOR, 'abrir archivo'],
  'Ctrl+L': [NAVEGADOR, 'barra de direcciones'],
  'Ctrl+D': [NAVEGADOR, 'marcadores'],
  'Ctrl+U': [NAVEGADOR, 'ver código fuente'],
  'Ctrl++': [NAVEGADOR, 'acercar'],
  'Ctrl+Shift++': [NAVEGADOR, 'acercar'],
  'Ctrl+-': [NAVEGADOR, 'alejar'],
  'Ctrl+0': [NAVEGADOR, 'tamaño normal'],
  'Ctrl+Tab': [NAVEGADOR, 'cambiar de pestaña'],
  'Ctrl+Shift+Tab': [NAVEGADOR, 'cambiar de pestaña'],
};

const SOLO_MODIFICADOR = ['Control', 'Alt', 'AltGraph', 'Shift', 'Meta', 'OS', 'CapsLock', 'NumLock'];

/** Nombre de la tecla principal. Letras, numeros y F salen de e.code: no dependen de mayusculas. */
function nombreTecla(e: TeclaEvento): string {
  const fisica = /^(?:Key([A-Z])|Digit([0-9])|(F\d{1,2}))$/.exec(e.code);
  if (fisica) return fisica[1] ?? fisica[2] ?? fisica[3];
  if (e.key === ' ') return 'Space';
  if (e.key.length === 1) return e.key.toUpperCase();
  return e.key || e.code;
}

/** "Ctrl+Shift+M", "F9"... o null si solo hay modificadores presionados. */
export function comboDeEvento(e: TeclaEvento): string | null {
  if (SOLO_MODIFICADOR.includes(e.key)) return null;
  const partes = [e.metaKey && 'Win', e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift'];
  return [...partes.filter(Boolean), nombreTecla(e)].join('+');
}

export type ValidacionAtajo = { ok: true; combo: string } | { ok: false; motivo: string };

/** `combo` en la forma que produce comboDeEvento. */
export function validarAtajo(combo: string): ValidacionAtajo {
  const no = (motivo: string): ValidacionAtajo => ({ ok: false, motivo });
  const [, prefijo = '', tecla = ''] = /^((?:(?:Win|Ctrl|Alt|Shift)\+)*)(.+)$/.exec(combo) ?? [];
  const mods = prefijo.split('+');
  const ctrl = mods.includes('Ctrl');
  const alt = mods.includes('Alt');

  if (mods.includes('Win')) return no(`La tecla Windows está reservada por el sistema (${combo})`);
  if (Object.hasOwn(ATAJOS_PEPOS, combo)) return no(`Ya la usa PePOS (${combo}: ${ATAJOS_PEPOS[combo as TeclaPePOS]})`);
  if (Object.hasOwn(RESERVADOS, combo)) {
    const [motivo, accion] = RESERVADOS[combo];
    return no(`${motivo} (${combo}: ${accion})`);
  }
  if (ctrl && alt) return no(`Ctrl+Alt equivale a AltGr en teclados en español y se usa para escribir @, \\ o ~ (${combo})`);

  const esFuncion = /^F(?:[1-9]|1\d|2[0-4])$/.test(tecla);
  if (!esFuncion) {
    if (!ctrl && !alt) return no(`Sin Ctrl o Alt, ${combo} interfiere con el escáner, la escritura o la navegación`);
    if (!/^[A-Z0-9]$/.test(tecla)) return no(`Usa Ctrl o Alt con una letra o un número, o una tecla F libre (${combo})`);
  }
  // El proceso main intercepta estas teclas con cualquier modificador
  if (['F5', 'F11', 'F12'].includes(tecla)) return no(`Ya la usa PePOS (${tecla}: ${ATAJOS_PEPOS[tecla as TeclaPePOS]})`);
  return { ok: true, combo };
}
