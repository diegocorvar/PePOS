import { forwardRef, type InputHTMLAttributes, type KeyboardEvent } from 'react';
import { corregirDecimalNumpad } from '../utils/ui';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & {
  valor: string;
  onValor: (valor: string) => void;
};

/**
 * Input de importes/cantidades. Corrige la tecla decimal del teclado numerico
 * (con locale de Espana escribe ',') y solo admite digitos y separadores.
 */
const CampoNumero = forwardRef<HTMLInputElement, Props>(function CampoNumero({ valor, onValor, onKeyDown, ...resto }, ref) {
  return (
    <input
      {...resto}
      ref={ref}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      value={valor}
      onChange={(e) => onValor(e.target.value.replace(/[^\d.,]/g, ''))}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        corregirDecimalNumpad(e, onValor);
        onKeyDown?.(e);
      }}
    />
  );
});

export default CampoNumero;
