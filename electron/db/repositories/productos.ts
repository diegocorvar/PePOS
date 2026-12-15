// =====================================================================
// Productos: busqueda en caja, catalogo, alta/edicion y ajustes de inventario.
// =====================================================================
import { sql, transaccion, normalizarTexto } from '../connection';
import { CODIGO_ARTICULO_COMUN, ErrorNegocio, bool, esEntero, redondear6, textoONulo } from './comun';
import { registrarMovimiento } from './inventario';
import type {
  Catalogos,
  CodigoProducto,
  ProductoBusqueda,
  ProductoDetalle,
  ProductoGuardarInput,
  ProductoListado,
  TipoVenta,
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
  JOIN productos p        ON p.id = v.producto_id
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

/** Buscador F2: coincidencia exacta de codigo primero, luego por palabras en marca+descripcion+presentacion. */
export function buscarProductos(texto: string, limite = 60): ProductoBusqueda[] {
  const limpio = texto.trim();
  if (limpio === '') return [];

  const resultado: ProductoBusqueda[] = [];
  const porCodigo = sql(
    `${SELECT_BUSQUEDA} WHERE v.activo = 1 AND v.producto_id IN
       (SELECT producto_id FROM producto_codigos WHERE codigo_barras = ?)`,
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

export function productosAccesoRapido(): ProductoBusqueda[] {
  const filas = sql(
    `${SELECT_BUSQUEDA} WHERE v.activo = 1 AND v.es_acceso_rapido = 1
     ORDER BY v.nombre_completo COLLATE NOCASE LIMIT 40`,
  ).all() as FilaBusqueda[];
  return filas.map(aBusqueda);
}

// ---------------------------------------------------------------------
// Catalogo
// ---------------------------------------------------------------------
export function listarProductos(texto: string, limite = 300): ProductoListado[] {
  const limpio = texto.trim();
  const pats = patrones(limpio);
  // El producto interno "Articulo comun" nunca aparece en el catalogo
  const where: string[] = ['v.producto_id NOT IN (SELECT producto_id FROM producto_codigos WHERE codigo_barras = ?)'];
  const params: unknown[] = [CODIGO_ARTICULO_COMUN];
  if (pats.length > 0) {
    where.push(
      `(${condicionPalabras('v.nombre_completo', pats.length)}
        OR v.producto_id IN (SELECT producto_id FROM producto_codigos WHERE codigo_barras = ?))`,
    );
    params.push(...pats, limpio);
  }
  const filas = sql(
    `SELECT v.producto_id, v.nombre_completo, v.codigo_principal, v.tipo_venta, u.clave AS unidad_clave,
            v.precio_venta_centavos, p.inventario_actual, p.inventario_minimo, p.activo
     FROM v_productos_busqueda v
     JOIN productos p       ON p.id = v.producto_id
     JOIN unidades_medida u ON u.id = p.unidad_medida_id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY v.nombre_completo COLLATE NOCASE
     LIMIT ${Math.trunc(limite)}`,
  ).all(...params) as {
    producto_id: number;
    nombre_completo: string;
    codigo_principal: string | null;
    tipo_venta: TipoVenta;
    unidad_clave: string;
    precio_venta_centavos: number;
    inventario_actual: number;
    inventario_minimo: number;
    activo: number;
  }[];
  return filas.map((f) => ({
    id: f.producto_id,
    nombreCompleto: f.nombre_completo,
    codigoPrincipal: f.codigo_principal,
    tipoVenta: f.tipo_venta,
    unidadClave: f.unidad_clave,
    precioVentaCentavos: f.precio_venta_centavos,
    inventarioActual: f.inventario_actual,
    inventarioMinimo: f.inventario_minimo,
    activo: bool(f.activo),
  }));
}

export function obtenerProducto(id: number): ProductoDetalle {
  const p = sql(
    `SELECT p.*, m.nombre AS marca, d.nombre AS departamento
     FROM productos p
     LEFT JOIN marcas m        ON m.id = p.marca_id
     LEFT JOIN departamentos d ON d.id = p.departamento_id
     WHERE p.id = ?`,
  ).get(id) as
    | {
        id: number;
        descripcion: string;
        marca: string | null;
        departamento: string | null;
        presentacion: string | null;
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
        activo: number;
      }
    | undefined;
  if (!p) throw new ErrorNegocio('Producto no encontrado');

  const codigos = sql(
    `SELECT id, codigo_barras, descripcion_presentacion, factor_conversion, precio_venta_centavos, es_principal
     FROM producto_codigos WHERE producto_id = ? ORDER BY es_principal DESC, id`,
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

  return {
    id: p.id,
    descripcion: p.descripcion,
    marca: p.marca,
    departamento: p.departamento,
    presentacion: p.presentacion,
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
    activo: bool(p.activo),
    impuestoIds,
    codigos: codigos.map((c) => ({
      id: c.id,
      codigoBarras: c.codigo_barras,
      descripcionPresentacion: c.descripcion_presentacion,
      factorConversion: c.factor_conversion,
      precioVentaCentavos: c.precio_venta_centavos,
      esPrincipal: bool(c.es_principal),
    })),
  };
}

export function catalogos(): Catalogos {
  const unidades = sql('SELECT id, clave, nombre, permite_decimales FROM unidades_medida ORDER BY id').all() as {
    id: number;
    clave: string;
    nombre: string;
    permite_decimales: number;
  }[];
  const impuestos = sql('SELECT id, nombre, tasa_bp FROM impuestos WHERE activo = 1 ORDER BY tasa_bp, id').all() as {
    id: number;
    nombre: string;
    tasa_bp: number;
  }[];
  return {
    unidades: unidades.map((u) => ({
      id: u.id,
      clave: u.clave,
      nombre: u.nombre,
      permiteDecimales: bool(u.permite_decimales),
    })),
    impuestos: impuestos.map((i) => ({ id: i.id, nombre: i.nombre, tasaBp: i.tasa_bp })),
    marcas: sql('SELECT nombre FROM marcas WHERE activo = 1 ORDER BY nombre COLLATE NOCASE').pluck().all() as string[],
    departamentos: sql('SELECT nombre FROM departamentos WHERE activo = 1 ORDER BY nombre COLLATE NOCASE')
      .pluck()
      .all() as string[],
  };
}

/** Busca por nombre (sin distinguir mayusculas) o crea la fila del catalogo. */
function idCatalogo(tabla: 'marcas' | 'departamentos', nombre: string | null): number | null {
  const limpio = textoONulo(nombre);
  if (!limpio) return null;
  const existente = sql(`SELECT id FROM ${tabla} WHERE nombre = ? COLLATE NOCASE`).pluck().get(limpio) as
    | number
    | undefined;
  if (existente !== undefined) return existente;
  return Number(sql(`INSERT INTO ${tabla} (nombre) VALUES (?)`).run(limpio).lastInsertRowid);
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

export function guardarProducto(input: ProductoGuardarInput, usuarioId: number): ProductoDetalle {
  const descripcion = input.descripcion.trim();
  if (descripcion === '') throw new ErrorNegocio('La descripcion es obligatoria');
  if (!['unidad', 'granel', 'paquete'].includes(input.tipoVenta)) throw new ErrorNegocio('Tipo de venta invalido');
  validarEntero(input.precioCostoCentavos, 'Precio de costo');
  validarEntero(input.precioVentaCentavos, 'Precio de venta');
  validarEntero(input.precioMayoreoCentavos, 'Precio de mayoreo');
  if (!(input.cantidadMayoreo >= 0)) throw new ErrorNegocio('Cantidad de mayoreo invalida');
  if (!(input.inventarioMinimo >= 0)) throw new ErrorNegocio('Inventario minimo invalido');
  const unidad = sql('SELECT permite_decimales FROM unidades_medida WHERE id = ?').get(input.unidadMedidaId) as
    | { permite_decimales: number }
    | undefined;
  if (!unidad) throw new ErrorNegocio('Unidad de medida invalida');
  if (input.tipoVenta === 'granel' && unidad.permite_decimales !== 1) {
    throw new ErrorNegocio('Un producto a granel requiere una unidad con decimales (KG o LT)');
  }
  const codigos = validarCodigos(input.codigos);
  // El paquete descuenta inventario de sus componentes, no de si mismo
  const controla = input.tipoVenta === 'paquete' ? 0 : input.controlaInventario ? 1 : 0;

  const id = transaccion(() => {
    for (const c of codigos) {
      const dueno = sql('SELECT producto_id FROM producto_codigos WHERE codigo_barras = ?').pluck().get(c.codigoBarras) as
        | number
        | undefined;
      if (dueno !== undefined && dueno !== input.id) {
        throw new ErrorNegocio(`El codigo ${c.codigoBarras} ya pertenece a otro producto`);
      }
    }

    const valores = [
      descripcion,
      input.tipoVenta,
      input.unidadMedidaId,
      input.precioCostoCentavos,
      input.precioVentaCentavos,
      input.precioMayoreoCentavos,
      input.cantidadMayoreo,
      idCatalogo('departamentos', input.departamento),
      idCatalogo('marcas', input.marca),
      textoONulo(input.presentacion),
      input.inventarioMinimo,
      controla,
      input.esAccesoRapido ? 1 : 0,
      input.activo ? 1 : 0,
    ];

    let productoId: number;
    if (input.id) {
      const r = sql(
        `UPDATE productos SET descripcion = ?, tipo_venta = ?, unidad_medida_id = ?, precio_costo_centavos = ?,
           precio_venta_centavos = ?, precio_mayoreo_centavos = ?, cantidad_mayoreo = ?, departamento_id = ?,
           marca_id = ?, presentacion = ?, inventario_minimo = ?, controla_inventario = ?, es_acceso_rapido = ?,
           activo = ?
         WHERE id = ?`,
      ).run(...valores, input.id);
      if (r.changes === 0) throw new ErrorNegocio('Producto no encontrado');
      productoId = input.id;
    } else {
      productoId = Number(
        sql(
          `INSERT INTO productos (descripcion, tipo_venta, unidad_medida_id, precio_costo_centavos,
             precio_venta_centavos, precio_mayoreo_centavos, cantidad_mayoreo, departamento_id, marca_id,
             presentacion, inventario_minimo, controla_inventario, es_acceso_rapido, activo)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(...valores).lastInsertRowid,
      );
    }

    // Codigos: se actualizan los existentes, se insertan nuevos y se borran los retirados
    const actuales = sql('SELECT id FROM producto_codigos WHERE producto_id = ?').pluck().all(productoId) as number[];
    const conservados = new Set(codigos.filter((c) => c.id).map((c) => c.id as number));
    for (const idCodigo of actuales) {
      if (!conservados.has(idCodigo)) sql('DELETE FROM producto_codigos WHERE id = ?').run(idCodigo);
    }
    sql('UPDATE producto_codigos SET es_principal = 0 WHERE producto_id = ?').run(productoId);
    for (const c of codigos) {
      const params = [c.codigoBarras, textoONulo(c.descripcionPresentacion), c.factorConversion, c.precioVentaCentavos];
      if (c.id && actuales.includes(c.id)) {
        sql(
          `UPDATE producto_codigos SET codigo_barras = ?, descripcion_presentacion = ?, factor_conversion = ?,
             precio_venta_centavos = ?, es_principal = ? WHERE id = ?`,
        ).run(...params, c.esPrincipal ? 1 : 0, c.id);
      } else {
        sql(
          `INSERT INTO producto_codigos (codigo_barras, descripcion_presentacion, factor_conversion,
             precio_venta_centavos, es_principal, producto_id) VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(...params, c.esPrincipal ? 1 : 0, productoId);
      }
    }

    sql('DELETE FROM producto_impuestos WHERE producto_id = ?').run(productoId);
    for (const impuestoId of new Set(input.impuestoIds)) {
      sql('INSERT INTO producto_impuestos (producto_id, impuesto_id) VALUES (?, ?)').run(productoId, impuestoId);
    }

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

/** Ajuste manual: registra en kardex la diferencia contra la existencia actual. */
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
       FROM productos p JOIN unidades_medida u ON u.id = p.unidad_medida_id WHERE p.id = ?`,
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
       FROM productos p JOIN unidades_medida u ON u.id = p.unidad_medida_id WHERE p.id = ?`,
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
    });
  });
  return obtenerProducto(productoId);
}
