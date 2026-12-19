// Reglas de pantalla de Productos e Inventario: que se prellena al no encontrar nada, la jerarquia de Escape,
// «Cancelar cambios», «Ver producto», la validacion de la ficha y los avisos.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guardarProducto, listarFamilias, obtenerProducto } from '../electron/db/repositories/productos';
import { detectarCaptura, restoDeNombre } from '../src/utils/deteccionCaptura';
import {
  accionEscape,
  destinoCancelar,
  estaEnIdentidad,
  filtrosParaVer,
  identidadAlCargar,
  puedeGuardarConAtajo,
  resumenIdentidad,
  type EstadoEscape,
} from '../src/utils/edicionProducto';
import { ATAJOS_PEPOS, validarAtajo } from '../src/utils/atajoCajon';
import { crearPila, nombreAtajo } from '../src/utils/pilaAtajos';
import { FILTROS_BAJO_STOCK, contarFiltros, sinFiltros } from '../src/utils/filtrosProductos';
import { FILTROS_INICIALES } from '../src/utils/filtrosProductos';
import { conToast, MAX_TOASTS, type Toast } from '../src/utils/toasts';
import { validarFicha, valorDeCampo, type ContextoValidacion, type FichaValidable } from '../src/utils/validacionProducto';
import { baseNueva, cerrarYBorrar, comoTerminal, TERMINAL_A } from './ayudas';

test('deteccion: solo digitos de 6 a 14 es un codigo; lo demas es nombre', () => {
  assert.deepEqual(detectarCaptura(' 7501055300075 '), { tipo: 'codigo', codigo: '7501055300075' });
  assert.equal(detectarCaptura('123456')?.tipo, 'codigo');
  assert.equal(detectarCaptura('12345678901234')?.tipo, 'codigo');
  assert.equal(detectarCaptura('12345')?.tipo, 'nombre');
  assert.equal(detectarCaptura('123456789012345')?.tipo, 'nombre');
  assert.equal(detectarCaptura('600 ml')?.tipo, 'nombre');
  assert.deepEqual(detectarCaptura('  jugo   de mango '), { tipo: 'nombre', nombre: 'jugo de mango' });
  assert.equal(detectarCaptura('   '), null);
});

test('deteccion en variante: del nombre se quita el producto base y se separa la presentacion del sabor', () => {
  assert.deepEqual(restoDeNombre('jumex mango 1.5 lt', 'Jumex Néctar'), { presentacion: { cantidad: 1.5, unidad: 'L' }, sabor: 'mango' });
  assert.deepEqual(restoDeNombre('coca cola 600ml', 'Coca Cola'), { presentacion: { cantidad: 600, unidad: 'ml' }, sabor: '' });
  assert.deepEqual(restoDeNombre('galletas vainilla', 'Gamesa Galletas'), { presentacion: null, sabor: 'vainilla' });
  assert.deepEqual(restoDeNombre('nectar', 'Néctar'), { presentacion: null, sabor: '' });
});

test('Escape: desplegable, despues buscador, despues el producto (preguntando si hay cambios)', () => {
  const base: EstadoEscape = { enDesplegable: false, busqueda: '', hayProducto: true, sucio: false };
  assert.equal(accionEscape({ ...base, enDesplegable: true, busqueda: 'coca', sucio: true }), 'soltar-foco');
  assert.equal(accionEscape({ ...base, busqueda: 'coca', sucio: true }), 'limpiar-busqueda');
  assert.equal(accionEscape({ ...base, sucio: true }), 'preguntar');
  assert.equal(accionEscape(base), 'cerrar');
  assert.equal(accionEscape({ ...base, hayProducto: false }), 'nada');
});

test('Cancelar cambios: revierte el guardado, regresa a la variante de origen o vacia el alta nueva', () => {
  const origen = { id: 7, familiaId: 3 };
  assert.deepEqual(destinoCancelar({ id: 7, familiaId: 3 }, origen), { tipo: 'recargar', id: 7 });
  assert.deepEqual(destinoCancelar({ familiaId: 3 }, origen), { tipo: 'recargar', id: 7 });
  assert.deepEqual(destinoCancelar({}, null), { tipo: 'vacio' });
});

test('«Ver producto» muestra un producto deshabilitado aunque el filtro este apagado', () => {
  const { carpeta } = baseNueva(true);
  comoTerminal(TERMINAL_A);
  try {
    const d = obtenerProducto(8);
    const codigo = '7501999000017';
    guardarProducto(
      {
        ...d,
        presentacion: d.presentacionCantidad === null ? d.presentacion : null,
        codigos: [{ codigoBarras: codigo, descripcionPresentacion: null, factorConversion: 1, precioVentaCentavos: null, esPrincipal: true }],
        activo: false,
      },
      1,
    );
    const actuales = { ...FILTROS_INICIALES, texto: 'otra busqueda', marcaId: 999 };
    assert.equal(listarFamilias({ ...FILTROS_INICIALES, texto: codigo }).familias.length, 0);
    const filtros = filtrosParaVer(actuales, codigo, false);
    assert.equal(filtros.mostrarInactivos, true);
    assert.equal(filtros.marcaId, null);
    const r = listarFamilias(filtros);
    assert.deepEqual(r.familias.map((f) => f.familiaId), [d.familiaId]);
    assert.equal(filtrosParaVer(actuales, codigo, true).mostrarInactivos, false);
  } finally {
    cerrarYBorrar(carpeta);
  }
});

test('variante de otro producto: el producto base se encuentra por nombre y por codigo, con su numero de variantes', () => {
  const { carpeta } = baseNueva(true);
  comoTerminal(TERMINAL_A);
  try {
    const d = obtenerProducto(5);
    const buscar = (texto: string) => listarFamilias({ ...FILTROS_INICIALES, texto, mostrarInactivos: true }).familias;
    for (const texto of [d.nombre, d.codigos[0].codigoBarras]) {
      const familia = buscar(texto).find((f) => f.familiaId === d.familiaId);
      assert.ok(familia, `no encontro por «${texto}»`);
      assert.equal(familia.variantes.length, d.variantes.length);
    }
  } finally {
    cerrarYBorrar(carpeta);
  }
});

const ficha = (cambios: Partial<FichaValidable> = {}): FichaValidable => ({
  nombre: 'Jugo',
  tipoVenta: 'unidad',
  unidadMedidaId: 1,
  presCantidad: '1',
  presUnidad: 'L',
  presTexto: '',
  sabor: 'Mango',
  costo: '10',
  venta: '15',
  mayoreo: '',
  cantidadMayoreo: '',
  minimo: '',
  inicial: '',
  controla: true,
  codigos: [{ codigo: '750', factor: '1', precio: '' }],
  ...cambios,
});
const contexto: ContextoValidacion = { unidadDecimales: false, unidadGranel: false, presentacion: '1 L', presentacionInvalida: false, variantes: [] };

test('validacion de la ficha: señala el primer campo con problema', () => {
  const campo = (f: Partial<FichaValidable>, ctx: Partial<ContextoValidacion> = {}) => validarFicha(ficha(f), { ...contexto, ...ctx })?.campo;
  assert.equal(campo({}), undefined);
  assert.equal(campo({ nombre: '  ' }), 'nombre');
  assert.equal(campo({ venta: '' }), 'venta');
  assert.equal(campo({ venta: '1.234,5' }), 'venta');
  assert.equal(campo({ tipoVenta: 'granel' }), 'unidad');
  assert.equal(campo({}, { presentacionInvalida: true }), 'presentacion');
  assert.equal(campo({ inicial: '1.5' }), 'inicial');
  assert.equal(campo({ codigos: [{ codigo: '1', factor: '1', precio: '' }, { codigo: ' 1 ', factor: '1', precio: '' }] }), 'codigo:1');
  assert.equal(campo({ codigos: [{ codigo: '1', factor: '0', precio: '' }] }), 'factor:0');
  assert.equal(campo({ familiaId: 2 }, { variantes: [{ id: 9, presentacion: '1 L', sabor: 'mango' }] }), 'sabor');
  assert.equal(campo({ id: 9, familiaId: 2 }, { variantes: [{ id: 9, presentacion: '1 L', sabor: 'mango' }] }), undefined);
});

test('el error de un campo se da por corregido cuando su valor cambia', () => {
  const f = ficha();
  assert.notEqual(valorDeCampo(f, 'codigo:0'), valorDeCampo(ficha({ codigos: [{ codigo: '751', factor: '1', precio: '' }] }), 'codigo:0'));
  assert.equal(valorDeCampo(f, 'codigo:0'), valorDeCampo(ficha({ venta: '99' }), 'codigo:0'));
  assert.notEqual(valorDeCampo(f, 'sabor'), valorDeCampo(ficha({ presCantidad: '2' }), 'sabor'));
});

test('avisos: maximo tres, se reemplazan por clave y los errores salen al final', () => {
  let lista: Toast[] = [];
  const agregar = (id: number, tipo: Toast['tipo'], clave?: string) => (lista = conToast(lista, { id, tipo, texto: String(id), clave, duracionMs: 1 }));
  agregar(1, 'error');
  agregar(2, 'info', 'sin-resultados');
  agregar(3, 'info', 'sin-resultados');
  assert.deepEqual(lista.map((t) => t.id), [1, 3]);
  agregar(4, 'exito');
  agregar(5, 'exito');
  assert.equal(lista.length, MAX_TOASTS);
  assert.deepEqual(lista.map((t) => t.id), [1, 4, 5]);
  agregar(6, 'error');
  agregar(7, 'error');
  agregar(8, 'error');
  assert.deepEqual(lista.map((t) => t.id), [6, 7, 8]);
});

const tecla = (key: string, mods: Partial<{ ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }> = {}) => ({
  key,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...mods,
});

test('Ctrl+Enter: se nombra como atajo propio, no choca con el mapa y no se puede asignar al cajon', () => {
  assert.equal(nombreAtajo(tecla('Enter', { ctrlKey: true })), 'Ctrl+Enter');
  assert.equal(nombreAtajo(tecla('Enter')), 'Enter');
  assert.equal(nombreAtajo(tecla('Enter', { ctrlKey: true, shiftKey: true })), null);
  assert.equal(nombreAtajo(tecla('Enter', { ctrlKey: true, altKey: true })), null);
  assert.equal(nombreAtajo(tecla('p', { ctrlKey: true })), 'Ctrl+P');
  assert.equal(ATAJOS_PEPOS['Ctrl+Enter'], 'Guardar producto');
  assert.equal(validarAtajo('Ctrl+Enter').ok, false);
});

test('Ctrl+Enter guarda cuando procede y no llega a la ficha con un modal o dialogo abierto', () => {
  const pila = crearPila<null>();
  let guardados = 0;
  let disponible = true;
  pila.registrar({ current: { 'Ctrl+Enter': () => (disponible ? void guardados++ : false) } }, 1, false);
  assert.equal(pila.despachar('Ctrl+Enter', null), 'manejado');
  assert.equal(guardados, 1);

  // Modal o dialogo de confirmacion: bloquea los niveles de abajo aunque no use la tecla
  const cerrar = pila.registrar({ current: { Escape: () => undefined } }, 2, true);
  assert.equal(pila.despachar('Ctrl+Enter', null), 'bloqueado');
  assert.equal(guardados, 1);
  cerrar();
  assert.equal(pila.despachar('Ctrl+Enter', null), 'manejado');
  assert.equal(guardados, 2);

  disponible = false; // boton deshabilitado: la tecla sigue su curso normal
  assert.equal(pila.despachar('Ctrl+Enter', null), 'ignorado');
  assert.equal(guardados, 2);
});

test('Ctrl+Enter sigue la misma condicion que el boton Guardar', () => {
  const listo = { hayFicha: true, puedeEditar: true, guardando: false, repetida: false };
  assert.equal(puedeGuardarConAtajo(listo), true);
  assert.equal(puedeGuardarConAtajo({ ...listo, hayFicha: false }), false);
  assert.equal(puedeGuardarConAtajo({ ...listo, puedeEditar: false }), false);
  assert.equal(puedeGuardarConAtajo({ ...listo, guardando: true }), false);
  assert.equal(puedeGuardarConAtajo({ ...listo, repetida: true }), false);
});

test('«Filtros (n)»: cuenta los filtros puestos (no la busqueda ni el orden) y «Limpiar filtros» vuelve a 0', () => {
  assert.equal(contarFiltros(FILTROS_INICIALES), 0);
  assert.equal(contarFiltros({ ...FILTROS_INICIALES, texto: 'coca', orden: 'precio', descendente: true }), 0);
  const puestos = {
    ...FILTROS_INICIALES,
    marcaId: 1,
    departamentoId: 2,
    proveedorId: 3,
    unidadId: 1,
    tipoVenta: 'granel' as const,
    mostrarInactivos: true,
    bajoStock: true,
  };
  assert.equal(contarFiltros(puestos), 7);
  assert.equal(contarFiltros(sinFiltros(puestos)), 0);
  assert.equal(contarFiltros(FILTROS_BAJO_STOCK), 1);
});

test('Escape con el panel de filtros abierto: lo cierra antes que la busqueda y que el producto', () => {
  const abierto: EstadoEscape = { enDesplegable: false, busqueda: 'coca', hayProducto: true, sucio: true, panelFiltros: true };
  assert.equal(accionEscape(abierto), 'cerrar-filtros');
  assert.equal(accionEscape({ ...abierto, busqueda: '', hayProducto: false, sucio: false }), 'cerrar-filtros');
  assert.equal(accionEscape({ ...abierto, enDesplegable: true }), 'soltar-foco');
  assert.equal(accionEscape({ ...abierto, panelFiltros: false }), 'limpiar-busqueda');
});

test('Identidad: plegada en un producto existente, abierta en un alta, y se respeta al recargar el mismo', () => {
  assert.equal(identidadAlCargar(5, undefined, false), false); // abrir un producto
  assert.equal(identidadAlCargar(5, 3, true), false); // cambiar de producto la vuelve a plegar
  assert.equal(identidadAlCargar(undefined, 5, false), true); // producto o variante nuevos
  assert.equal(identidadAlCargar(5, 5, true), true); // guardar o «Cancelar cambios»: como estaba
  assert.equal(identidadAlCargar(5, 5, false), false);
  assert.equal(identidadAlCargar(9, undefined, true), false); // tras guardar un alta
});

test('Identidad plegada: un error en un campo suyo obliga a desplegarla', () => {
  const vacio = validarFicha(ficha({ nombre: '' }), contexto);
  assert.equal(estaEnIdentidad(vacio?.campo), true);
  const granel = validarFicha(ficha({ tipoVenta: 'granel' }), contexto);
  assert.equal(granel?.campo, 'unidad');
  assert.equal(estaEnIdentidad(granel?.campo), true);
  const venta = validarFicha(ficha({ venta: '' }), contexto);
  assert.equal(estaEnIdentidad(venta?.campo), false);
  assert.equal(estaEnIdentidad(undefined), false);
});

test('resumen de Identidad plegada', () => {
  const base = { departamento: 'Abarrotes', marca: 'Sabritas', tipoVenta: 'unidad', unidad: 'PZA', impuestos: [{ nombre: 'IVA 16%', tasaBp: 1600 }] };
  assert.equal(resumenIdentidad(base), 'Abarrotes · Sabritas · PZA · IVA 16%');
  assert.equal(
    resumenIdentidad({ departamento: null, marca: null, tipoVenta: 'granel', unidad: 'KG', impuestos: [{ nombre: 'IVA 0%', tasaBp: 0 }] }),
    'Sin depto. · Sin marca · Granel · KG',
  );
});
