// =====================================================================
// Productos: busqueda en caja, catalogo, alta/edicion y ajustes de inventario.
// =====================================================================
import { sql, transaccion, normalizarTexto } from '../connection';
import { nuevoId } from '../identidad';
import { CODIGO_ARTICULO_COMUN, ErrorNegocio, bool, esEntero, redondear6, textoONulo } from './comun';
import { registrarMovimiento } from './inventario';
import {
  MAX_CANTIDAD_PRESENTACION,
  construirPresentacion,
  parsearPresentacion,
  redondearCantidadPresentacion,
  unidadCanonica,
} from '../../../src/utils/presentacion';
import { motivoIncompatible } from '../../../src/utils/familias';
import { claveSinCeros, variantesConCeros } from '../../../src/utils/codigoSinCeros';
import { formatoCantidad } from '../../../src/utils/format';
import { unidadValidaGranel } from '../../../src/utils/cantidades';
import type {
  Catalogos,
  CodigoProducto,
  CorregirCodigoInput,
  DuenoCodigo,
  FamiliaDestino,
  FamiliaListado,
  FiltrosFamilias,
  ListadoFamilias,
  ListadoProductos,
  MoverAFamiliaInput,
  OpcionCatalogo,
  OrdenFamilias,
  ProductoBusqueda,
  ProveedorOpcion,
  ProductoDetalle,
  ProductoGuardarInput,
  ProveedorAsignado,
  ResultadoCorregirCodigo,
  ResultadoEliminar,
  ResultadoMover,
  SugerenciaCodigo,
  TipoVenta,
  VarianteResumen,
} from '../../../src/types/pos';

interface FilaBusqueda {
  producto_id: number;
  nombre_completo: string;
  tipo_venta: TipoVenta;
  unidad_clave: string;
  precio_venta_centavos: number;
  stock: number;
  codigo_principal: string | null;
  es_acceso_rapido: number;
}

const SELECT_BUSQUEDA = `
  SELECT v.producto_id, v.nombre_completo, v.tipo_venta, u.clave AS unidad_clave,
         v.precio_venta_centavos, v.stock, v.codigo_principal, v.es_acceso_rapido
  FROM v_productos_busqueda v
  JOIN v_productos p      ON p.id = v.producto_id
  JOIN unidades_medida u  ON u.id = p.unidad_medida_id`;

function aBusqueda(f: FilaBusqueda): ProductoBusqueda {
  return {
    productoId: f.producto_id,
    nombreCompleto: f.nombre_completo,
    tipoVenta: f.tipo_venta,
    unidadClave: f.unidad_clave,
    precioVentaCentavos: f.precio_venta_centavos,
    stock: f.stock,
    codigoPrincipal: f.codigo_principal,
    esAccesoRapido: bool(f.es_acceso_rapido),
  };
}

/** Patrones LIKE por palabra: "coca 600" -> ['%coca%', '%600%'] (todas deben coincidir). */
function patrones(texto: string): string[] {
  return normalizarTexto(texto)
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6)
    .map((p) => `%${p.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
}

function condicionPalabras(campo: string, n: number): string {
  return Array.from({ length: n }, () => `normalizar(${campo}) LIKE ? ESCAPE '\\'`).join(' AND ');
}

export function productoBusquedaPorId(productoId: number): ProductoBusqueda | null {
  const fila = sql(`${SELECT_BUSQUEDA} WHERE v.producto_id = ?`).get(productoId) as FilaBusqueda | undefined;
  return fila ? aBusqueda(fila) : null;
}

/** Buscador F10: coincidencia exacta de codigo primero, luego por palabras en marca + producto base + presentacion + sabor. */
export function buscarProductos(texto: string, limite = 60): ProductoBusqueda[] {
  const limpio = texto.trim();
  if (limpio === '') return [];

  const resultado: ProductoBusqueda[] = [];
  const porCodigo = sql(
    `${SELECT_BUSQUEDA} WHERE v.activo = 1 AND v.producto_id IN
       (SELECT producto_id FROM producto_codigos WHERE codigo_barras = ? AND eliminado = 0)`,
  ).all(limpio) as FilaBusqueda[];
  resultado.push(...porCodigo.map(aBusqueda));

  const pats = patrones(limpio);
  if (pats.length > 0) {
    const filas = sql(
      `${SELECT_BUSQUEDA}
       WHERE v.activo = 1 AND ${condicionPalabras('v.nombre_completo', pats.length)}
       ORDER BY v.nombre_completo COLLATE NOCASE
       LIMIT ${Math.trunc(limite)}`,
    ).all(...pats) as FilaBusqueda[];
    const vistos = new Set(resultado.map((r) => r.productoId));
    for (const f of filas) if (!vistos.has(f.producto_id)) resultado.push(aBusqueda(f));
  }
  return resultado.slice(0, limite);
}

// ---------------------------------------------------------------------
// Escaner: respaldo exacto ignorando ceros a la izquierda (src/utils/codigoSinCeros.ts)
// ---------------------------------------------------------------------
interface FilaCodigoSinCeros {
  id: number;
  producto_id: number;
  codigo_barras: string;
  descripcion_presentacion: string | null;
  factor_conversion: number;
  precio_venta_centavos: number | null;
  es_principal: number;
  activo: number;
}

export type CoincidenciaSinCeros =
  | { tipo: 'ninguna' }
  | { tipo: 'varias'; total: number }
  | { tipo: 'unica'; sugerencia: SugerenciaCodigo };

/**
 * Solo se llama cuando `codigo_barras = ?` no encontro nada. Busca las otras formas del codigo con
 * distintos ceros a la izquierda (IN sobre el indice UNIQUE, sin recorrer la tabla) entre los productos activos.
 * Si hay mas de un codigo no se adivina.
 */
export function buscarCodigoSinCeros(codigo: string): CoincidenciaSinCeros {
  const formas = variantesConCeros(codigo);
  if (formas.length === 0) return { tipo: 'ninguna' };
  const filas = sql(
    `SELECT c.id, c.producto_id, c.codigo_barras, c.descripcion_presentacion, c.factor_conversion,
            c.precio_venta_centavos, c.es_principal, p.activo
     FROM producto_codigos c JOIN v_productos p ON p.id = c.producto_id
     WHERE c.codigo_barras IN (SELECT value FROM json_each(?)) AND c.eliminado = 0 AND p.activo = 1`,
  ).all(JSON.stringify(formas)) as FilaCodigoSinCeros[];
  if (filas.length === 0) return { tipo: 'ninguna' };
  if (filas.length > 1) return { tipo: 'varias', total: filas.length };

  const f = filas[0];
  const producto = productoBusquedaPorId(f.producto_id);
  if (!producto) return { tipo: 'ninguna' };
  const pieza = f.factor_conversion === 1;
  return {
    tipo: 'unica',
    sugerencia: {
      producto,
      codigoRegistrado: f.codigo_barras,
      presentacion: pieza ? null : (f.descripcion_presentacion ?? `${formatoCantidad(f.factor_conversion)} ${producto.unidadClave}`),
      precioCentavos: f.precio_venta_centavos ?? Math.round(f.factor_conversion * producto.precioVentaCentavos),
      correccion: codigo.length > f.codigo_barras.length ? 'reemplazar' : 'agregar',
    },
  };
}

/**
 * Guarda el codigo escaneado de un producto cuyo codigo registrado solo difiere en ceros a la izquierda.
 * - Si lo registrado es la forma truncada (menos ceros) se reemplaza: la fila vieja queda como lapida (las ventas
 *   conservan su codigo_id y el numero con que se vendieron) y una fila nueva recibe la forma completa con la misma
 *   presentacion, factor, precio y marca de principal. Asi la baja de la forma vieja viaja antes que cualquier alta
 *   de ese numero en otro producto (ver armarLote). La forma vieja sigue encontrandose por este respaldo.
 * - Si lo registrado ya es la forma completa no se toca: lo escaneado se agrega como codigo adicional
 *   con la misma presentacion, factor y precio, y ambos entran directo.
 */
export function corregirCodigoSinCeros(input: CorregirCodigoInput): ResultadoCorregirCodigo {
  const anterior = input.codigoAnterior.trim();
  const nuevo = input.codigoNuevo.trim();
  const clave = claveSinCeros(nuevo);
  if (clave === null || anterior === nuevo || anterior.replace(/^0+/, '') !== clave) {
    throw new ErrorNegocio('Solo se puede guardar un código que difiera del registrado en ceros a la izquierda');
  }
  return transaccion(() => {
    const fila = sql(
      `SELECT c.id, c.producto_id, c.codigo_barras, c.descripcion_presentacion, c.factor_conversion,
              c.precio_venta_centavos, c.es_principal, p.activo
       FROM producto_codigos c JOIN v_productos p ON p.id = c.producto_id
       WHERE c.codigo_barras = ? AND c.eliminado = 0`,
    ).get(anterior) as FilaCodigoSinCeros | undefined;
    if (!fila || fila.producto_id !== input.productoId) {
      throw new ErrorNegocio(`El código ${anterior} ya no pertenece a este producto`);
    }
    if (fila.activo !== 1) throw new ErrorNegocio('El producto está inactivo');

    const dueno = sql('SELECT producto_id FROM producto_codigos WHERE codigo_barras = ? AND eliminado = 0').pluck().get(nuevo) as
      | number
      | undefined;
    if (dueno === input.productoId) return { correccion: 'sin_cambios' as const, codigo: nuevo };
    if (dueno !== undefined) throw new ErrorNegocio(`El código ${nuevo} ya pertenece a otro producto`);

    const reemplazar = nuevo.length > anterior.length;
    // Primero la baja (libera el principal: el indice unico admite uno solo), despues el alta
    if (reemplazar) sql('UPDATE producto_codigos SET eliminado = 1, es_principal = 0 WHERE id = ?').run(fila.id);
    sql(
      `INSERT INTO producto_codigos (id, codigo_barras, descripcion_presentacion, factor_conversion,
         precio_venta_centavos, es_principal, producto_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      nuevoId('producto_codigos'),
      nuevo,
      fila.descripcion_presentacion,
      fila.factor_conversion,
      fila.precio_venta_centavos,
      reemplazar ? fila.es_principal : 0,
      input.productoId,
    );
    return { correccion: reemplazar ? ('reemplazar' as const) : ('agregar' as const), codigo: nuevo };
  });
}

export function productosAccesoRapido(): ProductoBusqueda[] {
  const filas = sql(
    `${SELECT_BUSQUEDA} WHERE v.activo = 1 AND v.es_acceso_rapido = 1
     ORDER BY v.nombre_completo COLLATE NOCASE LIMIT 40`,
  ).all() as FilaBusqueda[];
  return filas.map(aBusqueda);
}

// ---------------------------------------------------------------------
// Familias (producto base) y variantes
// ---------------------------------------------------------------------
interface FilaVariante {
  producto_id: number;
  familia_id: number;
  presentacion: string | null;
  sabor: string | null;
  nombre_completo: string;
  codigo_principal: string | null;
  precio_venta_centavos: number;
  stock: number;
  inventario_minimo: number;
  variante_activa: number;
}

/** Variantes de varias familias en una sola consulta (json_each evita una sentencia por cantidad de ids). */
function variantesDe(familiaIds: number[]): Map<number, VarianteResumen[]> {
  const filas = sql(
    `SELECT v.producto_id, v.familia_id, v.presentacion, v.sabor, v.nombre_completo, v.codigo_principal,
            v.precio_venta_centavos, v.stock, p.inventario_minimo, p.activo AS variante_activa
     FROM v_productos_busqueda v
     JOIN productos p ON p.id = v.producto_id
     WHERE v.familia_id IN (SELECT value FROM json_each(?)) AND v.eliminado = 0
     ORDER BY v.familia_id,
       COALESCE(p.presentacion_unidad, '~'), COALESCE(p.presentacion_cantidad, 0),  -- 250 ml, 500 ml, 1000 ml (no "1000" antes que "250"); texto libre al final
       COALESCE(v.presentacion, '') COLLATE NOCASE, COALESCE(v.sabor, '') COLLATE NOCASE, v.producto_id`,
  ).all(JSON.stringify(familiaIds)) as FilaVariante[];
  const mapa = new Map<number, VarianteResumen[]>();
  for (const f of filas) {
    const lista = mapa.get(f.familia_id) ?? [];
    lista.push({
      id: f.producto_id,
      presentacion: f.presentacion,
      sabor: f.sabor,
      nombreCompleto: f.nombre_completo,
      codigoPrincipal: f.codigo_principal,
      precioVentaCentavos: f.precio_venta_centavos,
      inventarioActual: f.stock,
      inventarioMinimo: f.inventario_minimo,
      activo: bool(f.variante_activa),
    });
    mapa.set(f.familia_id, lista);
  }
  return mapa;
}

/**
 * Clave de orden de cada criterio, calculada en SQL sobre la familia `f`. Lista blanca: el texto se
 * interpola en la consulta, nunca llega del renderer. `texto` = comparar sin mayusculas; los vacios van al final.
 */
const NOMBRE_FAMILIA = `trim(COALESCE(m.nombre || ' ', '') || f.nombre)`;

const CLAVES_ORDEN: Record<OrdenFamilias, { clave: string; texto: boolean }> = {
  nombre: { clave: NOMBRE_FAMILIA, texto: true },
  marca: { clave: 'm.nombre', texto: true },
  departamento: { clave: 'd.nombre', texto: true },
  proveedor: {
    clave: `(SELECT MIN(pr.nombre) FROM producto_proveedores pp
             JOIN productos p ON p.id = pp.producto_id
             JOIN proveedores pr ON pr.id = pp.proveedor_id WHERE p.familia_id = f.id)`,
    texto: true,
  },
  precio: { clave: '(SELECT MIN(p.precio_venta_centavos) FROM productos p WHERE p.familia_id = f.id)', texto: false },
  unidad: { clave: 'u.clave', texto: true },
  tipoVenta: { clave: 'f.tipo_venta', texto: true },
  existencia: { clave: '(SELECT SUM(p.inventario_actual) FROM productos p WHERE p.familia_id = f.id)', texto: false },
};

/**
 * WHERE por variante: excluye el articulo comun, oculta las inactivas salvo `mostrarInactivos` y aplica la
 * busqueda por palabras o codigo exacto.
 */
function condicionBusqueda(texto: string, mostrarInactivos: boolean): { where: string; params: unknown[] } {
  const limpio = texto.trim();
  const pats = patrones(limpio);
  const where: string[] = ['v.eliminado = 0', 'v.producto_id NOT IN (SELECT producto_id FROM producto_codigos WHERE codigo_barras = ?)'];
  const params: unknown[] = [CODIGO_ARTICULO_COMUN];
  if (!mostrarInactivos) where.push('v.activo = 1');
  if (pats.length > 0) {
    where.push(
      `(${condicionPalabras('v.nombre_completo', pats.length)}
        OR v.producto_id IN (SELECT producto_id FROM producto_codigos WHERE codigo_barras = ? AND eliminado = 0))`,
    );
    params.push(...pats, limpio);
  }
  return { where: where.join(' AND '), params };
}

/**
 * F3: productos base que tienen alguna variante que coincide (por nombre completo o codigo), con todas sus
 * variantes. Los filtros (marca, departamento, proveedor, unidad, tipo de venta) se combinan con AND entre si y
 * con la busqueda; el proveedor se evalua sobre la relacion producto_proveedores de cualquiera de las variantes.
 */
export function listarFamilias(filtros: FiltrosFamilias, limite = 150): ListadoFamilias {
  const { where, params } = condicionBusqueda(filtros.texto, filtros.mostrarInactivos);
  const condiciones = [`f.id IN (SELECT v.familia_id FROM v_productos_busqueda v WHERE ${where})`];
  const args: unknown[] = [...params];
  if (filtros.marcaId !== null) {
    condiciones.push('f.marca_id = ?');
    args.push(filtros.marcaId);
  }
  if (filtros.departamentoId !== null) {
    condiciones.push('f.departamento_id = ?');
    args.push(filtros.departamentoId);
  }
  if (filtros.unidadId !== null) {
    condiciones.push('f.unidad_medida_id = ?');
    args.push(filtros.unidadId);
  }
  if (filtros.tipoVenta !== null) {
    condiciones.push('f.tipo_venta = ?');
    args.push(filtros.tipoVenta);
  }
  if (filtros.proveedorId !== null) {
    condiciones.push(
      `f.id IN (SELECT p.familia_id FROM producto_proveedores pp JOIN productos p ON p.id = pp.producto_id WHERE pp.proveedor_id = ?)`,
    );
    args.push(filtros.proveedorId);
  }

  const { clave, texto } = CLAVES_ORDEN[filtros.orden] ?? CLAVES_ORDEN.nombre;
  const dir = filtros.descendente ? 'DESC' : 'ASC';
  const orden = `(${clave} IS NULL), ${clave}${texto ? ' COLLATE NOCASE' : ''} ${dir}, ${NOMBRE_FAMILIA} COLLATE NOCASE, f.id`;
  const desde = `FROM productos_familia f
     LEFT JOIN marcas m         ON m.id = f.marca_id
     LEFT JOIN departamentos d  ON d.id = f.departamento_id
     JOIN unidades_medida u     ON u.id = f.unidad_medida_id`;

  const familias = sql(
    `SELECT f.id, ${NOMBRE_FAMILIA} AS nombre, f.tipo_venta, u.clave AS unidad_clave,
            f.marca_id, m.nombre AS marca_nombre, f.departamento_id, d.nombre AS departamento_nombre,
            (SELECT group_concat(DISTINCT pp.proveedor_id) FROM producto_proveedores pp
             JOIN productos p ON p.id = pp.producto_id WHERE p.familia_id = f.id) AS proveedores_ids
     ${desde}
     WHERE ${condiciones.join(' AND ')}
     ORDER BY ${orden}
     LIMIT ${Math.trunc(limite)}`,
  ).all(...args) as {
    id: number;
    nombre: string;
    tipo_venta: TipoVenta;
    unidad_clave: string;
    marca_id: number | null;
    marca_nombre: string | null;
    departamento_id: number | null;
    departamento_nombre: string | null;
    proveedores_ids: string | null;
  }[];

  const coinciden = sql(`SELECT COUNT(*) ${desde} WHERE ${condiciones.join(' AND ')}`)
    .pluck()
    .get(...args) as number;
  const base = condicionBusqueda('', filtros.mostrarInactivos);
  const total = sql(`SELECT COUNT(DISTINCT v.familia_id) FROM v_productos_busqueda v WHERE ${base.where}`)
    .pluck()
    .get(...base.params) as number;

  const variantes = variantesDe(familias.map((f) => f.id));
  return {
    coinciden,
    total,
    familias: familias.map(
      (f): FamiliaListado => ({
        familiaId: f.id,
        nombre: f.nombre,
        marcaId: f.marca_id,
        marcaNombre: f.marca_nombre,
        departamentoId: f.departamento_id,
        departamentoNombre: f.departamento_nombre,
        proveedoresIds: f.proveedores_ids ? f.proveedores_ids.split(',').map(Number) : [],
        tipoVenta: f.tipo_venta,
        unidadClave: f.unidad_clave,
        variantes: variantes.get(f.id) ?? [],
      }),
    ),
  };
}

/**
 * Clave de orden por variante (F4), con el mismo criterio que CLAVES_ORDEN pero sobre `p` (variante) en lugar
 * de la familia. Lista blanca: el texto se interpola en la consulta, nunca llega del renderer.
 */
const CLAVES_ORDEN_VARIANTE: Record<OrdenFamilias, { clave: string; texto: boolean }> = {
  nombre: { clave: 'v.nombre_completo', texto: true },
  marca: { clave: 'm.nombre', texto: true },
  departamento: { clave: 'd.nombre', texto: true },
  proveedor: {
    clave: `(SELECT MIN(pr.nombre) FROM producto_proveedores pp JOIN proveedores pr ON pr.id = pp.proveedor_id WHERE pp.producto_id = p.id)`,
    texto: true,
  },
  precio: { clave: 'p.precio_venta_centavos', texto: false },
  unidad: { clave: 'u.clave', texto: true },
  tipoVenta: { clave: 'f.tipo_venta', texto: true },
  existencia: { clave: 'p.inventario_actual', texto: false },
};

/**
 * Bajo stock (sobre `p` = productos y `f` = su familia): controla inventario, no es paquete, tiene un minimo
 * capturado (> 0) y su existencia esta en el minimo o por debajo. Un minimo en 0 significa «sin alerta»: asi los
 * cientos de existencias negativas heredadas de Eleventa sin minimo no inflan el numero.
 */
const CONDICION_BAJO_STOCK = `(f.controla_inventario = 1 AND f.tipo_venta <> 'paquete' AND p.inventario_minimo > 0
  AND p.inventario_actual <= p.inventario_minimo)`;

/** Cuantas variantes activas estan en bajo stock (indicador de la barra superior). Recorre una sola vez `productos`. */
export function contarBajoStock(): number {
  return sql(
    `SELECT COUNT(*) FROM productos p JOIN productos_familia f ON f.id = p.familia_id
     WHERE p.activo = 1 AND p.eliminado = 0 AND f.activo = 1 AND f.eliminado = 0 AND ${CONDICION_BAJO_STOCK}`,
  )
    .pluck()
    .get() as number;
}

/**
 * F4: lista plana de variantes con la misma busqueda, filtros y orden de F3. Cuando hay texto, las variantes
 * cuyo codigo de barras coincide exactamente van primero (lector de codigos), sin importar el orden elegido.
 */
export function listarInventario(filtros: FiltrosFamilias, limite = 300): ListadoProductos {
  const { where, params } = condicionBusqueda(filtros.texto, filtros.mostrarInactivos);
  const condiciones = [where];
  const args: unknown[] = [...params];
  if (filtros.marcaId !== null) {
    condiciones.push('f.marca_id = ?');
    args.push(filtros.marcaId);
  }
  if (filtros.departamentoId !== null) {
    condiciones.push('f.departamento_id = ?');
    args.push(filtros.departamentoId);
  }
  if (filtros.unidadId !== null) {
    condiciones.push('f.unidad_medida_id = ?');
    args.push(filtros.unidadId);
  }
  if (filtros.tipoVenta !== null) {
    condiciones.push('f.tipo_venta = ?');
    args.push(filtros.tipoVenta);
  }
  if (filtros.proveedorId !== null) {
    condiciones.push('EXISTS (SELECT 1 FROM producto_proveedores pp WHERE pp.producto_id = p.id AND pp.proveedor_id = ?)');
    args.push(filtros.proveedorId);
  }
  if (filtros.bajoStock) condiciones.push(CONDICION_BAJO_STOCK);

  const { clave, texto } = CLAVES_ORDEN_VARIANTE[filtros.orden] ?? CLAVES_ORDEN_VARIANTE.nombre;
  const dir = filtros.descendente ? 'DESC' : 'ASC';
  const limpio = filtros.texto.trim();
  const argsOrden: unknown[] = [];
  const primeroCodigo = limpio === ''
    ? ''
    : `(v.producto_id IN (SELECT producto_id FROM producto_codigos WHERE codigo_barras = ? AND eliminado = 0)) DESC, `;
  if (limpio !== '') argsOrden.push(limpio);
  const orden = `${primeroCodigo}(${clave} IS NULL), ${clave}${texto ? ' COLLATE NOCASE' : ''} ${dir}, v.nombre_completo COLLATE NOCASE, p.id`;
  const desde = `FROM productos p
     JOIN productos_familia f    ON f.id = p.familia_id
     JOIN v_productos_busqueda v ON v.producto_id = p.id
     JOIN unidades_medida u      ON u.id = f.unidad_medida_id
     LEFT JOIN marcas m          ON m.id = f.marca_id
     LEFT JOIN departamentos d   ON d.id = f.departamento_id`;

  const filas = sql(
    `SELECT p.id, v.nombre_completo, v.codigo_principal, f.tipo_venta, u.clave AS unidad_clave,
            u.permite_decimales, f.controla_inventario, p.precio_costo_centavos, p.precio_venta_centavos,
            p.inventario_actual, p.inventario_minimo, v.activo
     ${desde}
     WHERE ${condiciones.join(' AND ')}
     ORDER BY ${orden}
     LIMIT ${Math.trunc(limite)}`,
  ).all(...args, ...argsOrden) as {
    id: number;
    nombre_completo: string;
    codigo_principal: string | null;
    tipo_venta: TipoVenta;
    unidad_clave: string;
    permite_decimales: number;
    controla_inventario: number;
    precio_costo_centavos: number;
    precio_venta_centavos: number;
    inventario_actual: number;
    inventario_minimo: number;
    activo: number;
  }[];

  const coinciden = sql(`SELECT COUNT(*) ${desde} WHERE ${condiciones.join(' AND ')}`)
    .pluck()
    .get(...args) as number;
  const base = condicionBusqueda('', filtros.mostrarInactivos);
  const total = sql(`SELECT COUNT(*) FROM v_productos_busqueda v WHERE ${base.where}`)
    .pluck()
    .get(...base.params) as number;

  return {
    coinciden,
    total,
    productos: filas.map((f) => ({
      id: f.id,
      nombreCompleto: f.nombre_completo,
      codigoPrincipal: f.codigo_principal,
      tipoVenta: f.tipo_venta,
      unidadClave: f.unidad_clave,
      permiteDecimales: bool(f.permite_decimales),
      controlaInventario: bool(f.controla_inventario),
      precioCostoCentavos: f.precio_costo_centavos,
      precioVentaCentavos: f.precio_venta_centavos,
      inventarioActual: f.inventario_actual,
      inventarioMinimo: f.inventario_minimo,
      activo: bool(f.activo),
    })),
  };
}

export function obtenerProducto(id: number): ProductoDetalle {
  const p = sql(
    `SELECT p.*, pr.presentacion_cantidad, pr.presentacion_unidad, v.nombre_completo, m.nombre AS marca,
            d.nombre AS departamento
     FROM v_productos p
     JOIN productos pr           ON pr.id = p.id
     JOIN v_productos_busqueda v ON v.producto_id = p.id
     LEFT JOIN marcas m          ON m.id = p.marca_id
     LEFT JOIN departamentos d   ON d.id = p.departamento_id
     WHERE p.id = ?`,
  ).get(id) as
    | {
        id: number;
        familia_id: number;
        nombre: string;
        nombre_completo: string;
        marca_id: number | null;
        marca: string | null;
        departamento_id: number | null;
        departamento: string | null;
        presentacion: string | null;
        presentacion_cantidad: number | null;
        presentacion_unidad: string | null;
        sabor: string | null;
        tipo_venta: TipoVenta;
        unidad_medida_id: number;
        precio_costo_centavos: number;
        precio_venta_centavos: number;
        precio_mayoreo_centavos: number;
        cantidad_mayoreo: number;
        inventario_actual: number;
        inventario_minimo: number;
        controla_inventario: number;
        es_acceso_rapido: number;
        variante_activa: number;
      }
    | undefined;
  if (!p) throw new ErrorNegocio('Producto no encontrado');

  const codigos = sql(
    `SELECT id, codigo_barras, descripcion_presentacion, factor_conversion, precio_venta_centavos, es_principal
     FROM producto_codigos WHERE producto_id = ? AND eliminado = 0 ORDER BY es_principal DESC, id`,
  ).all(id) as {
    id: number;
    codigo_barras: string;
    descripcion_presentacion: string | null;
    factor_conversion: number;
    precio_venta_centavos: number | null;
    es_principal: number;
  }[];

  const impuestoIds = sql('SELECT impuesto_id FROM producto_impuestos WHERE producto_id = ? ORDER BY impuesto_id')
    .pluck()
    .all(id) as number[];

  const proveedores = sql(
    `SELECT pp.proveedor_id, pr.nombre, pr.telefono, pp.es_principal, pp.ultimo_costo_centavos
     FROM producto_proveedores pp JOIN proveedores pr ON pr.id = pp.proveedor_id
     WHERE pp.producto_id = ? ORDER BY pp.es_principal DESC, pr.nombre COLLATE NOCASE`,
  ).all(id) as { proveedor_id: number; nombre: string; telefono: string | null; es_principal: number; ultimo_costo_centavos: number }[];

  return {
    id: p.id,
    familiaId: p.familia_id,
    nombre: p.nombre,
    nombreCompleto: p.nombre_completo,
    marcaId: p.marca_id,
    marca: p.marca,
    departamentoId: p.departamento_id,
    departamento: p.departamento,
    presentacion: p.presentacion,
    presentacionCantidad: p.presentacion_cantidad,
    presentacionUnidad: p.presentacion_unidad,
    sabor: p.sabor,
    tipoVenta: p.tipo_venta,
    unidadMedidaId: p.unidad_medida_id,
    precioCostoCentavos: p.precio_costo_centavos,
    precioVentaCentavos: p.precio_venta_centavos,
    precioMayoreoCentavos: p.precio_mayoreo_centavos,
    cantidadMayoreo: p.cantidad_mayoreo,
    inventarioActual: p.inventario_actual,
    inventarioMinimo: p.inventario_minimo,
    controlaInventario: bool(p.controla_inventario),
    esAccesoRapido: bool(p.es_acceso_rapido),
    activo: bool(p.variante_activa),
    impuestoIds,
    proveedores: proveedores.map((x) => ({
      proveedorId: x.proveedor_id,
      nombre: x.nombre,
      telefono: x.telefono,
      esPrincipal: bool(x.es_principal),
      ultimoCostoCentavos: x.ultimo_costo_centavos,
    })),
    codigos: codigos.map((c) => ({
      id: c.id,
      codigoBarras: c.codigo_barras,
      descripcionPresentacion: c.descripcion_presentacion,
      factorConversion: c.factor_conversion,
      precioVentaCentavos: c.precio_venta_centavos,
      esPrincipal: bool(c.es_principal),
    })),
    variantes: variantesDe([p.familia_id]).get(p.familia_id) ?? [],
  };
}

export function catalogos(): Catalogos {
  const unidades = sql('SELECT id, clave, nombre, permite_decimales FROM unidades_medida ORDER BY id').all() as {
    id: number;
    clave: string;
    nombre: string;
    permite_decimales: number;
  }[];
  const impuestos = sql('SELECT id, nombre, tasa_bp, incluido_en_precio FROM impuestos WHERE activo = 1 ORDER BY tasa_bp, id').all() as {
    id: number;
    nombre: string;
    tasa_bp: number;
    incluido_en_precio: number;
  }[];
  return {
    unidades: unidades.map((u) => ({
      id: u.id,
      clave: u.clave,
      nombre: u.nombre,
      permiteDecimales: bool(u.permite_decimales),
    })),
    impuestos: impuestos.map((i) => ({ id: i.id, nombre: i.nombre, tasaBp: i.tasa_bp, incluidoEnPrecio: bool(i.incluido_en_precio) })),
    marcas: sql('SELECT id, nombre FROM marcas WHERE activo = 1 ORDER BY nombre COLLATE NOCASE').all() as OpcionCatalogo[],
    departamentos: sql('SELECT id, nombre FROM departamentos WHERE activo = 1 ORDER BY nombre COLLATE NOCASE').all() as OpcionCatalogo[],
    proveedores: sql('SELECT id, nombre, telefono FROM proveedores WHERE activo = 1 ORDER BY nombre COLLATE NOCASE').all() as ProveedorOpcion[],
  };
}

/**
 * Alta rapida desde los buscadores de Marca / Departamento. Si ya existe un
 * registro con el mismo nombre (sin distinguir mayusculas ni acentos) se
 * devuelve ese, reactivandolo si estaba inactivo: nunca se duplica.
 */
function crearEnCatalogo(tabla: 'marcas' | 'departamentos', nombre: string): OpcionCatalogo {
  const limpio = (textoONulo(nombre) ?? '').replace(/\s+/g, ' ');
  if (limpio === '') throw new ErrorNegocio('Escribe el nombre');
  if (limpio.length > 60) throw new ErrorNegocio('El nombre es demasiado largo (maximo 60 caracteres)');
  return transaccion(() => {
    const existente = sql(`SELECT id, nombre, activo FROM ${tabla} WHERE normalizar(nombre) = normalizar(?)`).get(limpio) as
      | { id: number; nombre: string; activo: number }
      | undefined;
    if (existente) {
      if (existente.activo !== 1) sql(`UPDATE ${tabla} SET activo = 1 WHERE id = ?`).run(existente.id);
      return { id: existente.id, nombre: existente.nombre };
    }
    const id = nuevoId(tabla);
    sql(`INSERT INTO ${tabla} (id, nombre) VALUES (?, ?)`).run(id, limpio);
    return { id, nombre: limpio };
  });
}

export const crearMarca = (nombre: string): OpcionCatalogo => crearEnCatalogo('marcas', nombre);
export const crearDepartamento = (nombre: string): OpcionCatalogo => crearEnCatalogo('departamentos', nombre);

function validarCatalogoId(tabla: 'marcas' | 'departamentos', id: number | null, campo: string): void {
  if (id === null) return;
  if (sql(`SELECT 1 FROM ${tabla} WHERE id = ? AND eliminado = 0`).pluck().get(id) === undefined) throw new ErrorNegocio(`${campo} invalida`);
}

function validarEntero(n: number, campo: string): void {
  if (!Number.isSafeInteger(n) || n < 0) throw new ErrorNegocio(`${campo}: importe invalido`);
}

function validarCodigos(codigos: CodigoProducto[]): CodigoProducto[] {
  const limpios = codigos
    .map((c) => ({ ...c, codigoBarras: c.codigoBarras.trim() }))
    .filter((c) => c.codigoBarras !== '');
  const vistos = new Set<string>();
  for (const c of limpios) {
    if (vistos.has(c.codigoBarras)) throw new ErrorNegocio(`Codigo repetido: ${c.codigoBarras}`);
    vistos.add(c.codigoBarras);
    if (!(c.factorConversion > 0)) throw new ErrorNegocio(`Factor invalido en el codigo ${c.codigoBarras}`);
    if (c.precioVentaCentavos !== null) validarEntero(c.precioVentaCentavos, `Precio del codigo ${c.codigoBarras}`);
  }
  // Exactamente un principal si hay codigos
  if (limpios.length > 0) {
    const idx = limpios.findIndex((c) => c.esPrincipal);
    limpios.forEach((c, i) => (c.esPrincipal = i === (idx === -1 ? 0 : idx)));
  }
  return limpios;
}

interface PresentacionResuelta {
  cantidad: number | null;
  unidad: string | null;
  texto: string | null;
}

/**
 * Presentacion canonica de la variante. Con cantidad: "<cantidad> <unidad>" ("600 ml", "1.5 L"), siempre
 * armada aqui. Sin cantidad: descripcion libre; si esa descripcion ya es "numero + unidad" ("600ml") se
 * convierte a estructurada, asi no puede colarse un formato distinto.
 */
function resolverPresentacion(
  input: Pick<ProductoGuardarInput, 'presentacionCantidad' | 'presentacionUnidad' | 'presentacion'>,
): PresentacionResuelta {
  if (input.presentacionCantidad !== null && input.presentacionCantidad !== undefined) {
    const cantidad = redondearCantidadPresentacion(input.presentacionCantidad);
    if (cantidad === null) {
      throw new ErrorNegocio(`La cantidad de la presentacion debe ser mayor que 0 (maximo ${MAX_CANTIDAD_PRESENTACION})`);
    }
    const unidad = unidadCanonica(input.presentacionUnidad ?? '');
    if (unidad === null) throw new ErrorNegocio('Elige la unidad de la presentacion');
    return { cantidad, unidad, texto: construirPresentacion(cantidad, unidad) };
  }
  const libre = (textoONulo(input.presentacion) ?? '').replace(/\s+/g, ' ');
  if (libre === '') return { cantidad: null, unidad: null, texto: null };
  if (libre.length > 60) throw new ErrorNegocio('La presentacion es demasiado larga (maximo 60 caracteres)');
  const analizada = parsearPresentacion(libre);
  if (analizada) {
    return { cantidad: analizada.cantidad, unidad: analizada.unidad, texto: construirPresentacion(analizada.cantidad, analizada.unidad) };
  }
  return { cantidad: null, unidad: null, texto: libre };
}

/** Quien usa hoy cada codigo (sin contar a `productoId`). El articulo comun no se expone: su codigo es del sistema. */
export function duenosDeCodigos(codigos: string[], productoId?: number): DuenoCodigo[] {
  const limpios = codigos.map((c) => c.trim()).filter((c) => c !== '' && c !== CODIGO_ARTICULO_COMUN);
  if (limpios.length === 0) return [];
  const filas = sql(
    `SELECT c.codigo_barras AS codigo, v.producto_id, v.familia_id, v.nombre_completo, v.activo
     FROM producto_codigos c
     JOIN v_productos_busqueda v ON v.producto_id = c.producto_id
     WHERE c.eliminado = 0 AND c.codigo_barras IN (SELECT value FROM json_each(?)) AND c.producto_id IS NOT ?`,
  ).all(JSON.stringify(limpios), productoId ?? null) as {
    codigo: string;
    producto_id: number;
    familia_id: number;
    nombre_completo: string;
    activo: number;
  }[];
  const orden = new Map(limpios.map((c, i) => [c, i]));
  return filas
    .sort((a, b) => orden.get(a.codigo)! - orden.get(b.codigo)!)
    .map((f) => ({ codigo: f.codigo, productoId: f.producto_id, familiaId: f.familia_id, nombreCompleto: f.nombre_completo, activo: bool(f.activo) }));
}

/**
 * Retira de sus duenos (deshabilitados) los codigos que pasan a otro producto. Solo toca la fila del codigo: el dueno
 * conserva datos e historial; si pierde el principal y le quedan otros, el mas antiguo pasa a serlo.
 */
function desvincularCodigos(filas: { id: number; producto_id: number }[]): void {
  for (const f of filas) sql('UPDATE producto_codigos SET eliminado = 1, es_principal = 0 WHERE id = ?').run(f.id);
  for (const productoId of new Set(filas.map((f) => f.producto_id))) {
    if (sql('SELECT 1 FROM producto_codigos WHERE producto_id = ? AND es_principal = 1 AND eliminado = 0').pluck().get(productoId) !== undefined) continue;
    sql(
      `UPDATE producto_codigos SET es_principal = 1
       WHERE id = (SELECT id FROM producto_codigos WHERE producto_id = ? AND eliminado = 0 ORDER BY id LIMIT 1)`,
    ).run(productoId);
  }
}

/**
 * Deja la variante con exactamente estos proveedores. Un vinculo nuevo toma el costo de la ficha como ultimo costo; los
 * que siguen conservan su costo y su clave SKU. Con proveedores, exactamente uno es el principal.
 */
function guardarProveedores(productoId: number, deseados: ProveedorAsignado[], costoCentavos: number): void {
  const ids = [...new Set(deseados.map((d) => d.proveedorId))];
  if (ids.length > 30) throw new ErrorNegocio('Demasiados proveedores para un producto (maximo 30)');
  const pedido = deseados.find((d) => d.esPrincipal)?.proveedorId;
  const principal = ids.length === 0 ? null : pedido !== undefined && ids.includes(pedido) ? pedido : ids[0];
  const actuales = new Map(
    (sql('SELECT proveedor_id, es_principal FROM producto_proveedores WHERE producto_id = ?').all(productoId) as {
      proveedor_id: number;
      es_principal: number;
    }[]).map((f) => [f.proveedor_id, f.es_principal]),
  );
  for (const id of ids) {
    if (!actuales.has(id) && sql('SELECT 1 FROM proveedores WHERE id = ? AND eliminado = 0').pluck().get(id) === undefined) {
      throw new ErrorNegocio('Uno de los proveedores elegidos ya no existe');
    }
  }
  for (const [id, esPrincipal] of actuales) {
    if (!ids.includes(id)) sql('DELETE FROM producto_proveedores WHERE producto_id = ? AND proveedor_id = ?').run(productoId, id);
    else if (esPrincipal === 1 && id !== principal) {
      sql('UPDATE producto_proveedores SET es_principal = 0 WHERE producto_id = ? AND proveedor_id = ?').run(productoId, id);
    }
  }
  for (const id of ids) {
    const marca = id === principal ? 1 : 0;
    if (!actuales.has(id)) {
      sql(
        `INSERT INTO producto_proveedores (producto_id, proveedor_id, codigo_sku_proveedor, ultimo_costo_centavos, es_principal)
         VALUES (?, ?, NULL, ?, ?)`,
      ).run(productoId, id, Math.max(0, costoCentavos), marca);
    } else if (marca === 1 && actuales.get(id) !== 1) {
      sql('UPDATE producto_proveedores SET es_principal = 1 WHERE producto_id = ? AND proveedor_id = ?').run(productoId, id);
    }
  }
}

/**
 * Guarda una variante y los atributos de su producto base en una sola
 * transaccion. Los atributos de familia (nombre, marca, departamento, tipo de
 * venta, unidad, control de inventario) se aplican a TODAS sus variantes.
 */
export function guardarProducto(input: ProductoGuardarInput, usuarioId: number): ProductoDetalle {
  const nombre = input.nombre.trim().replace(/\s+/g, ' ');
  if (nombre === '') throw new ErrorNegocio('El nombre del producto es obligatorio');
  if (!['unidad', 'granel', 'paquete'].includes(input.tipoVenta)) throw new ErrorNegocio('Tipo de venta invalido');
  validarEntero(input.precioCostoCentavos, 'Precio de costo');
  validarEntero(input.precioVentaCentavos, 'Precio de venta');
  validarEntero(input.precioMayoreoCentavos, 'Precio de mayoreo');
  if (!(input.cantidadMayoreo >= 0)) throw new ErrorNegocio('Cantidad de mayoreo invalida');
  if (!(input.inventarioMinimo >= 0)) throw new ErrorNegocio('Inventario minimo invalido');
  const unidad = sql('SELECT clave, permite_decimales FROM unidades_medida WHERE id = ?').get(input.unidadMedidaId) as
    | { clave: string; permite_decimales: number }
    | undefined;
  if (!unidad) throw new ErrorNegocio('Unidad de medida invalida');
  if (input.tipoVenta === 'granel' && !unidadValidaGranel({ clave: unidad.clave, permiteDecimales: bool(unidad.permite_decimales) })) {
    throw new ErrorNegocio('Un producto a granel se vende en KG, LT o PZA');
  }
  const codigos = validarCodigos(input.codigos);
  const pres = resolverPresentacion(input);
  const presentacion = pres.texto;
  const sabor = textoONulo(input.sabor);
  // El paquete descuenta inventario de sus componentes, no de si mismo
  const controla = input.tipoVenta === 'paquete' ? 0 : input.controlaInventario ? 1 : 0;

  const id = transaccion(() => {
    validarCatalogoId('marcas', input.marcaId, 'Marca');
    validarCatalogoId('departamentos', input.departamentoId, 'Departamento');
    // Codigos de otro producto: solo se pueden tomar de uno deshabilitado y con confirmacion (`desvincularDe`)
    const liberar = new Set(input.desvincularDe ?? []);
    const porLiberar: { id: number; producto_id: number }[] = [];
    for (const c of codigos) {
      const fila = sql(
        `SELECT c.id, c.producto_id, v.nombre_completo, v.activo
         FROM producto_codigos c JOIN v_productos_busqueda v ON v.producto_id = c.producto_id
         WHERE c.codigo_barras = ? AND c.eliminado = 0`,
      ).get(c.codigoBarras) as { id: number; producto_id: number; nombre_completo: string; activo: number } | undefined;
      if (!fila || fila.producto_id === input.id) continue;
      if (c.codigoBarras === CODIGO_ARTICULO_COMUN) throw new ErrorNegocio(`El codigo ${c.codigoBarras} esta reservado por PePOS`);
      if (bool(fila.activo) || !liberar.has(fila.producto_id)) {
        throw new ErrorNegocio(`El codigo ${c.codigoBarras} ya pertenece a "${fila.nombre_completo}" (${bool(fila.activo) ? 'activo' : 'deshabilitado'})`);
      }
      porLiberar.push(fila);
    }
    // La baja va antes que el alta: el indice unico no admite dos codigos vigentes iguales ni un instante
    desvincularCodigos(porLiberar);

    // 1. Producto base: el de la variante editada, el indicado o uno nuevo
    const familia = [nombre, input.marcaId, input.departamentoId, input.tipoVenta, input.unidadMedidaId, controla];
    let familiaId: number;
    if (input.id) {
      const actual = sql('SELECT familia_id FROM productos WHERE id = ? AND eliminado = 0').pluck().get(input.id) as number | undefined;
      if (actual === undefined) throw new ErrorNegocio('Producto no encontrado');
      familiaId = actual;
    } else if (input.familiaId) {
      if (sql('SELECT 1 FROM productos_familia WHERE id = ? AND eliminado = 0').pluck().get(input.familiaId) === undefined) {
        throw new ErrorNegocio('El producto base ya no existe');
      }
      familiaId = input.familiaId;
    } else {
      familiaId = nuevoId('productos_familia');
      sql(
        `INSERT INTO productos_familia (id, nombre, marca_id, departamento_id, tipo_venta, unidad_medida_id, controla_inventario)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(familiaId, ...familia);
    }
    sql(
      `UPDATE productos_familia SET nombre = ?, marca_id = ?, departamento_id = ?, tipo_venta = ?,
         unidad_medida_id = ?, controla_inventario = ? WHERE id = ?`,
    ).run(...familia, familiaId);

    // 2. La misma presentacion + sabor no se repite dentro del producto base
    const repetida = sql(
      `SELECT id FROM productos
       WHERE familia_id = ? AND COALESCE(lower(presentacion), '') = COALESCE(lower(?), '')
         AND COALESCE(lower(sabor), '') = COALESCE(lower(?), '') AND id IS NOT ? AND eliminado = 0`,
    )
      .pluck()
      .get(familiaId, presentacion, sabor, input.id ?? null) as number | undefined;
    if (repetida !== undefined) {
      const etiqueta = [presentacion, sabor].filter(Boolean).join(' · ') || 'sin presentación ni sabor';
      throw new ErrorNegocio(`Este producto ya tiene la variante ${etiqueta}`);
    }

    // 3. Variante
    const variante = [
      pres.cantidad,
      pres.unidad,
      presentacion,
      sabor,
      input.precioCostoCentavos,
      input.precioVentaCentavos,
      input.precioMayoreoCentavos,
      input.cantidadMayoreo,
      input.inventarioMinimo,
      input.esAccesoRapido ? 1 : 0,
      input.activo ? 1 : 0,
    ];
    let productoId: number;
    if (input.id) {
      sql(
        `UPDATE productos SET presentacion_cantidad = ?, presentacion_unidad = ?, presentacion = ?, sabor = ?, precio_costo_centavos = ?, precio_venta_centavos = ?,
           precio_mayoreo_centavos = ?, cantidad_mayoreo = ?, inventario_minimo = ?, es_acceso_rapido = ?, activo = ?
         WHERE id = ?`,
      ).run(...variante, input.id);
      productoId = input.id;
    } else {
      productoId = nuevoId('productos');
      sql(
        `INSERT INTO productos (id, presentacion_cantidad, presentacion_unidad, presentacion, sabor, precio_costo_centavos,
           precio_venta_centavos, precio_mayoreo_centavos, cantidad_mayoreo, inventario_minimo, es_acceso_rapido,
           activo, familia_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(productoId, ...variante, familiaId);
    }

    // El producto base queda activo solo si le queda alguna variante activa (el check "Activo" de la ficha tambien reactiva)
    sincronizarActivoFamilia(familiaId);

    // 4. Codigos: se actualizan los existentes, se insertan nuevos y los retirados quedan como lapida (borrado logico:
    //    el historial de ventas conserva su codigo_id y el codigo puede volver a darse de alta en otro producto)
    //    Solo se escribe lo que cambio: guardar la ficha por un cambio de precio no debe marcar el producto como "ficha"
    //    en la cola de sincronizacion (los triggers ven cualquier UPDATE/DELETE de los hijos).
    interface FilaCodigoActual {
      id: number;
      codigo_barras: string;
      descripcion_presentacion: string | null;
      factor_conversion: number;
      precio_venta_centavos: number | null;
      es_principal: number;
    }
    const actuales = sql(
      `SELECT id, codigo_barras, descripcion_presentacion, factor_conversion, precio_venta_centavos, es_principal
       FROM producto_codigos WHERE producto_id = ? AND eliminado = 0`,
    ).all(productoId) as FilaCodigoActual[];
    // Cambiar el numero de un codigo es baja + alta: la fila vieja queda como lapida (el historial conserva el numero
    // que se vendio y la nube puede ver que ese codigo quedo libre antes de que otro producto lo tome)
    const vigentes = new Map(codigos.filter((c) => c.id).map((c) => [c.id as number, c.codigoBarras]));
    const porId = new Map(actuales.filter((f) => vigentes.get(f.id) === f.codigo_barras).map((f) => [f.id, f]));
    const conservados = new Set(porId.keys());
    for (const f of actuales) {
      if (!conservados.has(f.id)) sql('UPDATE producto_codigos SET eliminado = 1, es_principal = 0 WHERE id = ?').run(f.id);
    }
    // Primero se quita la marca de principal a quien la pierde (el indice unico parcial admite un solo principal)
    for (const c of codigos) {
      const f = c.id ? porId.get(c.id) : undefined;
      if (f && f.es_principal === 1 && !c.esPrincipal) sql('UPDATE producto_codigos SET es_principal = 0 WHERE id = ?').run(f.id);
    }
    for (const c of codigos) {
      const descripcion = textoONulo(c.descripcionPresentacion);
      const f = c.id ? porId.get(c.id) : undefined;
      if (f) {
        const igual =
          f.descripcion_presentacion === descripcion &&
          f.factor_conversion === c.factorConversion &&
          f.precio_venta_centavos === c.precioVentaCentavos &&
          f.es_principal === (c.esPrincipal ? 1 : 0);
        if (!igual) {
          sql(
            `UPDATE producto_codigos SET descripcion_presentacion = ?, factor_conversion = ?,
               precio_venta_centavos = ?, es_principal = ? WHERE id = ?`,
          ).run(descripcion, c.factorConversion, c.precioVentaCentavos, c.esPrincipal ? 1 : 0, f.id);
        }
      } else {
        sql(
          `INSERT INTO producto_codigos (id, codigo_barras, descripcion_presentacion, factor_conversion,
             precio_venta_centavos, es_principal, producto_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(nuevoId('producto_codigos'), c.codigoBarras, descripcion, c.factorConversion, c.precioVentaCentavos, c.esPrincipal ? 1 : 0, productoId);
      }
    }

    // 5. Impuestos de la variante (solo la diferencia)
    const impuestosActuales = new Set(sql('SELECT impuesto_id FROM producto_impuestos WHERE producto_id = ?').pluck().all(productoId) as number[]);
    const impuestosDeseados = new Set(input.impuestoIds);
    for (const impuestoId of impuestosActuales) {
      if (!impuestosDeseados.has(impuestoId)) sql('DELETE FROM producto_impuestos WHERE producto_id = ? AND impuesto_id = ?').run(productoId, impuestoId);
    }
    for (const impuestoId of impuestosDeseados) {
      if (!impuestosActuales.has(impuestoId)) sql('INSERT INTO producto_impuestos (producto_id, impuesto_id) VALUES (?, ?)').run(productoId, impuestoId);
    }

    // 6. Nuevo Sabor: mismos proveedores y ultimo costo que la variante de origen.
    //    La clave SKU del proveedor no se copia: es propia de cada variante.
    if (!input.id && input.proveedoresDe) {
      sql(
        `INSERT OR IGNORE INTO producto_proveedores (producto_id, proveedor_id, codigo_sku_proveedor, ultimo_costo_centavos, es_principal)
         SELECT ?, proveedor_id, NULL, ultimo_costo_centavos, es_principal FROM producto_proveedores WHERE producto_id = ?`,
      ).run(productoId, input.proveedoresDe);
    }

    // 7. Proveedores de la variante: solo si la ficha los manda, y solo la diferencia (cada cambio sube la ficha)
    if (input.proveedores) guardarProveedores(productoId, input.proveedores, input.precioCostoCentavos);

    if (!input.id && controla === 1 && input.inventarioInicial && input.inventarioInicial !== 0) {
      if (unidad.permite_decimales !== 1 && !esEntero(input.inventarioInicial)) {
        throw new ErrorNegocio('La existencia inicial debe ser un numero entero para esta unidad');
      }
      registrarMovimiento({
        productoId,
        usuarioId,
        tipo: 'inventario_inicial',
        cantidad: input.inventarioInicial,
        nota: 'Alta de producto',
      });
    }
    return productoId;
  });

  return obtenerProducto(id);
}

// ---------------------------------------------------------------------
// Eliminar / desactivar / reactivar
// ---------------------------------------------------------------------
interface Referencias {
  ventas: number;
  movimientos: number;
  combos: number;
}

/**
 * Historial que impide borrar variantes (ON DELETE RESTRICT): tickets donde se vendieron (tambien como
 * componente de un combo), movimientos de kardex (inmutable) y combos que las usan como componente.
 * `ids` es un arreglo JSON de ids de variante (json_each evita una sentencia por cantidad de ids).
 */
function referenciasDe(ids: number[]): Referencias {
  const json = JSON.stringify(ids);
  const ventas = sql(
    `SELECT COUNT(*) FROM (
       SELECT ticket_id FROM ticket_detalles WHERE producto_id IN (SELECT value FROM json_each(?))
       UNION
       SELECT td.ticket_id FROM ticket_detalle_componentes c JOIN ticket_detalles td ON td.id = c.ticket_detalle_id
       WHERE c.producto_id IN (SELECT value FROM json_each(?)))`,
  )
    .pluck()
    .get(json, json) as number;
  const movimientos = sql('SELECT COUNT(*) FROM historial_inventario WHERE producto_id IN (SELECT value FROM json_each(?))')
    .pluck()
    .get(json) as number;
  const combos = sql(
    `SELECT COUNT(*) FROM producto_componentes c JOIN productos p ON p.id = c.paquete_id
     WHERE c.componente_id IN (SELECT value FROM json_each(?)) AND p.eliminado = 0`,
  )
    .pluck()
    .get(json) as number;
  return { ventas, movimientos, combos };
}

/** El producto base queda activo solo si le queda alguna variante activa */
function sincronizarActivoFamilia(familiaId: number): void {
  sql(
    `UPDATE productos_familia
     SET activo = EXISTS (SELECT 1 FROM productos WHERE familia_id = ? AND activo = 1)
     WHERE id = ?`,
  ).run(familiaId, familiaId);
}

function idsVariantes(familiaId: number): number[] {
  return sql('SELECT id FROM productos WHERE familia_id = ? AND eliminado = 0').pluck().all(familiaId) as number[];
}

const SIN_ARTICULO_COMUN = 'El articulo comun no se puede eliminar';

function esArticuloComun(productoIds: number[]): boolean {
  return (
    sql(
      `SELECT 1 FROM producto_codigos WHERE codigo_barras = ? AND eliminado = 0 AND producto_id IN (SELECT value FROM json_each(?))`,
    )
      .pluck()
      .get(CODIGO_ARTICULO_COMUN, JSON.stringify(productoIds)) !== undefined
  );
}

/**
 * Borrado LOGICO de variantes (`eliminado = 1`, `activo = 0`): queda una lapida que viaja a las demas cajas, nunca un
 * DELETE (otra caja pudo vender el producto sin conexion, y su venta romperia la llave foranea). Los codigos quedan
 * como lapida (se pueden volver a dar de alta en otro producto) y se descartan sus hijos de conjunto (impuestos,
 * proveedores, promociones y componentes como paquete).
 */
function eliminarLogicoVariantes(ids: number[]): void {
  const json = JSON.stringify(ids);
  sql('UPDATE producto_codigos SET eliminado = 1, es_principal = 0 WHERE producto_id IN (SELECT value FROM json_each(?))').run(json);
  sql('DELETE FROM producto_impuestos WHERE producto_id IN (SELECT value FROM json_each(?))').run(json);
  sql('DELETE FROM producto_proveedores WHERE producto_id IN (SELECT value FROM json_each(?))').run(json);
  sql('DELETE FROM promociones_cantidad WHERE producto_id IN (SELECT value FROM json_each(?))').run(json);
  sql('DELETE FROM producto_componentes WHERE paquete_id IN (SELECT value FROM json_each(?))').run(json);
  sql('UPDATE productos SET eliminado = 1, activo = 0, es_acceso_rapido = 0 WHERE id IN (SELECT value FROM json_each(?))').run(json);
}

/** Lapida de un producto base (sin variantes vigentes). */
function eliminarLogicoFamilia(familiaId: number): void {
  sql('UPDATE productos_familia SET eliminado = 1, activo = 0 WHERE id = ?').run(familiaId);
}

/**
 * Elimina una variante. Sin historial queda como lapida (ver eliminarLogicoVariantes) y, si era la ultima de su
 * producto base, tambien el producto base. Con historial no se toca la base: avisa (`requiere_desactivar`) y solo
 * desactiva cuando se confirma (`forzarDesactivar`).
 */
export function eliminarVariante(productoId: number, forzarDesactivar = false): ResultadoEliminar {
  return transaccion(() => {
    const familiaId = sql('SELECT familia_id FROM productos WHERE id = ? AND eliminado = 0').pluck().get(productoId) as number | undefined;
    if (familiaId === undefined) throw new ErrorNegocio('El producto ya no existe');
    if (esArticuloComun([productoId])) throw new ErrorNegocio(SIN_ARTICULO_COMUN);

    const refs = referenciasDe([productoId]);
    if (refs.ventas + refs.movimientos + refs.combos === 0) {
      eliminarLogicoVariantes([productoId]);
      const quedan = idsVariantes(familiaId).length;
      if (quedan === 0) eliminarLogicoFamilia(familiaId);
      else sincronizarActivoFamilia(familiaId);
      return { resultado: 'eliminado', familiaEliminada: quedan === 0 };
    }
    if (!forzarDesactivar) return { resultado: 'requiere_desactivar', ...refs };

    sql('UPDATE productos SET activo = 0 WHERE id = ?').run(productoId);
    sincronizarActivoFamilia(familiaId);
    return { resultado: 'desactivado' };
  });
}

/** Elimina un producto base con todas sus variantes; si alguna tiene historial se ofrece desactivar toda la familia. */
export function eliminarFamilia(familiaId: number, forzarDesactivar = false): ResultadoEliminar {
  return transaccion(() => {
    if (sql('SELECT 1 FROM productos_familia WHERE id = ? AND eliminado = 0').pluck().get(familiaId) === undefined) {
      throw new ErrorNegocio('El producto ya no existe');
    }
    const variantes = idsVariantes(familiaId);
    if (esArticuloComun(variantes)) throw new ErrorNegocio(SIN_ARTICULO_COMUN);

    const refs = referenciasDe(variantes);
    if (refs.ventas + refs.movimientos + refs.combos === 0) {
      eliminarLogicoVariantes(variantes);
      eliminarLogicoFamilia(familiaId);
      return { resultado: 'eliminado', familiaEliminada: true };
    }
    if (!forzarDesactivar) return { resultado: 'requiere_desactivar', ...refs };

    sql('UPDATE productos SET activo = 0 WHERE familia_id = ? AND eliminado = 0').run(familiaId);
    sql('UPDATE productos_familia SET activo = 0 WHERE id = ?').run(familiaId);
    return { resultado: 'desactivado' };
  });
}

/** Vuelve a habilitar una variante (y su producto base) para que aparezca en caja y en el buscador. */
export function reactivarProducto(productoId: number): ProductoDetalle {
  transaccion(() => {
    const familiaId = sql('SELECT familia_id FROM productos WHERE id = ? AND eliminado = 0').pluck().get(productoId) as number | undefined;
    if (familiaId === undefined) throw new ErrorNegocio('El producto ya no existe');
    sql('UPDATE productos SET activo = 1 WHERE id = ?').run(productoId);
    sincronizarActivoFamilia(familiaId);
  });
  return obtenerProducto(productoId);
}

// ---------------------------------------------------------------------
// Convertir un producto en variante de otra familia
// ---------------------------------------------------------------------

/** Todas las familias (menos la del articulo comun) con sus variantes, para elegir destino en F3. */
export function familiasDestino(): FamiliaDestino[] {
  const familias = sql(
    `SELECT f.id, f.nombre, m.nombre AS marca, d.nombre AS departamento, f.tipo_venta, u.clave AS unidad_clave,
            u.permite_decimales, f.controla_inventario, f.activo
     FROM productos_familia f
     LEFT JOIN marcas m         ON m.id = f.marca_id
     LEFT JOIN departamentos d  ON d.id = f.departamento_id
     JOIN unidades_medida u     ON u.id = f.unidad_medida_id
     WHERE f.eliminado = 0
       AND f.id NOT IN (SELECT p.familia_id FROM productos p JOIN producto_codigos c ON c.producto_id = p.id
                        WHERE c.codigo_barras = ?)
     ORDER BY ${NOMBRE_FAMILIA} COLLATE NOCASE, f.id`,
  ).all(CODIGO_ARTICULO_COMUN) as {
    id: number;
    nombre: string;
    marca: string | null;
    departamento: string | null;
    tipo_venta: TipoVenta;
    unidad_clave: string;
    permite_decimales: number;
    controla_inventario: number;
    activo: number;
  }[];
  const variantes = sql(
    `SELECT familia_id, presentacion, sabor, activo FROM productos WHERE eliminado = 0
     ORDER BY familia_id, COALESCE(presentacion_unidad, '~'), COALESCE(presentacion_cantidad, 0),
       COALESCE(presentacion, '') COLLATE NOCASE, COALESCE(sabor, '') COLLATE NOCASE, id`,
  ).all() as { familia_id: number; presentacion: string | null; sabor: string | null; activo: number }[];
  const porFamilia = new Map<number, FamiliaDestino['variantes']>();
  for (const v of variantes) {
    const lista = porFamilia.get(v.familia_id) ?? [];
    lista.push({ presentacion: v.presentacion, sabor: v.sabor, activo: bool(v.activo) });
    porFamilia.set(v.familia_id, lista);
  }
  return familias.map((f) => ({
    familiaId: f.id,
    nombre: f.nombre,
    marca: f.marca,
    departamento: f.departamento,
    tipoVenta: f.tipo_venta,
    unidadClave: f.unidad_clave,
    permiteDecimales: bool(f.permite_decimales),
    controlaInventario: bool(f.controla_inventario),
    activo: bool(f.activo),
    variantes: porFamilia.get(f.id) ?? [],
  }));
}

/**
 * Cambia de familia una variante sin tocar su id: codigos, precios, existencia, impuestos, proveedores,
 * tickets y kardex siguen colgando del mismo producto. La familia de origen queda como lapida (`eliminado = 1`)
 * si se queda vacia: nunca un DELETE, porque otra caja puede estar editandola sin conexion (el servidor la
 * revive si alla le llega una variante). Una familia lapida no es destino valido.
 */
export function moverAFamilia(input: MoverAFamiliaInput): ResultadoMover {
  const pres = resolverPresentacion({
    presentacionCantidad: input.presentacionCantidad,
    presentacionUnidad: input.presentacionUnidad,
    presentacion: input.presentacionTextoLibre,
  });
  const sabor = textoONulo(input.sabor);
  const familiaOrigenEliminada = transaccion(() => {
    const p = sql('SELECT familia_id, inventario_actual, tipo_venta FROM v_productos WHERE id = ? AND eliminado = 0').get(input.productoId) as
      | { familia_id: number; inventario_actual: number; tipo_venta: TipoVenta }
      | undefined;
    if (!p) throw new ErrorNegocio('El producto ya no existe');
    if (esArticuloComun([input.productoId])) throw new ErrorNegocio('El articulo comun no se puede mover');
    const destino = sql(
      `SELECT f.tipo_venta, u.clave AS unidad_clave, u.permite_decimales
       FROM productos_familia f JOIN unidades_medida u ON u.id = f.unidad_medida_id WHERE f.id = ? AND f.eliminado = 0`,
    ).get(input.familiaDestinoId) as { tipo_venta: TipoVenta; unidad_clave: string; permite_decimales: number } | undefined;
    if (!destino) throw new ErrorNegocio('La familia destino ya no existe');
    if (input.familiaDestinoId === p.familia_id) throw new ErrorNegocio('El producto ya pertenece a esa familia');
    if (esArticuloComun(idsVariantes(input.familiaDestinoId))) throw new ErrorNegocio('Esa familia es de uso interno');

    const motivo = motivoIncompatible(
      { tipoVenta: p.tipo_venta, inventarioActual: p.inventario_actual },
      { tipoVenta: destino.tipo_venta, unidadClave: destino.unidad_clave, permiteDecimales: bool(destino.permite_decimales) },
    );
    if (motivo) throw new ErrorNegocio(motivo);

    const repetida = sql(
      `SELECT v.nombre_completo FROM productos p JOIN v_productos_busqueda v ON v.producto_id = p.id
       WHERE p.familia_id = ? AND p.eliminado = 0 AND COALESCE(lower(p.presentacion), '') = COALESCE(lower(?), '')
         AND COALESCE(lower(p.sabor), '') = COALESCE(lower(?), '')`,
    )
      .pluck()
      .get(input.familiaDestinoId, pres.texto, sabor) as string | undefined;
    if (repetida !== undefined) {
      throw new ErrorNegocio(`La familia destino ya tiene la variante «${repetida}». Cambia la presentación o el sabor.`);
    }

    sql(
      `UPDATE productos SET familia_id = ?, presentacion = ?, presentacion_cantidad = ?, presentacion_unidad = ?, sabor = ?
       WHERE id = ?`,
    ).run(input.familiaDestinoId, pres.texto, pres.cantidad, pres.unidad, sabor, input.productoId);

    // Activa la familia destino si la variante que llega esta activa
    sincronizarActivoFamilia(input.familiaDestinoId);
    const quedan = idsVariantes(p.familia_id).length;
    if (quedan === 0) eliminarLogicoFamilia(p.familia_id);
    else sincronizarActivoFamilia(p.familia_id);
    return quedan === 0;
  });
  return { productoId: input.productoId, producto: obtenerProducto(input.productoId), familiaOrigenEliminada };
}

/** Cambia costo y precio de venta de una variante (cambio rapido de precios en F4). */
export function cambiarPrecios(productoId: number, costoCentavos: number, ventaCentavos: number): ProductoDetalle {
  validarEntero(costoCentavos, 'Precio de costo');
  validarEntero(ventaCentavos, 'Precio de venta');
  if (ventaCentavos <= 0) throw new ErrorNegocio('El precio de venta debe ser mayor que 0');
  const cambios = sql(
    `UPDATE productos SET precio_costo_centavos = ?, precio_venta_centavos = ?
     WHERE id = ? AND id NOT IN (SELECT producto_id FROM producto_codigos WHERE codigo_barras = ?)`,
  ).run(costoCentavos, ventaCentavos, productoId, CODIGO_ARTICULO_COMUN).changes;
  if (cambios === 0) throw new ErrorNegocio('Producto no encontrado');
  return obtenerProducto(productoId);
}

/** Entrada de compra: suma existencia (kardex 'entrada_compra') y opcionalmente fija el nuevo costo. */
export function registrarEntradaCompra(
  productoId: number,
  cantidad: number,
  costoCentavos: number | null,
  nota: string,
  usuarioId: number,
): ProductoDetalle {
  if (!Number.isFinite(cantidad) || cantidad <= 0 || cantidad > 100000) throw new ErrorNegocio('Cantidad invalida');
  if (costoCentavos !== null && (!Number.isSafeInteger(costoCentavos) || costoCentavos < 0)) {
    throw new ErrorNegocio('Costo invalido');
  }
  transaccion(() => {
    const p = sql(
      `SELECT p.controla_inventario, u.permite_decimales
       FROM v_productos p JOIN unidades_medida u ON u.id = p.unidad_medida_id WHERE p.id = ?`,
    ).get(productoId) as { controla_inventario: number; permite_decimales: number } | undefined;
    if (!p) throw new ErrorNegocio('Producto no encontrado');
    if (p.controla_inventario !== 1) throw new ErrorNegocio('Este producto no controla inventario');
    if (p.permite_decimales !== 1 && !esEntero(cantidad)) {
      throw new ErrorNegocio('La cantidad debe ser un numero entero para esta unidad');
    }
    registrarMovimiento({
      productoId,
      usuarioId,
      tipo: 'entrada_compra',
      cantidad: redondear6(cantidad),
      nota: textoONulo(nota) ?? 'Entrada de compra',
    });
    if (costoCentavos !== null) {
      sql('UPDATE productos SET precio_costo_centavos = ? WHERE id = ?').run(costoCentavos, productoId);
    }
  });
  return obtenerProducto(productoId);
}

/** Ajuste manual: registra en kardex la diferencia contra la existencia actual. */
export function ajustarInventario(
  productoId: number,
  nuevaExistencia: number,
  nota: string,
  usuarioId: number,
): ProductoDetalle {
  if (!Number.isFinite(nuevaExistencia)) throw new ErrorNegocio('Existencia invalida');
  transaccion(() => {
    const p = sql(
      `SELECT p.inventario_actual, p.controla_inventario, u.permite_decimales
       FROM v_productos p JOIN unidades_medida u ON u.id = p.unidad_medida_id WHERE p.id = ?`,
    ).get(productoId) as { inventario_actual: number; controla_inventario: number; permite_decimales: number } | undefined;
    if (!p) throw new ErrorNegocio('Producto no encontrado');
    if (p.controla_inventario !== 1) throw new ErrorNegocio('Este producto no controla inventario');
    if (p.permite_decimales !== 1 && !esEntero(nuevaExistencia)) {
      throw new ErrorNegocio('La existencia debe ser un numero entero para esta unidad');
    }
    const diferencia = redondear6(nuevaExistencia - p.inventario_actual);
    if (diferencia === 0) return;
    registrarMovimiento({
      productoId,
      usuarioId,
      tipo: 'ajuste_manual',
      cantidad: diferencia,
      nota: textoONulo(nota) ?? 'Ajuste manual',
      conteo: redondear6(nuevaExistencia),
    });
  });
  return obtenerProducto(productoId);
}
