import { useCallback, useEffect, useState } from 'react';
import LoginPage from './pages/LoginPage';
import CajaPage from './pages/CajaPage';
import TurnoPage from './pages/TurnoPage';
import CatalogoPage from './pages/CatalogoPage';
import ClientesPage from './pages/ClientesPage';
import AjustesPage from './pages/AjustesPage';
import type { Sesion } from './types/pos';

type Pagina = 'caja' | 'turno' | 'catalogo' | 'clientes' | 'ajustes';

const PAGINAS: { clave: Pagina; titulo: string; permiso?: string }[] = [
  { clave: 'caja', titulo: 'Caja', permiso: 'ventas.cobrar' },
  { clave: 'turno', titulo: 'Turno' },
  { clave: 'catalogo', titulo: 'Catálogo', permiso: 'productos.ver' },
  { clave: 'clientes', titulo: 'Clientes', permiso: 'clientes.ver' },
  { clave: 'ajustes', titulo: 'Ajustes' },
];

export default function App() {
  const [sesion, setSesion] = useState<Sesion | null>(null);
  const [cargando, setCargando] = useState(true);
  const [pagina, setPagina] = useState<Pagina>('caja');

  const entrar = useCallback((s: Sesion) => {
    setSesion(s);
    setPagina(s.turno ? 'caja' : 'turno');
  }, []);

  const refrescar = useCallback(async () => {
    setSesion(await window.posAPI.auth.sesion());
  }, []);

  useEffect(() => {
    window.posAPI.auth
      .sesion()
      .then((s) => s && entrar(s))
      .finally(() => setCargando(false));
  }, [entrar]);

  const visibles = PAGINAS.filter((p) => !p.permiso || sesion?.permisos.includes(p.permiso));

  // Ctrl+1..5 cambia de pantalla
  useEffect(() => {
    const fn = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.shiftKey) return;
      const n = Number(e.key);
      if (n >= 1 && n <= visibles.length) {
        e.preventDefault();
        setPagina(visibles[n - 1].clave);
      }
    };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, [visibles]);

  if (cargando) return null;
  if (!sesion) return <LoginPage onEntrar={entrar} />;

  const salir = async () => {
    await window.posAPI.auth.logout();
    setSesion(null);
  };

  return (
    <div className="app">
      <header className="barra">
        <div className="marca">PePOS</div>
        <nav className="nav">
          {visibles.map((p, i) => (
            <button key={p.clave} className={pagina === p.clave ? 'activa' : undefined} tabIndex={-1} onClick={() => setPagina(p.clave)}>
              {p.titulo}
              <kbd>Ctrl+{i + 1}</kbd>
            </button>
          ))}
        </nav>
        <div className="barra-der">
          <span>{sesion.turno ? `Turno ${sesion.turno.id}` : 'Sin turno'}</span>
          <span>
            {sesion.usuario.nombreCompleto} · {sesion.usuario.rol}
          </span>
          <button className="btn" tabIndex={-1} onClick={() => void salir()}>
            Salir
          </button>
        </div>
      </header>
      <main className="pagina">
        {pagina === 'caja' && <CajaPage key={sesion.turno?.id ?? 0} sesion={sesion} onIrTurno={() => setPagina('turno')} />}
        {pagina === 'turno' && (
          <TurnoPage
            sesion={sesion}
            onSesion={(s) => {
              setSesion(s);
              setPagina('caja');
            }}
            onRefrescar={refrescar}
          />
        )}
        {pagina === 'catalogo' && <CatalogoPage sesion={sesion} />}
        {pagina === 'clientes' && <ClientesPage sesion={sesion} />}
        {pagina === 'ajustes' && <AjustesPage sesion={sesion} />}
      </main>
    </div>
  );
}
