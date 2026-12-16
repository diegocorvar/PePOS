import { useEffect, useState, type InputHTMLAttributes } from 'react';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onBlur' | 'onKeyDown'> & {
  valor: string;
  /** Al salir del campo o con Enter, solo si cambio */
  onConfirmar: (valor: string) => void;
};

/** Campo que se guarda al terminar de escribir, no en cada tecla. */
export default function CampoDiferido({ valor, onConfirmar, ...props }: Props) {
  const [texto, setTexto] = useState(valor);
  useEffect(() => setTexto(valor), [valor]);
  const confirmar = () => {
    if (texto === valor) return;
    setTexto(valor); // si main lo ajusta o lo rechaza, se ve el valor vigente
    onConfirmar(texto);
  };
  return (
    <input
      {...props}
      value={texto}
      onChange={(e) => setTexto(e.target.value)}
      onBlur={confirmar}
      onKeyDown={(e) => {
        if (e.key === 'Enter') confirmar();
      }}
    />
  );
}
