// Catalogo de proveedores y pagos hechos desde caja (movimientos_caja.tipo = 'pago_proveedor').
import { sql, transaccion } from '../connection';
import { nuevoId } from '../identidad';
import { ErrorNegocio, textoONulo } from './comun';
import { fechaFiltro } from './turnos';
import type {
  FiltroPagosProveedor,
  ListadoPagosProveedor,
  OpcionCatalogo,
  PagoProveedor,
  Proveedor,
  ProveedorInput,
} from '../../../src/types/pos';

const LIMITE_PAGOS = 1000;

interface FilaProveedor {
  id: number;
  nombre: string;
  telefono: string | null;
  direccion: string | null;
  activo: number;
  total_pagado_centavos: number;
  numero_pagos: number;
}

const SELECT_PROVEEDOR = `
  SELECT p.id, p.nombre, p.telefono, p.direccion, p.activo,
         COALESCE(SUM(m.monto_centavos), 0) AS total_pagado_centavos, COUNT(m.id) AS numero_pagos
  FROM proveedores p
  LEFT JOIN movimientos_caja m ON m.proveedor_id = p.id AND m.tipo = 'pago_proveedor'`;

function aProveedor(f: FilaProveedor): Proveedor {
  return {
    id: f.id,
    nombre: f.nombre,
    telefono: f.telefono,
    direccion: f.direccion,
    activo: f.activo === 1,
    totalPagadoCentavos: f.total_pagado_centavos,
    numeroPagos: f.numero_pagos,
  };
}

export function opcionesProveedores(): OpcionCatalogo[] {
  return sql('SELECT id, nombre FROM proveedores WHERE activo = 1 AND eliminado = 0 ORDER BY nombre COLLATE NOCASE').all() as OpcionCatalogo[];
}

export function listarProveedores(): Proveedor[] {
  const filas = sql(`${SELECT_PROVEEDOR} WHERE p.eliminado = 0 GROUP BY p.id ORDER BY p.activo DESC, p.nombre COLLATE NOCASE`).all() as FilaProveedor[];
  return filas.map(aProveedor);
}

function obtenerProveedor(id: number): Proveedor {
  const f = sql(`${SELECT_PROVEEDOR} WHERE p.id = ? AND p.eliminado = 0 GROUP BY p.id`).get(id) as FilaProveedor | undefined;
  if (!f) throw new ErrorNegocio('Proveedor no encontrado');
  return aProveedor(f);
}

function nombreValido(nombre: string): string {
  const limpio = (textoONulo(nombre) ?? '').replace(/\s+/g, ' ');
  if (limpio === '') throw new ErrorNegocio('Escribe el nombre del proveedor');
  if (limpio.length > 60) throw new ErrorNegocio('El nombre es demasiado largo (maximo 60 caracteres)');
  return limpio;
}

/**
 * Alta rapida desde el buscador modal. Si ya existe un proveedor con el mismo nombre (sin distinguir
 * mayusculas ni acentos) se devuelve ese, reactivandolo si estaba inactivo: nunca se duplica.
 */
export function crearProveedorRapido(nombre: string): OpcionCatalogo {
  const limpio = nombreValido(nombre);
  return transaccion(() => {
    const existente = sql('SELECT id, nombre, activo FROM proveedores WHERE normalizar(nombre) = normalizar(?)').get(limpio) as
      | { id: number; nombre: string; activo: number }
      | undefined;
    if (existente) {
      if (existente.activo !== 1) sql('UPDATE proveedores SET activo = 1 WHERE id = ?').run(existente.id);
      return { id: existente.id, nombre: existente.nombre };
    }
    const id = nuevoId('proveedores');
    sql('INSERT INTO proveedores (id, nombre) VALUES (?, ?)').run(id, limpio);
    return { id, nombre: limpio };
  });
}

export function guardarProveedor(input: ProveedorInput): Proveedor {
  const nombre = nombreValido(input.nombre);
  const telefono = textoONulo(input.telefono);
  const direccion = textoONulo(input.direccion);
  if (telefono && telefono.length > 30) throw new ErrorNegocio('El telefono es demasiado largo');
  if (direccion && direccion.length > 200) throw new ErrorNegocio('La direccion es demasiado larga');
  const activo = input.activo ? 1 : 0;
  return transaccion(() => {
    const repetido = sql('SELECT id FROM proveedores WHERE normalizar(nombre) = normalizar(?) AND id <> ?')
      .pluck()
      .get(nombre, input.id ?? 0);
    if (repetido !== undefined) throw new ErrorNegocio('Ya existe un proveedor con ese nombre');
    if (input.id === undefined) {
      const id = nuevoId('proveedores');
      sql('INSERT INTO proveedores (id, nombre, telefono, direccion, activo) VALUES (?, ?, ?, ?, ?)').run(id, nombre, telefono, direccion, activo);
      return obtenerProveedor(id);
    }
    const r = sql('UPDATE proveedores SET nombre = ?, telefono = ?, direccion = ?, activo = ? WHERE id = ?').run(
      nombre,
      telefono,
      direccion,
      activo,
      input.id,
    );
    if (r.changes === 0) throw new ErrorNegocio('Proveedor no encontrado');
    return obtenerProveedor(input.id);
  });
}

/** Pagos a proveedores por proveedor y rango de fechas del pago (inclusivo), del mas reciente al mas antiguo. */
export function listarPagosProveedor(filtro: FiltroPagosProveedor): ListadoPagosProveedor {
  const desde = fechaFiltro(filtro.desde, 'Desde');
  const hasta = fechaFiltro(filtro.hasta, 'Hasta');
  const condiciones = ["m.tipo = 'pago_proveedor'"];
  const args: (string | number)[] = [];
  if (filtro.proveedorId !== null) {
    condiciones.push('m.proveedor_id = ?');
    args.push(filtro.proveedorId);
  }
  if (desde) {
    condiciones.push('date(m.creado_en) >= ?');
    args.push(desde);
  }
  if (hasta) {
    condiciones.push('date(m.creado_en) <= ?');
    args.push(hasta);
  }
  const donde = condiciones.join(' AND ');

  const filas = sql(
    `SELECT m.id, m.creado_en, m.turno_id, m.proveedor_id, p.nombre AS proveedor_nombre,
            m.concepto, u.nombre_completo AS usuario_nombre, m.monto_centavos
     FROM movimientos_caja m
     LEFT JOIN proveedores p ON p.id = m.proveedor_id
     JOIN usuarios u ON u.id = m.usuario_id
     WHERE ${donde} ORDER BY m.creado_en DESC, m.id DESC LIMIT ${LIMITE_PAGOS}`,
  ).all(...args) as {
    id: number;
    creado_en: string;
    turno_id: number;
    proveedor_id: number | null;
    proveedor_nombre: string | null;
    concepto: string;
    usuario_nombre: string;
    monto_centavos: number;
  }[];
  const total = sql(`SELECT COALESCE(SUM(m.monto_centavos), 0) AS total, COUNT(*) AS n FROM movimientos_caja m WHERE ${donde}`).get(
    ...args,
  ) as { total: number; n: number };

  const pagos: PagoProveedor[] = filas.map((f) => ({
    id: f.id,
    creadoEn: f.creado_en,
    turnoId: f.turno_id,
    proveedorId: f.proveedor_id,
    proveedorNombre: f.proveedor_nombre,
    concepto: f.concepto,
    usuarioNombre: f.usuario_nombre,
    montoCentavos: f.monto_centavos,
  }));
  return { filas: pagos, totalCentavos: total.total, numeroPagos: total.n };
}
