import { CANAL } from '../../canales';
import { entero, manejar, objeto, texto } from './registro';
import { buscarClientes, estadoCuenta, guardarCliente, registrarAbono } from '../../db/repositories/clientes';
import { requierePermiso, requiereTurno } from '../session';
import type { MetodoAbono } from '../../../src/types/pos';

export function registrarClientes(): void {
  manejar(CANAL.clienteBuscar, (q: unknown) => {
    requierePermiso('clientes.ver');
    return buscarClientes(texto(q, 'Busqueda', 100));
  });

  manejar(CANAL.clienteGuardar, (input: unknown) => {
    requierePermiso('clientes.editar');
    const c = objeto<Record<string, unknown>>(input, 'Cliente');
    const opcional = (v: unknown, campo: string): string | null => (v === null || v === undefined ? null : texto(v, campo, 160));
    return guardarCliente({
      id: c.id === undefined || c.id === null ? undefined : entero(c.id, 'id'),
      nombre: texto(c.nombre, 'Nombre', 120),
      telefono: opcional(c.telefono, 'Telefono'),
      direccion: opcional(c.direccion, 'Direccion'),
      limiteCreditoCentavos: entero(c.limiteCreditoCentavos, 'Limite de credito'),
      activo: c.activo !== false,
    });
  });

  manejar(CANAL.clienteAbonar, (clienteId: unknown, monto: unknown, metodo: unknown, notas: unknown) => {
    const u = requierePermiso('clientes.abonar');
    const turno = requiereTurno();
    return registrarAbono(
      entero(clienteId, 'Cliente'),
      entero(monto, 'Monto'),
      texto(metodo, 'Metodo', 20) as MetodoAbono,
      texto(notas, 'Notas', 200),
      turno.id,
      u.id,
    );
  });

  manejar(CANAL.clienteEstadoCuenta, (clienteId: unknown) => {
    requierePermiso('clientes.ver');
    return estadoCuenta(entero(clienteId, 'Cliente'));
  });
}
