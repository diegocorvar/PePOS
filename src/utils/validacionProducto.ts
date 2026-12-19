// Revision de la ficha antes de guardar: devuelve el PRIMER campo con problema para marcarlo y enfocarlo.
// El proceso main vuelve a validar todo; esto solo da el mensaje junto al campo.
import { pesosACentavos, textoACantidad } from './format';
import { normalizarBusqueda } from './texto';

export interface FichaValidable {
  id?: number;
  familiaId?: number;
  nombre: string;
  tipoVenta: string;
  unidadMedidaId: number;
  presCantidad: string;
  presUnidad: string;
  presTexto: string;
  sabor: string;
  costo: string;
  venta: string;
  mayoreo: string;
  cantidadMayoreo: string;
  minimo: string;
  inicial: string;
  controla: boolean;
  codigos: { codigo: string; factor: string; precio: string }[];
}

export interface ContextoValidacion {
  /** La unidad elegida admite decimales (KG, LT) */
  unidadDecimales: boolean;
  /** La unidad elegida sirve para vender a granel (KG, LT o PZA) */
  unidadGranel: boolean;
  /** Presentacion canonica que se guardara, o null */
  presentacion: string | null;
  /** La cantidad de la presentacion capturada no sirve */
  presentacionInvalida: boolean;
  /** Variantes del producto base abierto (para no repetir presentacion + sabor) */
  variantes: { id: number; presentacion: string | null; sabor: string | null }[];
}

export interface ErrorCampo {
  /** "nombre", "venta", "codigo:0"… coincide con el atributo data-campo del control */
  campo: string;
  mensaje: string;
}

const clave = (s: string | null) => normalizarBusqueda(s ?? '');

export function validarFicha(f: FichaValidable, ctx: ContextoValidacion): ErrorCampo | null {
  const error = (campo: string, mensaje: string): ErrorCampo => ({ campo, mensaje });
  if (f.nombre.trim() === '') return error('nombre', 'El nombre del producto es obligatorio');
  if (f.tipoVenta === 'granel' && !ctx.unidadGranel) return error('unidad', 'A granel se vende en KG, LT o PZA');
  if (ctx.presentacionInvalida) return error('presentacion', 'La cantidad de la presentación debe ser un número mayor que 0');
  if (f.familiaId !== undefined) {
    const repetida = ctx.variantes.some(
      (v) => v.id !== f.id && clave(v.presentacion) === clave(ctx.presentacion) && clave(v.sabor) === clave(f.sabor),
    );
    if (repetida) {
      const etiqueta = [ctx.presentacion, f.sabor.trim()].filter(Boolean).join(' · ') || 'sin presentación ni sabor';
      return error('sabor', `Este producto ya tiene la variante ${etiqueta}`);
    }
  }
  const importeInvalido = (t: string) => t.trim() !== '' && pesosACentavos(t) === null;
  const cantidadInvalida = (t: string) => t.trim() !== '' && textoACantidad(t) === null;
  if (importeInvalido(f.costo)) return error('costo', 'Precio de costo inválido');
  if (f.venta.trim() === '') return error('venta', 'El precio de venta es obligatorio');
  if (importeInvalido(f.venta)) return error('venta', 'Precio de venta inválido');
  if (importeInvalido(f.mayoreo)) return error('mayoreo', 'Precio de mayoreo inválido');
  if (cantidadInvalida(f.cantidadMayoreo)) return error('cantidadMayoreo', 'Cantidad de mayoreo inválida');

  const vistos = new Set<string>();
  for (const [i, c] of f.codigos.entries()) {
    const codigo = c.codigo.trim();
    if (codigo === '') continue;
    if (vistos.has(codigo)) return error(`codigo:${i}`, `El código ${codigo} está repetido en esta ficha`);
    vistos.add(codigo);
    if (!textoACantidad(c.factor)) return error(`factor:${i}`, `Factor inválido en el código ${codigo}`);
    if (importeInvalido(c.precio)) return error(`precioCodigo:${i}`, `Precio inválido en el código ${codigo}`);
  }

  if (cantidadInvalida(f.minimo)) return error('minimo', 'Inventario mínimo inválido');
  if (f.id === undefined && f.controla && f.tipoVenta !== 'paquete' && f.inicial.trim() !== '') {
    const n = textoACantidad(f.inicial);
    if (n === null) return error('inicial', 'Existencia inicial inválida');
    if (!ctx.unidadDecimales && !Number.isInteger(n)) return error('inicial', 'La existencia inicial debe ser un número entero para esta unidad');
  }
  return null;
}

/** Valor que, al cambiar, da por corregido el error de ese campo */
export function valorDeCampo(f: FichaValidable, campo: string): string {
  const [nombre, indice] = campo.split(':');
  const codigo = indice === undefined ? undefined : f.codigos[Number(indice)];
  switch (nombre) {
    case 'codigo':
      return codigo?.codigo ?? '';
    case 'factor':
      return codigo?.factor ?? '';
    case 'precioCodigo':
      return codigo?.precio ?? '';
    case 'unidad':
      return `${f.tipoVenta}|${f.unidadMedidaId}`;
    case 'presentacion':
      return `${f.presCantidad}|${f.presUnidad}|${f.presTexto}`;
    case 'sabor':
      return `${f.sabor}|${f.presCantidad}|${f.presUnidad}|${f.presTexto}`;
    default:
      return String(f[nombre as keyof FichaValidable] ?? '');
  }
}
