import { CANAL } from '../../canales';
import { entero, manejar, numero, objeto, texto } from './registro';
import {
  ajustarInventario,
  buscarProductos,
  cambiarPrecios,
  catalogos,
  corregirCodigoSinCeros,
  crearDepartamento,
  contarBajoStock,
  crearMarca,
  duenosDeCodigos,
  eliminarFamilia,
  eliminarVariante,
  familiasDestino,
  guardarProducto,
  listarFamilias,
  listarInventario,
  moverAFamilia,
  obtenerProducto,
  productosAccesoRapido,
  reactivarProducto,
  registrarEntradaCompra,
} from '../../db/repositories/productos';
import { kardexProducto } from '../../db/repositories/inventario';
import { requierePermiso, requiereUsuario } from '../session';
import type {
  CodigoProducto,
  FiltrosFamilias,
  MoverAFamiliaInput,
  OrdenFamilias,
  ProductoGuardarInput,
  TipoVenta,
} from '../../../src/types/pos';

function validarProducto(v: unknown): ProductoGuardarInput {
  const p = objeto<Record<string, unknown>>(v, 'Producto');
  const opcional = (x: unknown, campo: string): string | null => (x === null || x === undefined ? null : texto(x, campo, 120));
  const idOpcional = (x: unknown, campo: string): number | null => (x === null || x === undefined ? null : entero(x, campo));
  const codigos = Array.isArray(p.codigos) ? p.codigos : [];
  if (codigos.length > 20) throw new Error('Demasiados codigos');
  return {
    id: p.id === undefined || p.id === null ? undefined : entero(p.id, 'id'),
    familiaId: p.familiaId === undefined || p.familiaId === null ? undefined : entero(p.familiaId, 'Producto base'),
    nombre: texto(p.nombre, 'Nombre', 160),
    marcaId: idOpcional(p.marcaId, 'Marca'),
    departamentoId: idOpcional(p.departamentoId, 'Departamento'),
    presentacionCantidad:
      p.presentacionCantidad === null || p.presentacionCantidad === undefined
        ? null
        : numero(p.presentacionCantidad, 'Cantidad de la presentacion'),
    presentacionUnidad: opcional(p.presentacionUnidad, 'Unidad de la presentacion'),
    presentacion: opcional(p.presentacion, 'Presentacion'),
    sabor: opcional(p.sabor, 'Sabor'),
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
    proveedoresDe: p.proveedoresDe === undefined || p.proveedoresDe === null ? undefined : entero(p.proveedoresDe, 'Variante de origen'),
    proveedores: Array.isArray(p.proveedores)
      ? p.proveedores.slice(0, 30).map((x) => {
          const o = objeto<Record<string, unknown>>(x, 'Proveedor');
          return { proveedorId: entero(o.proveedorId, 'Proveedor'), esPrincipal: o.esPrincipal === true };
        })
      : undefined,
    desvincularDe: Array.isArray(p.desvincularDe) ? p.desvincularDe.slice(0, 20).map((i) => entero(i, 'Producto a desvincular')) : undefined,
  };
}

function validarMover(v: unknown): MoverAFamiliaInput {
  const p = objeto<Record<string, unknown>>(v, 'Movimiento');
  const opcional = (x: unknown, campo: string): string | null => (x === null || x === undefined ? null : texto(x, campo, 120));
  return {
    productoId: entero(p.productoId, 'Producto'),
    familiaDestinoId: entero(p.familiaDestinoId, 'Familia destino'),
    presentacionCantidad:
      p.presentacionCantidad === null || p.presentacionCantidad === undefined
        ? null
        : numero(p.presentacionCantidad, 'Cantidad de la presentacion'),
    presentacionUnidad: opcional(p.presentacionUnidad, 'Unidad de la presentacion'),
    presentacionTextoLibre: opcional(p.presentacionTextoLibre, 'Presentacion'),
    sabor: opcional(p.sabor, 'Sabor'),
  };
}

const ORDENES: OrdenFamilias[] = ['nombre', 'marca', 'departamento', 'proveedor', 'precio', 'unidad', 'tipoVenta', 'existencia'];
const TIPOS_VENTA: TipoVenta[] = ['unidad', 'granel', 'paquete'];

function validarFiltros(v: unknown): FiltrosFamilias {
  const f = objeto<Record<string, unknown>>(v, 'Filtros');
  const id = (x: unknown, campo: string): number | null => (x === null || x === undefined ? null : entero(x, campo));
  const tipo = f.tipoVenta === null || f.tipoVenta === undefined ? null : (texto(f.tipoVenta, 'Tipo de venta', 10) as TipoVenta);
  if (tipo !== null && !TIPOS_VENTA.includes(tipo)) throw new Error('Tipo de venta inválido');
  const orden = f.orden === undefined ? 'nombre' : (texto(f.orden, 'Orden', 20) as OrdenFamilias);
  if (!ORDENES.includes(orden)) throw new Error('Criterio de orden inválido');
  return {
    texto: texto(f.texto ?? '', 'Busqueda', 100),
    marcaId: id(f.marcaId, 'Marca'),
    departamentoId: id(f.departamentoId, 'Departamento'),
    proveedorId: id(f.proveedorId, 'Proveedor'),
    unidadId: id(f.unidadId, 'Unidad'),
    tipoVenta: tipo,
    orden,
    descendente: f.descendente === true,
    mostrarInactivos: f.mostrarInactivos === true,
    bajoStock: f.bajoStock === true,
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
    return listarInventario(validarFiltros(q));
  });

  manejar(CANAL.productoListarFamilias, (q: unknown) => {
    requierePermiso('productos.ver');
    return listarFamilias(validarFiltros(q));
  });

  manejar(CANAL.productoCrearMarca, (nombre: unknown) => {
    requierePermiso('productos.editar');
    return crearMarca(texto(nombre, 'Marca', 60));
  });

  manejar(CANAL.productoCrearDepartamento, (nombre: unknown) => {
    requierePermiso('productos.editar');
    return crearDepartamento(texto(nombre, 'Departamento', 60));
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

  manejar(CANAL.productoContarBajoStock, () => {
    requierePermiso('productos.ver');
    return contarBajoStock();
  });

  manejar(CANAL.productoDuenosCodigos, (codigos: unknown, productoId: unknown) => {
    requierePermiso('productos.editar');
    const lista = Array.isArray(codigos) ? codigos : [];
    if (lista.length > 20) throw new Error('Demasiados codigos');
    return duenosDeCodigos(
      lista.map((c) => texto(c, 'Codigo de barras', 40)),
      productoId === undefined || productoId === null ? undefined : entero(productoId, 'Producto'),
    );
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

  manejar(CANAL.productoCambiarPrecios, (id: unknown, costo: unknown, venta: unknown) => {
    requierePermiso('productos.editar');
    return cambiarPrecios(entero(id, 'Producto'), entero(costo, 'Costo'), entero(venta, 'Precio de venta'));
  });

  // No existe un permiso aparte para eliminar: borrar, desactivar y reactivar exigen `productos.editar`
  manejar(CANAL.productoEliminarVariante, (id: unknown, forzar: unknown) => {
    requierePermiso('productos.editar');
    return eliminarVariante(entero(id, 'Producto'), forzar === true);
  });

  manejar(CANAL.productoEliminarFamilia, (id: unknown, forzar: unknown) => {
    requierePermiso('productos.editar');
    return eliminarFamilia(entero(id, 'Producto base'), forzar === true);
  });

  manejar(CANAL.productoReactivar, (id: unknown) => {
    requierePermiso('productos.editar');
    return reactivarProducto(entero(id, 'Producto'));
  });

  manejar(CANAL.productoFamiliasDestino, () => {
    requierePermiso('productos.editar');
    return familiasDestino();
  });

  manejar(CANAL.productoMoverAFamilia, (input: unknown) => {
    requierePermiso('productos.editar');
    return moverAFamilia(validarMover(input));
  });

  // Desde el escaner de Ventas: guarda el codigo que solo difiere en ceros a la izquierda del registrado
  manejar(CANAL.productoCorregirCodigo, (input: unknown) => {
    requierePermiso('productos.editar');
    const i = objeto<Record<string, unknown>>(input, 'Codigo');
    return corregirCodigoSinCeros({
      productoId: entero(i.productoId, 'Producto'),
      codigoAnterior: texto(i.codigoAnterior, 'Codigo registrado', 40),
      codigoNuevo: texto(i.codigoNuevo, 'Codigo escaneado', 40),
    });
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
