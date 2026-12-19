// Proveedores en la ficha de F3: busqueda del modal y reglas de la lista (sin DOM: se prueban en Node).
import { normalizarBusqueda } from './texto';

export interface ProveedorEnFicha {
  proveedorId: number;
  nombre: string;
  telefono: string | null;
  esPrincipal: boolean;
}

const soloDigitos = (t: string) => t.replace(/\D/g, '');

/**
 * Filtra por nombre (sin acentos ni mayusculas, todas las palabras) o por telefono (solo digitos, 3 o mas).
 * No hay RFC en el esquema de proveedores.
 */
export function filtrarProveedores<T extends { nombre: string; telefono: string | null }>(lista: readonly T[], texto: string): T[] {
  const q = normalizarBusqueda(texto.trim());
  if (q === '') return [...lista];
  const palabras = q.split(/\s+/);
  const digitos = soloDigitos(q);
  return lista.filter((p) => {
    const nombre = normalizarBusqueda(p.nombre);
    if (palabras.every((w) => nombre.includes(w))) return true;
    return digitos.length >= 3 && p.telefono !== null && soloDigitos(p.telefono).includes(digitos);
  });
}

/** Quita un proveedor; si era el principal, el siguiente pasa a serlo */
export function quitarProveedor(lista: readonly ProveedorEnFicha[], proveedorId: number): ProveedorEnFicha[] {
  const resto = lista.filter((p) => p.proveedorId !== proveedorId);
  if (resto.length > 0 && !resto.some((p) => p.esPrincipal)) resto[0] = { ...resto[0], esPrincipal: true };
  return resto;
}

/** Marca uno como principal (el principal va primero) */
export function hacerPrincipal(lista: readonly ProveedorEnFicha[], proveedorId: number): ProveedorEnFicha[] {
  return lista
    .map((p) => ({ ...p, esPrincipal: p.proveedorId === proveedorId }))
    .sort((a, b) => Number(b.esPrincipal) - Number(a.esPrincipal));
}
