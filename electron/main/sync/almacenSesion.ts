// =====================================================================
// Almacen cifrado de la sesion de la terminal: userData/sync-sesion.bin, FUERA de pos.db (nunca viaja en
// respaldos). Solo guarda tokens (refresh_token y access_token), jamas la contrasena. En produccion el cifrado
// es el de Electron `safeStorage` (DPAPI de Windows: ligado al usuario de Windows de esta PC). Si el sistema no
// puede cifrar, NO se guarda nada en claro: la sesion dura hasta cerrar PePOS.
// =====================================================================
import fs from 'node:fs';
import path from 'node:path';
import type { AlmacenSesion } from './authSync';
import type { TokensAuth } from './clienteSupabase';

export interface Cifrador {
  disponible(): boolean;
  cifrar(texto: string): Buffer;
  descifrar(datos: Buffer): string;
}

export const NOMBRE_ARCHIVO_SESION = 'sync-sesion.bin';

export function rutaSesion(carpetaUsuario: string): string {
  return path.join(carpetaUsuario, NOMBRE_ARCHIVO_SESION);
}

function valido(t: unknown): t is TokensAuth {
  const o = t as Partial<TokensAuth> | null;
  return !!o && typeof o.access_token === 'string' && typeof o.refresh_token === 'string' && typeof o.expira_en === 'number' && (o.terminal_id === null || typeof o.terminal_id === 'number');
}

export function crearAlmacenArchivo(ruta: string, cifrador: Cifrador): AlmacenSesion {
  let enMemoria: TokensAuth | null = null;
  return {
    leer() {
      if (enMemoria) return enMemoria;
      if (!fs.existsSync(ruta) || !cifrador.disponible()) return null;
      try {
        const t = JSON.parse(cifrador.descifrar(fs.readFileSync(ruta)));
        return valido(t) ? t : null;
      } catch {
        return null; // archivo de otro usuario de Windows o danado: se pide iniciar sesion de nuevo
      }
    },
    guardar(tokens) {
      enMemoria = tokens;
      if (!cifrador.disponible()) return; // sin cifrado no se escribe nada en claro
      fs.mkdirSync(path.dirname(ruta), { recursive: true });
      const temporal = `${ruta}.tmp`;
      fs.writeFileSync(temporal, cifrador.cifrar(JSON.stringify(tokens)));
      fs.renameSync(temporal, ruta);
    },
    borrar() {
      enMemoria = null;
      fs.rmSync(ruta, { force: true });
    },
  };
}
