import { useCallback, useEffect, useState } from 'react';
import { Boxes, Calculator, LogOut, Package, Settings, ShoppingCart, User, Users, type LucideIcon } from 'lucide-react';
import Icono from './components/Icono';
import LoginPage from './pages/LoginPage';
import CajaPage from './pages/CajaPage';
import TurnoPage from './pages/TurnoPage';
import ProductosPage from './pages/ProductosPage';
import ClientesPage from './pages/ClientesPage';
import InventarioPage from './pages/InventarioPage';
import AjustesPage from './pages/AjustesPage';
import Reloj from './components/Reloj';
import ControlesVentana from './components/ControlesVentana';
import SalirModal from './components/SalirModal';
import SyncIndicador from './components/SyncIndicador';
import BajoStockIndicador from './components/BajoStockIndicador';
import Toasts from './components/Toasts';
import { avisar, limpiarToasts } from './utils/toasts';
import RespaldoCierreOverlay from './components/RespaldoCierreOverlay';
import { fijarAtajoCajon, usarAtajos, type Manejador } from './utils/atajos';
import type { TeclaPePOS } from './utils/atajoCajon';
import { abrirCajonManual } from './utils/cajon';
import type { Sesion } from './types/pos';
import type { Pestana as PestanaAjustes } from './pages/AjustesPage';

type Pagina = 'caja' | 'clientes' | 'catalogo' | 'inventario' | 'turno' | 'ajustes';

interface Modulo {
  clave: Pagina;
  titulo: string;
  icono: LucideIcon;
  /** Atajo de teclado (mapa Eleventa) */
  atajo?: string;
  permiso?: string;
}

/** Pestanas de la barra superior, en el orden de Eleventa. */
const MODULOS: Modulo[] = [
  { clave: 'caja', titulo: 'Ventas', icono: ShoppingCart, atajo: 'F1', permiso: 'ventas.cobrar' },
  { clave: 'clientes', titulo: 'Clientes', icono: Users, atajo: 'F2', permiso: 'clientes.ver' },
  { clave: 'catalogo', titulo: 'Productos', icono: Package, atajo: 'F3', permiso: 'productos.ver' },
  { clave: 'inventario', titulo: 'Inventario', icono: Boxes, atajo: 'F4', permiso: 'productos.ver' },
  { clave: 'turno', titulo: 'Corte', icono: Calculator },
];

export default function App() {
  return (
    <>
      <Aplicacion />
      {/* Fuera de la aplicacion: cubre tambien el Login y cualquier modal */}
      <RespaldoCierreOverlay />
    </>
  );
}

function Aplicacion() {
  const [sesion, setSesion] = useState<Sesion | null>(null);
  const [cargando, setCargando] = useState(true);
  const [pagina, setPagina] = useState<Pagina>('caja');
  // Productos se monta la primera vez que se visita y luego permanece montada (conserva el borrador)
  const [catalogoVisitado, setCatalogoVisitado] = useState(false);
  const [borradorCatalogo, setBorradorCatalogo] = useState(false);
  const [saliendo, setSaliendo] = useState(false);
  const [pestanaAjustes, setPestanaAjustes] = useState<PestanaAjustes>('general');
  /** Clic en «Bajo stock»: F4 abre filtrado (un numero nuevo por clic; 0 = nada pendiente) */
  const [pedidoBajoStock, setPedidoBajoStock] = useState(0);

  const entrar = useCallback((s: Sesion) => {
    setSesion(s);
    setPagina(s.turno ? 'caja' : 'turno');
  }, []);

  useEffect(() => {
    if (pagina === 'catalogo') setCatalogoVisitado(true);
  }, [pagina]);

  const refrescar = useCallback(async () => {
    setSesion(await window.posAPI.auth.sesion());
  }, []);

  useEffect(() => {
    window.posAPI.auth
      .sesion()
      .then((s) => s && entrar(s))
      .finally(() => setCargando(false));
  }, [entrar]);

  // Corte compartido: otra caja del grupo cerro el corte y main reinicio el turno de esta (cierre sin conteo +
  // turno nuevo con fondo 0). Ventas se vuelve a montar con el turno nuevo (key = turno.id).
  const hayUsuario = sesion !== null;
  useEffect(() => {
    if (!hayUsuario) return;
    return window.posAPI.turnos.suscribirRotacion((e) => {
      if (e.estado !== 'rotada') return;
      void refrescar();
      avisar('info', `Turno reiniciado automáticamente: ${e.motivo ?? 'corte compartido'}.`, 'rotacion-turno');
    });
  }, [hayUsuario, refrescar]);

  const visibles = MODULOS.filter((m) => !m.permiso || sesion?.permisos.includes(m.permiso));
  const ir = (atajo: string) => {
    const destino = visibles.find((m) => m.atajo === atajo);
    if (!destino) return false;
    setPagina(destino.clave);
  };

  // Atajo configurable del cajon: se lee al iniciar sesion; Configuracion lo actualiza en vivo
  const usuarioId = sesion?.usuario.id;
  useEffect(() => {
    if (usuarioId === undefined) return;
    window.posAPI.caja
      .ajustesCajon()
      .then((a) => fijarAtajoCajon(a.atajo))
      .catch(() => undefined);
  }, [usuarioId]);

  // Los avisos son del modulo que los genero: al cambiar no deben encimarse con los de Ventas
  useEffect(() => limpiarToasts(), [pagina]);
  // Fuera de Ventas (que tiene sus propios avisos) el atajo del cajon avisa aqui
  usarAtajos(
    {
      Cajon: () => {
        void abrirCajonManual(sesion?.permisos.includes('caja.abrir_cajon') === true).then((a) => a && avisar(a.tipo, a.texto, 'cajon'));
      },
    },
    { nivel: 0, activo: !!sesion?.turno },
  );

  // F1-F4: navegacion entre modulos (nivel de aplicacion: los modales abiertos la bloquean)
  usarAtajos(
    {
      F1: () => ir('F1'),
      F2: () => ir('F2'),
      F3: () => ir('F3'),
      F4: () => ir('F4'),
    } satisfies Partial<Record<TeclaPePOS, Manejador>>,
    { nivel: 0, activo: sesion !== null },
  );

  if (cargando) return null;
  if (!sesion) return <LoginPage onEntrar={entrar} />;

  const salir = async () => {
    await window.posAPI.auth.logout();
    setSaliendo(false);
    setSesion(null);
    setCatalogoVisitado(false);
    setBorradorCatalogo(false);
  };

  return (
    <div className="app">
      <header className="barra">
        <div className="marca">PePOS</div>
        <nav className="nav" aria-label="Módulos">
          {visibles.map((m) => (
            <button
              key={m.clave}
              className={pagina === m.clave ? 'activa' : undefined}
              aria-current={pagina === m.clave ? 'page' : undefined}
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setPagina(m.clave)}
            >
              <Icono de={m.icono} />
              {m.atajo && <kbd>{m.atajo}</kbd>}
              {m.titulo}
              {m.clave === 'catalogo' && borradorCatalogo && pagina !== 'catalogo' && (
                <span className="punto-borrador" role="img" aria-label="Edición pendiente por guardar" title="Producto con cambios sin guardar" />
              )}
            </button>
          ))}
        </nav>
        <div className="barra-der">
          {sesion.permisos.includes('productos.ver') && (
            <BajoStockIndicador
              onAbrir={() => {
                setPedidoBajoStock((n) => n + 1);
                setPagina('inventario');
              }}
            />
          )}
          <SyncIndicador
            puedeConfigurar={sesion.permisos.includes('config.editar')}
            onAbrir={() => {
              setPestanaAjustes(sesion.permisos.includes('config.editar') ? 'sincronizacion' : 'general');
              setPagina('ajustes');
            }}
          />
          <button
            className={`btn btn-barra btn-config${pagina === 'ajustes' ? ' activa' : ''}`}
            tabIndex={-1}
            title="Configuración"
            aria-label="Configuración"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setPestanaAjustes('general');
              setPagina('ajustes');
            }}
          >
            <Icono de={Settings} />
            <span className="texto-config">Configuración</span>
          </button>
          <span className="cajero" title={`Le atiende: ${sesion.usuario.nombreCompleto}`}>
            <Icono de={User} />
            <span className="tenue etiqueta-cajero">Le atiende:</span>
            <strong>{sesion.usuario.nombreCompleto}</strong>
          </span>
          <span
            className={`estado-caja ${sesion.turno ? 'abierta' : 'cerrada'}`}
            title={`${sesion.caja.nombre} · ${sesion.turno ? `Turno ${sesion.turno.id}` : 'Sin turno'}`}
          >
            <span className="punto" aria-hidden="true" />
            <span className="nombre-caja">{sesion.caja.nombre} ·</span>
            {sesion.turno ? `Turno ${sesion.turno.id}` : 'Sin turno'}
          </span>
          <Reloj />
          <ControlesVentana />
          <button
            className="btn btn-barra"
            tabIndex={-1}
            title="Salir"
            aria-label="Salir"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSaliendo(true)}
          >
            <Icono de={LogOut} />
            <span className="texto-salir">Salir</span>
          </button>
        </div>
      </header>
      <main className="pagina">
        {/* Ventas permanece montada: conserva el ticket, la seleccion y los modales al cambiar de modulo */}
        <CajaPage key={sesion.turno?.id ?? 0} sesion={sesion} activa={pagina === 'caja'} onIrTurno={() => setPagina('turno')} />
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
        {/* Productos tambien permanece montada: el borrador sin guardar sobrevive al cambio de modulo */}
        {(catalogoVisitado || pagina === 'catalogo') && sesion.permisos.includes('productos.ver') && (
          <ProductosPage sesion={sesion} activa={pagina === 'catalogo'} onBorrador={setBorradorCatalogo} />
        )}
        {pagina === 'clientes' && <ClientesPage sesion={sesion} />}
        {pagina === 'inventario' && (
          <InventarioPage sesion={sesion} pedidoBajoStock={pedidoBajoStock} onPedidoAtendido={() => setPedidoBajoStock(0)} />
        )}
        {pagina === 'ajustes' && <AjustesPage key={pestanaAjustes} sesion={sesion} pestanaInicial={pestanaAjustes} />}
      </main>
      <Toasts />
      {saliendo && <SalirModal onCerrarSesion={() => void salir()} onCancelar={() => setSaliendo(false)} />}
    </div>
  );
}
