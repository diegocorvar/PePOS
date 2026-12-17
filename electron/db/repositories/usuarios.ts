// Autenticacion (scrypt de node:crypto, sin dependencias nativas extra) y permisos.
import crypto from 'node:crypto';
import { sql, transaccion } from '../connection';
import { ErrorNegocio } from './comun';
import type { Usuario } from '../../../src/types/pos';

const SCRYPT = { N: 16384, r: 8, p: 1, largo: 64 };

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT.largo, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verificarPassword(password: string, almacenado: string): boolean {
  const partes = almacenado.split('$');
  if (partes.length !== 6 || partes[0] !== 'scrypt') return false;
  const [, n, r, p, saltHex, hashHex] = partes;
  const esperado = Buffer.from(hashHex, 'hex');
  const calculado = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), esperado.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return calculado.length === esperado.length && crypto.timingSafeEqual(calculado, esperado);
}

interface FilaUsuario {
  id: number;
  nombre_completo: string;
  usuario: string;
  password_hash: string;
  rol: string;
  activo: number;
}

function aUsuario(f: FilaUsuario): Usuario {
  return { id: f.id, nombreCompleto: f.nombre_completo, usuario: f.usuario, rol: f.rol };
}

function filaPorUsuario(usuario: string): FilaUsuario | undefined {
  return sql(
    `SELECT u.id, u.nombre_completo, u.usuario, u.password_hash, r.nombre AS rol, u.activo
     FROM usuarios u JOIN roles r ON r.id = u.rol_id
     WHERE u.usuario = ? COLLATE NOCASE`,
  ).get(usuario.trim()) as FilaUsuario | undefined;
}

export function autenticar(usuario: string, password: string): Usuario {
  const fila = filaPorUsuario(usuario);
  // Se verifica aunque el usuario no exista para no revelar cuales existen por tiempo de respuesta
  const valido = verificarPassword(password, fila?.password_hash ?? obtenerHashFalso());
  if (!fila || !valido || fila.activo !== 1) {
    throw new ErrorNegocio('Usuario o contraseña incorrectos');
  }
  return aUsuario(fila);
}

let hashFalso: string | null = null;
function obtenerHashFalso(): string {
  hashFalso ??= hashPassword(crypto.randomBytes(8).toString('hex'));
  return hashFalso;
}

/** Permisos efectivos: los del rol, mas otorgados, menos revocados por usuario. */
export function permisosDe(usuarioId: number): string[] {
  return sql(
    `SELECT p.clave FROM permisos p
     WHERE (
             EXISTS (SELECT 1 FROM usuarios u JOIN rol_permisos rp ON rp.rol_id = u.rol_id
                     WHERE u.id = @id AND rp.permiso_id = p.id)
             AND NOT EXISTS (SELECT 1 FROM usuario_permisos up
                             WHERE up.usuario_id = @id AND up.permiso_id = p.id AND up.otorgado = 0)
           )
        OR EXISTS (SELECT 1 FROM usuario_permisos up
                   WHERE up.usuario_id = @id AND up.permiso_id = p.id AND up.otorgado = 1)
     ORDER BY p.clave`,
  )
    .pluck()
    .all({ id: usuarioId }) as string[];
}

export function cambiarPassword(usuarioId: number, actual: string, nueva: string): void {
  transaccion(() => {
    const fila = sql('SELECT password_hash FROM usuarios WHERE id = ?').get(usuarioId) as
      | { password_hash: string }
      | undefined;
    if (!fila || !verificarPassword(actual, fila.password_hash)) {
      throw new ErrorNegocio('La contraseña actual no es correcta');
    }
    if (nueva.length < 6) throw new ErrorNegocio('La nueva contraseña debe tener al menos 6 caracteres');
    sql('UPDATE usuarios SET password_hash = ? WHERE id = ?').run(hashPassword(nueva), usuarioId);
  });
}
