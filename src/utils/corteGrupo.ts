// =====================================================================
// Corte compartido entre cajas ("Seguir el corte de Caja A"). Logica pura: sin base de datos ni DOM.
//
// Configuracion: cada terminal guarda SOLO su propia relacion en el ajuste sincronizado
// `negocio_corte_terminal_<T>` (ninguna otra caja escribe esa clave, asi dos cajas sin red nunca se pisan):
//   { lider: 0 | null, desde, ancla, historial: [{ lider, desde, ancla, hasta }] }
//   lider    terminal cuyo corte se sigue (null = corte propio)
//   desde    cuando empezo a seguirlo (mismo formato que turnos_caja.cerrado_en: 'YYYY-MM-DD HH:MM:SS')
//   ancla    ultimo cierre de turno de ESTA caja antes de unirse: lo vendido despues entra al grupo
//   hasta    (solo historial) cuando dejo de seguirlo: lo vendido hasta ahi es del grupo, lo de despues es propio
//
// Reglas (todas las cajas calculan lo mismo con los mismos datos):
//   * Grupo de L = L + las cajas que lo siguen. Sin cadenas: un vinculo solo vale si el lider no sigue a nadie.
//   * Cortes del grupo = turnos cerrados con efectivo contado de cualquier caja que pertenecia al grupo al cortar.
//   * Periodo k = (corte[k-1], corte[k]] por (cerrado_en, id); cada caja usa su propio limite izquierdo:
//     su ultimo corte, la ancla al unirse o el ultimo corte del grupo, el que sea mas reciente.
//   * Sin vinculos ni seguidores, la caja opera exactamente como antes (corte = su turno).
// =====================================================================

export const PREFIJO_CLAVE_CORTE = 'negocio_corte_terminal_';
export const CLAVE_ETIQUETAS_CAJA = 'negocio_etiquetas_caja';

const FECHA_HORA = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

export interface VinculoCorte {
  lider: number;
  desde: string;
  ancla: string | null;
  /** null = vinculo vigente */
  hasta: string | null;
}

export interface ConfigCorteTerminal {
  lider: number | null;
  desde: string | null;
  ancla: string | null;
  historial: VinculoCorte[];
}

export type MapaConfigCorte = ReadonlyMap<number, ConfigCorteTerminal>;

export const CONFIG_CORTE_PROPIO: ConfigCorteTerminal = { lider: null, desde: null, ancla: null, historial: [] };

const esFecha = (v: unknown): v is string => typeof v === 'string' && FECHA_HORA.test(v);
const esTerminal = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 8191;

/** Terminal de una clave `negocio_corte_terminal_<T>` (null si la clave no es de este tipo). */
export function terminalDeClaveCorte(clave: string): number | null {
  if (!clave.startsWith(PREFIJO_CLAVE_CORTE)) return null;
  const n = Number(clave.slice(PREFIJO_CLAVE_CORTE.length));
  return esTerminal(n) ? n : null;
}

export const claveCorteDe = (terminal: number): string => `${PREFIJO_CLAVE_CORTE}${terminal}`;

/** Lee el JSON guardado; lo que no cuadre se descarta (una clave danada deja a la caja en corte propio). */
export function leerConfigCorte(texto: string | null | undefined): ConfigCorteTerminal {
  if (!texto) return { ...CONFIG_CORTE_PROPIO, historial: [] };
  let o: Record<string, unknown>;
  try {
    const crudo = JSON.parse(texto) as unknown;
    if (typeof crudo !== 'object' || crudo === null || Array.isArray(crudo)) return { ...CONFIG_CORTE_PROPIO, historial: [] };
    o = crudo as Record<string, unknown>;
  } catch {
    return { ...CONFIG_CORTE_PROPIO, historial: [] };
  }
  const historial: VinculoCorte[] = [];
  for (const h of Array.isArray(o.historial) ? o.historial : []) {
    const v = h as Record<string, unknown>;
    if (!esTerminal(v.lider) || !esFecha(v.desde) || !esFecha(v.hasta) || v.hasta < v.desde) continue;
    historial.push({ lider: v.lider, desde: v.desde, ancla: esFecha(v.ancla) ? v.ancla : null, hasta: v.hasta });
  }
  const lider = esTerminal(o.lider) && esFecha(o.desde) ? o.lider : null;
  return {
    lider,
    desde: lider !== null ? (o.desde as string) : esFecha(o.desde) ? o.desde : null,
    ancla: lider !== null && esFecha(o.ancla) ? o.ancla : null,
    historial,
  };
}

export function escribirConfigCorte(c: ConfigCorteTerminal): string {
  return JSON.stringify({ lider: c.lider, desde: c.desde, ancla: c.ancla, historial: c.historial });
}

/** 0 -> A, 1 -> B ... 25 -> Z; despues `T26`. */
export function etiquetaPorDefecto(terminal: number): string {
  return terminal >= 0 && terminal < 26 ? String.fromCharCode(65 + terminal) : `T${terminal}`;
}

export function leerEtiquetas(texto: string | null | undefined): Record<string, string> {
  if (!texto) return {};
  try {
    const o = JSON.parse(texto) as unknown;
    if (typeof o !== 'object' || o === null || Array.isArray(o)) return {};
    const r: Record<string, string> = {};
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      if (esTerminal(Number(k)) && typeof v === 'string' && /^[A-Za-z0-9]{1,3}$/.test(v)) r[k] = v;
    }
    return r;
  } catch {
    return {};
  }
}

/** Etiqueta visible de una caja: la del mapa sincronizado o la letra de su terminal (nunca `cajas.nombre`). */
export function etiquetaCaja(terminal: number, mapa: Readonly<Record<string, string>>): string {
  return mapa[String(terminal)] ?? etiquetaPorDefecto(terminal);
}

/** El vinculo vigente de T solo vale si su lider no sigue a nadie (sin cadenas ni ciclos). */
export function vinculoVigente(cfg: MapaConfigCorte, terminal: number): VinculoCorte | null {
  const c = cfg.get(terminal);
  if (!c || c.lider === null || c.desde === null || c.lider === terminal) return null;
  if ((cfg.get(c.lider)?.lider ?? null) !== null) return null;
  return { lider: c.lider, desde: c.desde, ancla: c.ancla, hasta: null };
}

/** Lider de T ahora mismo (T si lleva corte propio). */
export function liderActual(cfg: MapaConfigCorte, terminal: number): number {
  return vinculoVigente(cfg, terminal)?.lider ?? terminal;
}

/** Terminales que siguen hoy (con vinculo vigente) a `lider`. */
export function seguidoresDe(cfg: MapaConfigCorte, lider: number): number[] {
  const r: number[] = [];
  for (const t of cfg.keys()) if (t !== lider && vinculoVigente(cfg, t)?.lider === lider) r.push(t);
  return r.sort((a, b) => a - b);
}

/** Por que `terminal` no puede seguir el corte de `lider` (null = si puede). */
export function motivoNoPuedeSeguir(cfg: MapaConfigCorte, terminal: number, lider: number): string | null {
  if (lider === terminal) return 'Una caja no puede seguirse a sí misma.';
  if ((cfg.get(lider)?.lider ?? null) !== null) return 'Esa caja ya sigue el corte de otra.';
  if (seguidoresDe(cfg, terminal).length > 0) return 'Otras cajas siguen el corte de esta; primero deben volver a corte propio.';
  return null;
}

// ---------------------------------------------------------------------
// Periodos del grupo
// ---------------------------------------------------------------------
export interface TurnoCorte {
  id: number;
  terminal: number;
  abiertoEn: string;
  cerradoEn: string | null;
  contadoCentavos: number | null;
  fondoCentavos: number;
}

/** Limite de un periodo. `id` desempata cortes del mismo segundo (0 = ancla o salida de un grupo). */
export interface Frontera {
  t: string;
  id: number;
}

/** Tramo de tiempo de una caja que cuenta en un periodo: (desde, hasta]. null = sin limite. */
export interface Segmento {
  terminal: number;
  desde: string | null;
  hasta: string | null;
}

export const compararFrontera = (a: Frontera, b: Frontera): number => (a.t < b.t ? -1 : a.t > b.t ? 1 : a.id - b.id);

const ventanasHistoricas = (cfg: MapaConfigCorte, t: number): VinculoCorte[] => cfg.get(t)?.historial ?? [];

/**
 * Calculo de periodos de corte compartido sobre los turnos conocidos por esta PC. Todas las cajas que tengan los
 * mismos turnos y la misma configuracion obtienen exactamente los mismos periodos.
 */
export class CalculoGrupos {
  /** Cortes reales (con efectivo contado) en orden (cerrado_en, id) */
  readonly cortes: TurnoCorte[];
  private readonly porTerminal = new Map<number, TurnoCorte[]>();
  private readonly cacheFronteras = new Map<number, Frontera[]>();
  private readonly cacheVentanas = new Map<number, VinculoCorte[]>();

  constructor(
    readonly cfg: MapaConfigCorte,
    readonly turnos: readonly TurnoCorte[],
  ) {
    this.cortes = turnos
      .filter((t) => t.cerradoEn !== null && t.contadoCentavos !== null)
      .sort((a, b) => compararFrontera({ t: a.cerradoEn!, id: a.id }, { t: b.cerradoEn!, id: b.id }));
    for (const t of turnos) {
      const lista = this.porTerminal.get(t.terminal);
      if (lista) lista.push(t);
      else this.porTerminal.set(t.terminal, [t]);
    }
  }

  turnosDe(terminal: number): readonly TurnoCorte[] {
    return this.porTerminal.get(terminal) ?? [];
  }

  /** Vinculos de T a lo largo del tiempo (historial + el vigente, si vale). */
  ventanas(terminal: number): VinculoCorte[] {
    let v = this.cacheVentanas.get(terminal);
    if (!v) {
      v = [...ventanasHistoricas(this.cfg, terminal)];
      const vigente = vinculoVigente(this.cfg, terminal);
      if (vigente) v.push(vigente);
      this.cacheVentanas.set(terminal, v);
    }
    return v;
  }

  /** ¿La terminal participo alguna vez en un grupo (como seguidora o como lider)? */
  participa(terminal: number): boolean {
    if (this.ventanas(terminal).length > 0) return true;
    for (const t of this.cfg.keys()) if (t !== terminal && this.ventanas(t).some((w) => w.lider === terminal)) return true;
    return false;
  }

  /** Lider de T en un momento (para cortes: el vinculo cuenta de `desde` a `hasta`, ambos incluidos). null = ahora. */
  liderEn(terminal: number, momento: string | null): number {
    for (const w of this.ventanas(terminal)) {
      if (momento === null ? w.hasta === null : w.desde <= momento && (w.hasta === null || momento <= w.hasta)) return w.lider;
    }
    return terminal;
  }

  /** Primer momento en que T participo en un grupo (antes de eso, sus cierres son cortes de la caja tal cual). */
  inicioParticipacion(terminal: number): string | null {
    let min: string | null = null;
    const tomar = (v: string | null) => {
      if (v !== null && (min === null || v < min)) min = v;
    };
    for (const w of this.ventanas(terminal)) tomar(w.ancla ?? w.desde);
    for (const t of this.cfg.keys()) if (t !== terminal) for (const w of this.ventanas(t)) if (w.lider === terminal) tomar(w.desde);
    return min;
  }

  /** Limites que cierran un periodo para T: sus cortes, los del grupo al que pertenecia, anclas y salidas. */
  fronteras(terminal: number): Frontera[] {
    let f = this.cacheFronteras.get(terminal);
    if (f) return f;
    f = [];
    for (const c of this.cortes) {
      if (c.terminal === terminal || this.liderEn(c.terminal, c.cerradoEn) === this.liderEn(terminal, c.cerradoEn)) {
        f.push({ t: c.cerradoEn!, id: c.id });
      }
    }
    for (const w of this.ventanas(terminal)) {
      if (w.ancla) f.push({ t: w.ancla, id: 0 });
      if (w.hasta) f.push({ t: w.hasta, id: 0 });
    }
    // Antes de participar en un grupo, cualquier cierre (tambien historicos sin conteo) termina un periodo de la caja
    const inicio = this.inicioParticipacion(terminal);
    if (inicio !== null) {
      let previo: TurnoCorte | null = null;
      for (const t of this.turnosDe(terminal)) {
        if (t.cerradoEn !== null && t.cerradoEn <= inicio && (!previo || compararFrontera({ t: t.cerradoEn, id: t.id }, { t: previo.cerradoEn!, id: previo.id }) > 0)) previo = t;
      }
      if (previo) f.push({ t: previo.cerradoEn!, id: previo.id });
    }
    f.sort(compararFrontera);
    this.cacheFronteras.set(terminal, f);
    return f;
  }

  /** Ultimo limite de T antes de `fin` (estrictamente). null = sin limite. */
  izquierda(terminal: number, fin: Frontera | null): Frontera | null {
    let r: Frontera | null = null;
    for (const f of this.fronteras(terminal)) {
      if (fin && compararFrontera(f, fin) >= 0) break;
      r = f;
    }
    return r;
  }

  /** Tramos de cada caja del grupo de `lider` en el periodo que termina en `fin` (null = periodo abierto). */
  periodo(lider: number, fin: Frontera | null): Segmento[] {
    const hasta = fin?.t ?? null;
    const segmentos: Segmento[] = [{ terminal: lider, desde: this.izquierda(lider, fin)?.t ?? null, hasta }];
    const miembros = new Set<number>();
    for (const t of this.cfg.keys()) if (t !== lider && this.ventanas(t).some((w) => w.lider === lider)) miembros.add(t);
    for (const t of [...miembros].sort((a, b) => a - b)) {
      for (const w of this.ventanas(t)) {
        if (w.lider !== lider) continue;
        if (hasta !== null && w.desde > hasta) continue; // se unio despues de este corte
        // Una caja que ya salio: su limite se busca antes de su salida (la salida es limite de SU corte propio)...
        const finVentana = w.hasta !== null && (fin === null || w.hasta < fin.t) ? { t: w.hasta, id: 0 } : fin;
        let izq = this.izquierda(t, finVentana)?.t ?? null;
        // ...y los cortes del grupo posteriores a su salida ya contaron lo que vendio mientras era del grupo
        if (w.hasta !== null) {
          for (const c of this.cortes) {
            if (fin && compararFrontera({ t: c.cerradoEn!, id: c.id }, fin) >= 0) break;
            if (c.cerradoEn! >= w.hasta && this.liderEn(c.terminal, c.cerradoEn) === lider) izq = mayor(izq, c.cerradoEn);
          }
        }
        const desde = mayor(izq, w.ancla);
        const tope = menor(hasta, w.hasta);
        if (desde !== null && tope !== null && desde >= tope) continue;
        segmentos.push({ terminal: t, desde, hasta: tope });
      }
    }
    return segmentos;
  }

  /** El periodo se calcula igual que siempre (por turno): una sola caja y su turno empezo despues del limite. */
  esTrivial(segmentos: Segmento[], terminal: number, abiertoEn: string): boolean {
    return segmentos.length === 1 && segmentos[0].terminal === terminal && (segmentos[0].desde === null || abiertoEn >= segmentos[0].desde);
  }

  /** Turnos de una caja que se cruzan con su tramo. */
  turnosDelSegmento(s: Segmento): TurnoCorte[] {
    return this.turnosDe(s.terminal).filter(
      (t) => (s.hasta === null || t.abiertoEn <= s.hasta) && (s.desde === null || t.cerradoEn === null || t.cerradoEn > s.desde),
    );
  }

  /**
   * Fondo del periodo: el primer turno con fondo abierto despues del corte anterior del grupo, por (abierto_en, id).
   * Otro fondo en el mismo periodo (dos cajas sin red) se ignora y se avisa. Una caja que se unio con su turno ya
   * abierto (antes del corte anterior) aporta su fondo: es efectivo que entra al cajon compartido.
   */
  fondos(segmentos: Segmento[], inicioGrupo: string | null): { contados: TurnoCorte[]; duplicados: TurnoCorte[] } {
    const contados: TurnoCorte[] = [];
    const posteriores: TurnoCorte[] = [];
    for (const s of segmentos) {
      for (const t of this.turnosDe(s.terminal)) {
        if (t.fondoCentavos <= 0) continue;
        if (s.desde !== null && t.abiertoEn <= s.desde) continue;
        if (s.hasta !== null && t.abiertoEn > s.hasta) continue;
        if (inicioGrupo !== null && t.abiertoEn <= inicioGrupo) contados.push(t);
        else posteriores.push(t);
      }
    }
    posteriores.sort((a, b) => compararFrontera({ t: a.abiertoEn, id: a.id }, { t: b.abiertoEn, id: b.id }));
    return { contados: [...contados, ...posteriores.slice(0, 1)], duplicados: posteriores.slice(1) };
  }

  /** Cortes del grupo hechos por OTRA caja despues de `momento`: motivo para rotar el turno propio. */
  cortesAjenosDespues(terminal: number, momento: string): TurnoCorte[] {
    const lider = this.liderEn(terminal, null);
    return this.cortes.filter(
      (c) =>
        c.terminal !== terminal &&
        c.cerradoEn! > momento &&
        this.liderEn(c.terminal, c.cerradoEn) === lider &&
        this.liderEn(terminal, c.cerradoEn) === lider,
    );
  }
}

const mayor = (a: string | null, b: string | null): string | null => (a === null ? b : b === null ? a : a > b ? a : b);
const menor = (a: string | null, b: string | null): string | null => (a === null ? b : b === null ? a : a < b ? a : b);

/** ¿El instante `t` cae dentro del tramo (desde, hasta]? */
export function dentroDe(s: Pick<Segmento, 'desde' | 'hasta'>, t: string): boolean {
  return (s.desde === null || t > s.desde) && (s.hasta === null || t <= s.hasta);
}
