// Sesion vive en el proceso main: el renderer nunca envia su usuario_id,
// asi no puede suplantar a otro usuario ni saltarse permisos.
import os from 'node:os';
import { sql } from '../db/connection';
import { ErrorNegocio } from '../db/repositories/comun';
import { turnoAbierto } from '../db/repositories/turnos';
import type { ContextoCaja } from '../db/repositories/tickets';
import type { Caja, Sesion, Turno, Usuario } from '../../src/types/pos';

let usuario: Usuario | null = null;
let permisos = new Set<string>();
let caja: Caja | null = null;

/** Caja asignada a esta PC (cajas.nombre_pc = hostname) o la primera activa. */
function resolverCaja(): Caja {
  const porPc = sql('SELECT id, nombre FROM cajas WHERE nombre_pc = ? AND activo = 1').get(os.hostname()) as
    | Caja
    | undefined;
  const caja = porPc ?? (sql('SELECT id, nombre FROM cajas WHERE activo = 1 ORDER BY id LIMIT 1').get() as Caja | undefined);
  if (!caja) throw new ErrorNegocio('No hay ninguna caja activa configurada');
  return caja;
}

export function iniciarSesion(u: Usuario, listaPermisos: string[]): Sesion {
  usuario = u;
  permisos = new Set(listaPermisos);
  caja = resolverCaja();
  return sesionActual() as Sesion;
}

export function cerrarSesion(): void {
  usuario = null;
  permisos = new Set();
  caja = null;
}

export function sesionActual(): Sesion | null {
  if (!usuario || !caja) return null;
  return { usuario, permisos: [...permisos].sort(), caja, turno: turnoAbierto(caja.id) };
}

export function requiereUsuario(): Usuario {
  if (!usuario) throw new ErrorNegocio('Inicia sesion para continuar');
  return usuario;
}

export function tienePermiso(clave: string): boolean {
  return permisos.has(clave);
}

export function requierePermiso(clave: string): Usuario {
  const u = requiereUsuario();
  if (!permisos.has(clave)) throw new ErrorNegocio('No tienes permiso para esta operacion');
  return u;
}

export function requiereCaja(): Caja {
  requiereUsuario();
  if (!caja) throw new ErrorNegocio('Caja no asignada');
  return caja;
}

export function requiereTurno(): Turno {
  const turno = turnoAbierto(requiereCaja().id);
  if (!turno) throw new ErrorNegocio('No hay turno abierto. Abre turno para vender.');
  return turno;
}

/** Contexto para operaciones de venta: usuario con permiso + turno abierto. */
export function contextoVenta(): ContextoCaja {
  const u = requierePermiso('ventas.cobrar');
  return { turnoId: requiereTurno().id, usuarioId: u.id };
}
