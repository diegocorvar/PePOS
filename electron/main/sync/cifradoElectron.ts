// Cifrador de produccion: Electron safeStorage (DPAPI de Windows).
import { safeStorage } from 'electron';
import type { Cifrador } from './almacenSesion';

export const cifradoElectron: Cifrador = {
  disponible: () => safeStorage.isEncryptionAvailable(),
  cifrar: (texto) => safeStorage.encryptString(texto),
  descifrar: (datos) => safeStorage.decryptString(datos),
};
