import { CANAL } from '../../canales';
import { enteroONulo, manejar, objeto, texto } from './registro';
import {
  crearProveedorRapido,
  guardarProveedor,
  listarPagosProveedor,
  listarProveedores,
  opcionesProveedores,
} from '../../db/repositories/proveedores';
import { reporteFinanzas } from '../../db/repositories/reportes';
import { requierePermiso, requiereUsuario, tienePermiso } from '../session';
import type { GranularidadReporte } from '../../../src/types/pos';

/** Quien registra movimientos de efectivo o hace cortes puede elegir y dar de alta proveedores. */
function requiereElegirProveedor(): void {
  requiereUsuario();
  if (!tienePermiso('caja.movimientos')) requierePermiso('caja.corte');
}

export function registrarProveedores(): void {
  manejar(CANAL.proveedorOpciones, () => {
    requiereElegirProveedor();
    return opcionesProveedores();
  });

  manejar(CANAL.proveedorCrearRapido, (nombre: unknown) => {
    requiereElegirProveedor();
    return crearProveedorRapido(texto(nombre, 'Proveedor', 60));
  });

  manejar(CANAL.proveedorListar, () => {
    requierePermiso('caja.corte');
    return listarProveedores();
  });

  manejar(CANAL.proveedorGuardar, (input: unknown) => {
    requierePermiso('caja.corte');
    const p = objeto<Record<string, unknown>>(input, 'Proveedor');
    return guardarProveedor({
      id: enteroONulo(p.id ?? null, 'Id') ?? undefined,
      nombre: texto(p.nombre, 'Nombre', 60),
      telefono: texto(p.telefono ?? '', 'Telefono', 30),
      direccion: texto(p.direccion ?? '', 'Direccion', 200),
      activo: p.activo === true,
    });
  });

  manejar(CANAL.proveedorPagos, (filtro: unknown) => {
    requierePermiso('caja.corte');
    const f = objeto<Record<string, unknown>>(filtro, 'Filtro');
    return listarPagosProveedor({
      proveedorId: enteroONulo(f.proveedorId ?? null, 'Proveedor'),
      desde: f.desde ? texto(f.desde, 'Desde', 10) : null,
      hasta: f.hasta ? texto(f.hasta, 'Hasta', 10) : null,
    });
  });

  manejar(CANAL.reporteFinanzas, (desde: unknown, hasta: unknown, granularidad: unknown) => {
    requierePermiso('caja.corte');
    return reporteFinanzas(texto(desde, 'Desde', 10), texto(hasta, 'Hasta', 10), texto(granularidad, 'Granularidad', 10) as GranularidadReporte);
  });
}
