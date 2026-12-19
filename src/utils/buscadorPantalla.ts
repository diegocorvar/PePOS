// Ctrl+E: llevar el foco al buscador de la pantalla (sin DOM en los tipos, para poder probarlo).

/** Enfoca y selecciona: lo que se escanee o escriba reemplaza el texto anterior. */
export function enfocarBuscador(campo: { focus(): void; select(): void } | null | undefined): boolean {
  if (!campo) return false;
  campo.focus();
  campo.select();
  return true;
}

/** Con varios buscadores a la vista gana el de la columna donde esta el foco; si no, el primero visible. */
export function elegirBuscador<T>(campos: readonly T[], visible: (c: T) => boolean, conFoco: (c: T) => boolean): T | null {
  const aLaVista = campos.filter(visible);
  return aLaVista.find(conFoco) ?? aLaVista[0] ?? null;
}
