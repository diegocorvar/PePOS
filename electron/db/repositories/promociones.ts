// Promociones por cantidad (F3 > Promociones). La tabla promociones_cantidad ya existia (esquema v6 y Supabase 0001):
// aqui solo se administra. F1 las aplica en calcularPrecio (tickets.ts): codigo con precio propio > promocion >
// mayoreo automatico > precio normal. Viajan a la nube como hijos de la ficha del producto (triggers trg_sync_promociones_*).
//
// Eliminar es baja logica (activa = 0), como el resto del catalogo: ticket_detalles.promocion_id la sigue apuntando y
// la fila no se borra jamas desde la UI. Como UNIQUE(producto_id, cantidad_desde) incluye las inactivas, un alta (o un
// cambio de «desde») que cae en el lugar de una inactiva la reutiliza en vez de insertar otra fila.
import { sql, transaccion } from '../connection';
import { nuevoId } from '../identidad';
import { ErrorNegocio, bool } from './comun';
import { esPorPeso } from '../../../src/utils/cantidades';
import { formatoCantidad } from '../../../src/utils/format';
import { MAX_NOMBRE_PROMOCION, validarPromocion } from '../../../src/utils/promociones';
import type { ProductoPromocion, Promocion, PromocionInput, TipoVenta } from '../../../src/types/pos';

interface FilaProducto {
  id: number;
  nombre_completo: string;
  codigo_principal: string | null;
  tipo_venta: TipoVenta;
  unidad_clave: string;
  activo: number;
  eliminado: number;
  precio_venta_centavos: number;
  precio_costo_centavos: number;
  precio_mayoreo_centavos: number;
  cantidad_mayoreo: number;
}

interface FilaPromocion {
  id: number;
  nombre: string | null;
  producto_id: number;
  cantidad_desde: number;
  cantidad_hasta: number | null;
  precio_unitario_centavos: number;
  activa: number;
}

const SELECT_PRODUCTO = `
  SELECT p.id, v.nombre_completo, v.codigo_principal, p.tipo_venta, u.clave AS unidad_clave, v.activo, v.eliminado,
         p.precio_venta_centavos, p.precio_costo_centavos, p.precio_mayoreo_centavos, p.cantidad_mayoreo
  FROM v_productos p
  JOIN v_productos_busqueda v ON v.producto_id = p.id
  JOIN unidades_medida u      ON u.id = p.unidad_medida_id`;

const SELECT_LISTA = `
  SELECT pr.id, pr.nombre, pr.producto_id, pr.cantidad_desde, pr.cantidad_hasta, pr.precio_unitario_centavos, pr.activa,
         v.nombre_completo, v.codigo_principal, p.tipo_venta, u.clave AS unidad_clave, v.activo,
         p.precio_venta_centavos, p.precio_costo_centavos
  FROM promociones_cantidad pr
  JOIN v_productos p          ON p.id = pr.producto_id
  JOIN v_productos_busqueda v ON v.producto_id = pr.producto_id
  JOIN unidades_medida u      ON u.id = p.unidad_medida_id`;

type FilaLista = FilaPromocion & Omit<FilaProducto, 'id' | 'eliminado' | 'precio_mayoreo_centavos' | 'cantidad_mayoreo'>;

function aPromocion(f: FilaLista): Promocion {
  return {
    id: f.id,
    nombre: f.nombre,
    productoId: f.producto_id,
    producto: f.nombre_completo,
    codigoPrincipal: f.codigo_principal,
    unidadClave: f.unidad_clave,
    porPeso: esPorPeso(f.tipo_venta, f.unidad_clave),
    productoActivo: bool(f.activo),
    desde: f.cantidad_desde,
    hasta: f.cantidad_hasta,
    precioCentavos: f.precio_unitario_centavos,
    precioVentaCentavos: f.precio_venta_centavos,
    precioCostoCentavos: f.precio_costo_centavos,
  };
}

/** Promociones activas de productos no eliminados (el articulo comun, id negativo, nunca tiene). */
export function listarPromociones(): Promocion[] {
  const filas = sql(
    `${SELECT_LISTA} WHERE pr.activa = 1 AND v.eliminado = 0
     ORDER BY v.nombre_completo COLLATE NOCASE, pr.cantidad_desde`,
  ).all() as FilaLista[];
  return filas.map(aPromocion);
}

function filaProducto(productoId: number): FilaProducto | null {
  if (productoId <= 0) return null;
  return (sql(`${SELECT_PRODUCTO} WHERE p.id = ?`).get(productoId) as FilaProducto | undefined) ?? null;
}

function promocionesActivas(productoId: number): FilaPromocion[] {
  return sql(
    `SELECT id, nombre, producto_id, cantidad_desde, cantidad_hasta, precio_unitario_centavos, activa
     FROM promociones_cantidad WHERE producto_id = ? AND activa = 1 ORDER BY cantidad_desde`,
  ).all(productoId) as FilaPromocion[];
}

export function productoParaPromocion(productoId: number): ProductoPromocion | null {
  const p = filaProducto(productoId);
  if (!p || bool(p.eliminado)) return null;
  return {
    productoId: p.id,
    nombreCompleto: p.nombre_completo,
    codigoPrincipal: p.codigo_principal,
    unidadClave: p.unidad_clave,
    porPeso: esPorPeso(p.tipo_venta, p.unidad_clave),
    activo: bool(p.activo),
    precioVentaCentavos: p.precio_venta_centavos,
    precioCostoCentavos: p.precio_costo_centavos,
    precioMayoreoCentavos: p.precio_mayoreo_centavos,
    cantidadMayoreo: p.cantidad_mayoreo,
    promociones: promocionesActivas(p.id).map((r) => ({
      id: r.id,
      nombre: r.nombre,
      desde: r.cantidad_desde,
      hasta: r.cantidad_hasta,
      precioCentavos: r.precio_unitario_centavos,
    })),
  };
}

function promocionPorId(id: number): FilaPromocion | undefined {
  return sql(
    `SELECT id, nombre, producto_id, cantidad_desde, cantidad_hasta, precio_unitario_centavos, activa
     FROM promociones_cantidad WHERE id = ?`,
  ).get(id) as FilaPromocion | undefined;
}

function leerPromocion(id: number): Promocion {
  const f = sql(`${SELECT_LISTA} WHERE pr.id = ?`).get(id) as FilaLista | undefined;
  if (!f) throw new ErrorNegocio('Promoción no encontrada');
  return aPromocion(f);
}

/** Cantidades REAL sin ruido binario (3 decimales como maximo, ya validados) */
const limpiar = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Alta o edicion. Valida unidad (enteros en piezas, 3 decimales en KG/LT), rango y traslapes contra las demas
 * promociones activas del producto, todo dentro de la transaccion (otra caja pudo haber bajado una por sync).
 */
export function guardarPromocion(input: PromocionInput): Promocion {
  return transaccion(() => {
    const prod = filaProducto(input.productoId);
    if (!prod || bool(prod.eliminado)) throw new ErrorNegocio('El producto no existe o fue eliminado');
    const porPeso = esPorPeso(prod.tipo_venta, prod.unidad_clave);
    const nombre = input.nombre.trim().replace(/\s+/g, ' ').slice(0, MAX_NOMBRE_PROMOCION);
    const desde = limpiar(input.desde);
    const hasta = input.hasta === null ? null : limpiar(input.hasta);

    const actual = input.id === undefined ? undefined : promocionPorId(input.id);
    if (input.id !== undefined && (!actual || !bool(actual.activa))) {
      throw new ErrorNegocio('La promoción ya no existe (pudo eliminarse en otra caja)');
    }
    // Cambiar de producto = baja de la promocion en el producto anterior + alta en el nuevo (nunca se mueve una fila
    // entre productos: cada ficha sincroniza su propio conjunto de promociones)
    const mismaFila = actual !== undefined && actual.producto_id === prod.id;

    const otras = promocionesActivas(prod.id)
      .filter((r) => !(mismaFila && r.id === actual!.id))
      .map((r) => ({ id: r.id, desde: r.cantidad_desde, hasta: r.cantidad_hasta }));
    const error = validarPromocion(
      { nombre, desde, hasta, precioCentavos: input.precioCentavos },
      porPeso,
      otras,
      (n) => formatoCantidad(n, porPeso),
    );
    if (error) throw new ErrorNegocio(error.mensaje);

    if (actual && !mismaFila) retirar(actual.id);

    // Una inactiva del mismo producto que ya ocupa ese «desde» (UNIQUE) se reutiliza
    const ocupante = sql(
      'SELECT id FROM promociones_cantidad WHERE producto_id = ? AND cantidad_desde = ? AND activa = 0',
    ).pluck().get(prod.id, desde) as number | undefined;

    let id: number;
    if (mismaFila && ocupante === undefined) {
      id = actual!.id;
    } else if (ocupante !== undefined) {
      if (mismaFila) retirar(actual!.id);
      id = ocupante;
    } else {
      id = nuevoId('promociones_cantidad');
      sql(
        `INSERT INTO promociones_cantidad (id, nombre, producto_id, cantidad_desde, cantidad_hasta, precio_unitario_centavos, activa)
         VALUES (?, ?, ?, ?, ?, ?, 1)`,
      ).run(id, nombre, prod.id, desde, hasta, input.precioCentavos);
      return leerPromocion(id);
    }
    const previa = promocionPorId(id)!;
    const igual =
      previa.activa === 1 &&
      previa.nombre === nombre &&
      previa.cantidad_desde === desde &&
      previa.cantidad_hasta === hasta &&
      previa.precio_unitario_centavos === input.precioCentavos;
    // Sin cambios no se escribe: no ensucia la cola de sincronizacion
    if (!igual) {
      sql(
        `UPDATE promociones_cantidad SET nombre = ?, cantidad_desde = ?, cantidad_hasta = ?, precio_unitario_centavos = ?, activa = 1
         WHERE id = ?`,
      ).run(nombre, desde, hasta, input.precioCentavos, id);
    }
    return leerPromocion(id);
  });
}

function retirar(id: number): void {
  sql('UPDATE promociones_cantidad SET activa = 0 WHERE id = ? AND activa = 1').run(id);
}

/** Baja logica. Las lineas de tickets abiertos conservan su precio hasta que cambie su cantidad. */
export function eliminarPromocion(id: number): void {
  transaccion(() => {
    const actual = promocionPorId(id);
    if (!actual || !bool(actual.activa)) throw new ErrorNegocio('La promoción ya no existe (pudo eliminarse en otra caja)');
    retirar(id);
  });
}
