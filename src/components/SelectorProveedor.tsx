import { useEffect, useState } from 'react';
import type { OpcionCatalogo } from '../types/pos';
import { compararTexto } from '../utils/format';
import SelectorCatalogo from './SelectorCatalogo';

interface Props {
  valor: OpcionCatalogo | null;
  onCambiar: (valor: OpcionCatalogo | null) => void;
}

/** Selector modal de proveedor (buscable); si el nombre no existe permite darlo de alta al momento. */
export default function SelectorProveedor({ valor, onCambiar }: Props) {
  const [opciones, setOpciones] = useState<OpcionCatalogo[]>([]);

  useEffect(() => {
    let vigente = true;
    window.posAPI.proveedores
      .opciones()
      .then((o) => vigente && setOpciones(o))
      .catch(() => undefined);
    return () => {
      vigente = false;
    };
  }, []);

  const crear = async (nombre: string) => {
    const nueva = await window.posAPI.proveedores.crearRapido(nombre);
    setOpciones((previas) =>
      previas.some((o) => o.id === nueva.id) ? previas : [...previas, nueva].sort((a, b) => compararTexto(a.nombre, b.nombre)),
    );
    return nueva;
  };

  return (
    <SelectorCatalogo
      etiqueta="Proveedor"
      entidad="proveedor"
      vacio="Elegir proveedor…"
      opciones={opciones}
      valor={valor}
      onCambiar={onCambiar}
      onCrear={crear}
    />
  );
}
