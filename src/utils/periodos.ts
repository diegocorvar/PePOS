// Fechas 'YYYY-MM-DD' (hora local) para filtros del Corte: periodos rapidos, intervalos y puntos de las graficas.
// Solo aritmetica de fechas: todo formato visible vive en format.ts.
import type { GranularidadReporte } from '../types/pos';
import { formatoFecha } from './format';

const dos = (n: number) => String(n).padStart(2, '0');

export function fechaISO(d: Date): string {
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
}

export function dateDeISO(iso: string): Date {
  const [a, m, d] = iso.split('-').map(Number);
  return new Date(a, m - 1, d);
}

export const hoyISO = (): string => fechaISO(new Date());

export function sumarDias(iso: string, dias: number): string {
  const d = dateDeISO(iso);
  d.setDate(d.getDate() + dias);
  return fechaISO(d);
}

export type PeriodoRapido = 'todos' | 'hoy' | '7dias' | 'mes' | 'anio';

export interface Rango {
  desde: string;
  hasta: string;
}

/** Rango de un periodo rapido ('todos' = sin limites). El mes y el anio abarcan el periodo completo. */
export function rangoPeriodo(periodo: PeriodoRapido, ahora: Date = new Date()): Rango {
  const hoy = fechaISO(ahora);
  switch (periodo) {
    case 'todos':
      return { desde: '', hasta: '' };
    case 'hoy':
      return { desde: hoy, hasta: hoy };
    case '7dias':
      return { desde: sumarDias(hoy, -6), hasta: hoy };
    case 'mes':
      return {
        desde: fechaISO(new Date(ahora.getFullYear(), ahora.getMonth(), 1)),
        hasta: fechaISO(new Date(ahora.getFullYear(), ahora.getMonth() + 1, 0)),
      };
    case 'anio':
      return { desde: `${ahora.getFullYear()}-01-01`, hasta: `${ahora.getFullYear()}-12-31` };
  }
}

const DIA_MS = 86_400_000;

export function diasEntre(desde: string, hasta: string): number {
  return Math.round((dateDeISO(hasta).getTime() - dateDeISO(desde).getTime()) / DIA_MS) + 1;
}

/** Un solo dia -> por hora; hasta ~2 meses -> por dia; mas -> por mes. */
export function granularidadPara(desde: string, hasta: string): GranularidadReporte {
  const dias = diasEntre(desde, hasta);
  if (dias <= 1) return 'hora';
  return dias <= 62 ? 'dia' : 'mes';
}

/** Todas las claves del intervalo (incluidas las vacias) en el mismo formato que devuelve el reporte. */
export function clavesIntervalo(desde: string, hasta: string, gran: GranularidadReporte): string[] {
  if (gran === 'hora') return Array.from({ length: 24 }, (_, h) => dos(h));
  if (gran === 'dia') {
    const n = diasEntre(desde, hasta);
    return Array.from({ length: n }, (_, i) => sumarDias(desde, i));
  }
  const claves: string[] = [];
  const fin = dateDeISO(hasta);
  for (let d = new Date(dateDeISO(desde).getFullYear(), dateDeISO(desde).getMonth(), 1); d <= fin; d.setMonth(d.getMonth() + 1)) {
    claves.push(`${d.getFullYear()}-${dos(d.getMonth() + 1)}`);
  }
  return claves;
}

const DIAS_SEMANA = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const MESES_CORTOS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

/** `eje`: rotulo bajo la barra; `titulo`: encabezado del tooltip. */
export function etiquetaClave(clave: string, gran: GranularidadReporte, compacta: boolean): { eje: string; titulo: string } {
  if (gran === 'hora') return { eje: compacta ? clave : `${clave}:00`, titulo: `${clave}:00 a ${clave}:59` };
  if (gran === 'dia') {
    const d = dateDeISO(clave);
    return {
      eje: compacta ? String(d.getDate()) : `${DIAS_SEMANA[d.getDay()]} ${d.getDate()}`,
      titulo: `${DIAS_SEMANA[d.getDay()]} ${formatoFecha(clave)}`,
    };
  }
  const [a, m] = clave.split('-').map(Number);
  return { eje: MESES_CORTOS[m - 1], titulo: `${MESES[m - 1]} ${a}` };
}
