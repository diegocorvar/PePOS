import { CANAL } from '../../canales';
import { entero, manejar, numero, objeto, texto } from './registro';
import {
  ajustarInventario,
  buscarProductos,
  catalogos,
  guardarProducto,
  listarProductos,
  obtenerProducto,
  productosAccesoRapido,
  registrarEntradaCompra,
} from '../../db/repositories/productos';
import { kardexProducto } from '../../db/repositories/inventario';
import { requierePermiso, requiereUsuario } from '../session';
import type { CodigoProducto, ProductoGuardarInput, TipoVenta } from '../../../src/types/pos';

function validarProducto(v: unknown): ProductoGuardarInput {
  const p = objeto<Record<string, unknown>>(v, 'Producto');
  const opcional = (x: unknown, campo: string): string | null => (x === null || x === undefined ? null : texto(x, campo, 120));
  const codigos = Array.isArray(p.codigos) ? p.codigos : [];
  if (codigos.length > 20) throw new Error('Demasiados codigos');
  return {
    id: p.id === undefined || p.id === null ? undefined : entero(p.id, 'id'),
    descripcion: texto(p.descripcion, 'Descripcion', 160),
    marca: opcional(p.marca, 'Marca'),
    departamento: opcional(p.departamento, 'Departamento'),
    presentacion: opcional(p.presentacion, 'Presentacion'),
    tipoVenta: texto(p.tipoVenta, 'Tipo de venta', 10) as TipoVenta,
    unidadMedidaId: entero(p.unidadMedidaId, 'Unidad'),
    precioCostoCentavos: entero(p.precioCostoCentavos, 'Precio costo'),
    precioVentaCentavos: entero(p.precioVentaCentavos, 'Precio venta'),
    precioMayoreoCentavos: entero(p.precioMayoreoCentavos, 'Precio mayoreo'),
    cantidadMayoreo: numero(p.cantidadMayoreo, 'Cantidad mayoreo'),
    inventarioMinimo: numero(p.inventarioMinimo, 'Inventario minimo'),
    controlaInventario: p.controlaInventario === true,
    esAccesoRapido: p.esAccesoRapido === true,
    activo: p.activo !== false,
    impuestoIds: (Array.isArray(p.impuestoIds) ? p.impuestoIds : []).map((i) => entero(i, 'Impuesto')),
    codigos: codigos.map((c): CodigoProducto => {
      const o = objeto<Record<string, unknown>>(c, 'Codigo');
      return {
        id: o.id === undefined || o.id === null ? undefined : entero(o.id, 'id codigo'),
        codigoBarras: texto(o.codigoBarras, 'Codigo de barras', 40),
        descripcionPresentacion: opcional(o.descripcionPresentacion, 'Presentacion del codigo'),
        factorConversion: numero(o.factorConversion, 'Factor'),
        precioVentaCentavos: o.precioVentaCentavos === null || o.precioVentaCentavos === undefined
          ? null
          : entero(o.precioVentaCentavos, 'Precio del codigo'),
        esPrincipal: o.esPrincipal === true,
      };
    }),
    inventarioInicial: p.inventarioInicial === undefined ? undefined : numero(p.inventarioInicial, 'Inventario inicial'),
  };
}

export function registrarProductos(): void {
  manejar(CANAL.productoBuscar, (q: unknown) => {
    requiereUsuario();
    return buscarProductos(texto(q, 'Busqueda', 100));
  });

  manejar(CANAL.productoAccesoRapido, () => {
    requiereUsuario();
    return productosAccesoRapido();
  });

  manejar(CANAL.productoListar, (q: unknown) => {
    requierePermiso('productos.ver');
    return listarProductos(texto(q, 'Busqueda', 100));
  });

  manejar(CANAL.productoObtener, (id: unknown) => {
    requierePermiso('productos.ver');
    return obtenerProducto(entero(id, 'Producto'));
  });

  manejar(CANAL.productoGuardar, (input: unknown) => {
    const u = requierePermiso('productos.editar');
    const datos = validarProducto(input);
    if (datos.inventarioInicial) requierePermiso('inventario.ajustar');
    return guardarProducto(datos, u.id);
  });

  manejar(CANAL.productoAjustar, (id: unknown, existencia: unknown, nota: unknown) => {
    const u = requierePermiso('inventario.ajustar');
    return ajustarInventario(entero(id, 'Producto'), numero(existencia, 'Existencia'), texto(nota, 'Nota', 200), u.id);
  });

  manejar(CANAL.productoEntradaCompra, (id: unknown, cantidad: unknown, costo: unknown, nota: unknown) => {
    const u = requierePermiso('inventario.ajustar');
    return registrarEntradaCompra(
      entero(id, 'Producto'),
      numero(cantidad, 'Cantidad'),
      costo === null || costo === undefined ? null : entero(costo, 'Costo'),
      texto(nota ?? '', 'Nota', 200),
      u.id,
    );
  });

  manejar(CANAL.productoKardex, (id: unknown) => {
    requierePermiso('productos.ver');
    return kardexProducto(entero(id, 'Producto'));
  });

  manejar(CANAL.productoCatalogos, () => {
    requiereUsuario();
    return catalogos();
  });
}
