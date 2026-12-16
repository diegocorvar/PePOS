import { CANAL } from '../../canales';
import { entero, enteroONulo, manejar, objeto, texto } from './registro';
import { activarCatalogo, eliminarCatalogo, guardarCatalogo, listarCatalogo } from '../../db/repositories/catalogos';
import { requierePermiso, tienePermiso } from '../session';
import type { TipoCatalogo } from '../../../src/types/pos';

const TIPOS: TipoCatalogo[] = ['marca', 'departamento', 'proveedor'];

function tipoValido(v: unknown): TipoCatalogo {
  const t = texto(v, 'Catalogo', 20) as TipoCatalogo;
  if (!TIPOS.includes(t)) throw new Error('Catalogo invalido');
  return t;
}

/** Marcas y departamentos exigen editar productos; los proveedores tambien los edita quien hace el corte. */
function requiereEditar(tipo: TipoCatalogo): void {
  if (tipo === 'proveedor' && tienePermiso('caja.corte')) return;
  requierePermiso('productos.editar');
}

export function registrarCatalogos(): void {
  manejar(CANAL.catalogoListar, (tipo: unknown) => {
    requierePermiso('productos.ver');
    return listarCatalogo(tipoValido(tipo));
  });

  manejar(CANAL.catalogoGuardar, (tipo: unknown, input: unknown) => {
    const t = tipoValido(tipo);
    requiereEditar(t);
    const o = objeto<Record<string, unknown>>(input, 'Registro');
    return guardarCatalogo(t, {
      id: enteroONulo(o.id ?? null, 'Id') ?? undefined,
      nombre: texto(o.nombre, 'Nombre', 60),
      telefono: texto(o.telefono ?? '', 'Telefono', 30),
      direccion: texto(o.direccion ?? '', 'Direccion', 200),
    });
  });

  manejar(CANAL.catalogoActivar, (tipo: unknown, id: unknown, activo: unknown) => {
    const t = tipoValido(tipo);
    requiereEditar(t);
    return activarCatalogo(t, entero(id, 'Id'), activo === true);
  });

  manejar(CANAL.catalogoEliminar, (tipo: unknown, id: unknown) => {
    const t = tipoValido(tipo);
    requiereEditar(t);
    eliminarCatalogo(t, entero(id, 'Id'));
  });
}
