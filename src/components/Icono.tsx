import type { LucideIcon } from 'lucide-react';

export type TonoIcono = 'acento' | 'ambar' | 'rojo';

interface Props {
  de: LucideIcon;
  /** Acento de color por funcion; sin tono hereda el color neutro */
  tono?: TonoIcono;
  tam?: number;
}

/** Icono SVG ligero (lucide): decorativo, el texto del boton ya dice la accion. */
export default function Icono({ de: Componente, tono, tam = 16 }: Props) {
  return <Componente size={tam} strokeWidth={2} className={`ico${tono ? ` ico-${tono}` : ''}`} aria-hidden="true" />;
}
