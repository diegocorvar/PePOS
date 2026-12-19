// Sesion vive en el proceso main: el renderer nunca envia su usuario_id,
// asi no puede suplantar a otro usuario ni saltarse permisos.
import { sql } from '../db/connection';
import { ErrorNegocio } from '../db/repositories/comun';
import { turnoAbierto } from '../db/repositories/turnos';
import type { ContextoCaja } from '../db/repositories/tickets';
import { estadoTerminal } from './terminal';
import { evaluarRotacion, reiniciarRotacion } from './rotacionTurno';
import type { Caja, Sesion, Turno, Usuario } from '../../src/types/pos';

let usuario: Usuario | null = null;
let permisos = new Set<string>();
let caja: Caja | null = null;

/**
 * Caja de esta PC segun userData/terminal.json (fuera de pos.db). Sin identidad valida NO se abre sesion ni turno:
 * nunca se cae a "la primera caja activa", porque dos PCs terminarian vendiendo en la misma caja.
 */
function resolverCaja(): Caja {
  const { identidad, error } = estadoTerminal();
  if (!identidad) throw new ErrorNegocio(error ?? 'Esta PC no tiene identidad de terminal');
  const caja = sql('SELECT id, nombre FROM cajas WHERE id = ? AND activo = 1').get(identidad.cajaId) as Caja | undefined;
  if (!caja) throw new ErrorNegocio(`La caja ${identidad.cajaId} de esta PC no existe o esta inactiva`);
  return caja;
}

export function iniciarSesion(u: Usuario, listaPermisos: string[]): Sesion {
  usuario = u;
  permisos = new Set(listaPermisos);
  caja = resolverCaja();
  reiniciarRotacion();
  // Corte compartido: si otra caja del grupo corto mientras esta estaba cerrada, el turno propio rota antes de vender
  evaluarRotacion();
  return sesionActual() as Sesion;
}

export function cerrarSesion(): void {
  reiniciarRotacion();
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
