// Texto sin dependencias del navegador: lo usan la interfaz y modulos que tambien se prueban bajo Node.

/** Minusculas y sin acentos, para filtrar listas en memoria ("Panaderia" ~ "panadería"). */
export function normalizarBusqueda(texto: string): string {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}
