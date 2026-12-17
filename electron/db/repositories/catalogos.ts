// Administracion unificada de marcas, departamentos y proveedores (F3 > "Marcas, Deptos. y Proveedores").
// Los proveedores son la misma tabla que usa Corte; aqui se agregan los conteos de productos vinculados.
import { sql, transaccion } from '../connection';
import { nuevoId } from '../identidad';
import { ErrorNegocio, textoONulo } from './comun';
import { guardarProveedor } from './proveedores';
import type { EntradaCatalogo, EntradaCatalogoInput, TipoCatalogo } from '../../../src/types/pos';

interface FilaCatalogo {
  id: number;
  nombre: string;
  activo: number;
  productos_activos: number;
  productos_vinculados: number;
  pagos: number;
  telefono: string | null;
  direccion: string | null;
}

const ETIQUETA: Record<TipoCatalogo, { articulo: string; nombre: string }> = {
  marca: { articulo: 'una', nombre: 'marca' },
  departamento: { articulo: 'un', nombre: 'departamento' },
  proveedor: { articulo: 'un', nombre: 'proveedor' },
};

/** Variantes vinculadas a cada registro (activas / todas); los pagos solo existen en proveedores. */
function consulta(tipo: TipoCatalogo): string {
  if (tipo === 'proveedor') {
    return `SELECT x.id, x.nombre, x.activo, x.telefono, x.direccion,
      (SELECT COUNT(*) FROM producto_proveedores pp JOIN productos p ON p.id = pp.producto_id
         JOIN productos_familia f ON f.id = p.familia_id
         WHERE pp.proveedor_id = x.id AND p.activo = 1 AND f.activo = 1) AS productos_activos,
      (SELECT COUNT(*) FROM producto_proveedores pp WHERE pp.proveedor_id = x.id) AS productos_vinculados,
      (SELECT COUNT(*) FROM movimientos_caja m WHERE m.proveedor_id = x.id) AS pagos
      FROM proveedores x`;
  }
  const tabla = tipo === 'marca' ? 'marcas' : 'departamentos';
  const columna = tipo === 'marca' ? 'marca_id' : 'departamento_id';
  return `SELECT x.id, x.nombre, x.activo, NULL AS telefono, NULL AS direccion,
    (SELECT COUNT(*) FROM productos p JOIN productos_familia f ON f.id = p.familia_id
       WHERE f.${columna} = x.id AND p.activo = 1 AND f.activo = 1) AS productos_activos,
    (SELECT COUNT(*) FROM productos_familia f WHERE f.${columna} = x.id AND f.eliminado = 0) AS productos_vinculados,
    0 AS pagos
    FROM ${tabla} x`;
}

function aEntrada(f: FilaCatalogo): EntradaCatalogo {
  return {
    id: f.id,
    nombre: f.nombre,
    activo: f.activo === 1,
    productosActivos: f.productos_activos,
    productosVinculados: f.productos_vinculados,
    pagos: f.pagos,
    telefono: f.telefono,
    direccion: f.direccion,
  };
}

function tabla(tipo: TipoCatalogo): 'marcas' | 'departamentos' | 'proveedores' {
  if (tipo === 'marca') return 'marcas';
  if (tipo === 'departamento') return 'departamentos';
  if (tipo === 'proveedor') return 'proveedores';
  throw new ErrorNegocio('Catalogo invalido');
}

export function listarCatalogo(tipo: TipoCatalogo): EntradaCatalogo[] {
  tabla(tipo);
  const filas = sql(`${consulta(tipo)} WHERE x.eliminado = 0 ORDER BY x.activo DESC, x.nombre COLLATE NOCASE`).all() as FilaCatalogo[];
  return filas.map(aEntrada);
}

function obtener(tipo: TipoCatalogo, id: number): EntradaCatalogo {
  const f = sql(`${consulta(tipo)} WHERE x.id = ? AND x.eliminado = 0`).get(id) as FilaCatalogo | undefined;
  if (!f) throw new ErrorNegocio(`${ETIQUETA[tipo].nombre[0].toUpperCase()}${ETIQUETA[tipo].nombre.slice(1)} no encontrado`);
  return aEntrada(f);
}

function nombreValido(tipo: TipoCatalogo, nombre: string): string {
  const limpio = (textoONulo(nombre) ?? '').replace(/\s+/g, ' ');
  if (limpio === '') throw new ErrorNegocio(`Escribe el nombre d${tipo === 'marca' ? 'e la' : 'el'} ${ETIQUETA[tipo].nombre}`);
  if (limpio.length > 60) throw new ErrorNegocio('El nombre es demasiado largo (maximo 60 caracteres)');
  return limpio;
}

/** Nombre repetido sin distinguir mayusculas ni acentos ("Lacteos" = "lácteos"). */
function validarDuplicado(tipo: TipoCatalogo, nombre: string, idActual: number): void {
  const t = tabla(tipo);
  const otro = sql(`SELECT id, nombre, activo FROM ${t} WHERE normalizar(nombre) = normalizar(?) AND id <> ?`).get(nombre, idActual) as
    | { id: number; nombre: string; activo: number }
    | undefined;
  if (!otro) return;
  const e = ETIQUETA[tipo];
  throw new ErrorNegocio(
    `Ya existe ${e.articulo} ${e.nombre} llamad${tipo === 'marca' ? 'a' : 'o'} «${otro.nombre}»` +
      (otro.activo === 1 ? '' : ` (esta inactiv${tipo === 'marca' ? 'a' : 'o'}: reactivala en lugar de crearla de nuevo)`),
  );
}

export function guardarCatalogo(tipo: TipoCatalogo, input: EntradaCatalogoInput): EntradaCatalogo {
  const nombre = nombreValido(tipo, input.nombre);
  return transaccion(() => {
    validarDuplicado(tipo, nombre, input.id ?? 0);
    if (tipo === 'proveedor') {
      // Misma tabla y mismas reglas que Corte; al editar se conserva el estado activo
      const activo = input.id === undefined ? true : obtener(tipo, input.id).activo;
      const p = guardarProveedor({ id: input.id, nombre, telefono: input.telefono ?? '', direccion: input.direccion ?? '', activo });
      return obtener(tipo, p.id);
    }
    const t = tabla(tipo);
    if (input.id === undefined) {
      const nuevo = nuevoId(t);
      sql(`INSERT INTO ${t} (id, nombre) VALUES (?, ?)`).run(nuevo, nombre);
      return obtener(tipo, nuevo);
    }
    if (sql(`UPDATE ${t} SET nombre = ? WHERE id = ?`).run(nombre, input.id).changes === 0) obtener(tipo, input.id);
    return obtener(tipo, input.id);
  });
}

export function activarCatalogo(tipo: TipoCatalogo, id: number, activo: boolean): EntradaCatalogo {
  obtener(tipo, id);
  sql(`UPDATE ${tabla(tipo)} SET activo = ? WHERE id = ?`).run(activo ? 1 : 0, id);
  return obtener(tipo, id);
}

/**
 * Borrado LOGICO solo de registros sin productos ni pagos vinculados; si no, hay que desactivarlos. Queda una lapida
 * (`eliminado = 1`, `activo = 0`) que viaja a las demas cajas, y su nombre se libera (`nombre [eliminado #id]`)
 * para que otro registro pueda llamarse igual sin chocar con el UNIQUE.
 */
export function eliminarCatalogo(tipo: TipoCatalogo, id: number): void {
  transaccion(() => {
    const e = obtener(tipo, id);
    const motivos: string[] = [];
    if (e.productosVinculados > 0) motivos.push(`${e.productosVinculados} producto(s) vinculado(s)`);
    if (e.pagos > 0) motivos.push(`${e.pagos} pago(s) registrado(s)`);
    if (motivos.length > 0) throw new ErrorNegocio(`No se puede eliminar «${e.nombre}»: tiene ${motivos.join(' y ')}. Desactivalo en su lugar.`);
    sql(`UPDATE ${tabla(tipo)} SET eliminado = 1, activo = 0, nombre = nombre || ' [eliminado #' || id || ']' WHERE id = ?`).run(id);
  });
}
