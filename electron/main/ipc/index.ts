import { configurarOrigen } from './registro';
import { registrarAuth } from './auth';
import { registrarTurnos } from './turnos';
import { registrarProductos } from './productos';
import { registrarTickets } from './tickets';
import { registrarClientes } from './clientes';
import { registrarCaja } from './caja';
import { registrarProveedores } from './proveedores';
import { registrarCatalogos } from './catalogos';
import { registrarPromociones } from './promociones';
import { registrarAnalitica } from './analitica';
import { registrarVentana } from './ventana';
import { registrarRespaldos } from './respaldos';
import { registrarSync } from './sync';

export function registrarIpc(origenPermitido: (url: string) => boolean): void {
  configurarOrigen(origenPermitido);
  registrarAuth();
  registrarTurnos();
  registrarProductos();
  registrarTickets();
  registrarClientes();
  registrarCaja();
  registrarProveedores();
  registrarCatalogos();
  registrarPromociones();
  registrarAnalitica();
  registrarVentana();
  registrarRespaldos();
  registrarSync();
}
