import { CANAL } from '../../canales';
import { entero, enteroONulo, manejar, numero, objeto, texto } from './registro';
import { eliminarPromocion, guardarPromocion, listarPromociones, productoParaPromocion } from '../../db/repositories/promociones';
import { requierePermiso } from '../session';

export function registrarPromociones(): void {
  manejar(CANAL.promocionListar, () => {
    requierePermiso('productos.ver');
    return listarPromociones();
  });

  manejar(CANAL.promocionProducto, (productoId: unknown) => {
    requierePermiso('productos.ver');
    return productoParaPromocion(entero(productoId, 'Producto'));
  });

  manejar(CANAL.promocionGuardar, (input: unknown) => {
    requierePermiso('productos.editar');
    const o = objeto<Record<string, unknown>>(input, 'Promocion');
    return guardarPromocion({
      id: enteroONulo(o.id ?? null, 'Id') ?? undefined,
      nombre: texto(o.nombre, 'Nombre', 200),
      productoId: entero(o.productoId, 'Producto'),
      desde: numero(o.desde, 'Desde'),
      hasta: o.hasta === null || o.hasta === undefined ? null : numero(o.hasta, 'Hasta'),
      precioCentavos: entero(o.precioCentavos, 'Precio'),
    });
  });

  manejar(CANAL.promocionEliminar, (id: unknown) => {
    requierePermiso('productos.editar');
    eliminarPromocion(entero(id, 'Id'));
  });
}
