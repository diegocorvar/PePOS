// Clientes, saldos de fiado (vista v_clientes_saldo) y abonos.
import { sql, transaccion, normalizarTexto } from '../connection';
import { nuevoId } from '../identidad';
import { ErrorNegocio, bool, textoONulo } from './comun';
import { formatoMoneda } from '../../../src/utils/format';
import type { Cliente, ClienteGuardarInput, MetodoAbono, MovimientoCuenta } from '../../../src/types/pos';

interface FilaCliente {
  id: number;
  nombre: string;
  telefono: string | null;
  direccion: string | null;
  limite_credito_centavos: number;
  saldo_centavos: number;
  ultimo_pago_en: string | null;
  activo: number;
}

const SELECT_CLIENTE = `
  SELECT c.id, c.nombre, c.telefono, c.direccion, c.limite_credito_centavos, c.activo,
         s.saldo_centavos, s.ultimo_pago_en
  FROM clientes c
  JOIN v_clientes_saldo s ON s.cliente_id = c.id`;

function aCliente(f: FilaCliente): Cliente {
  return {
    id: f.id,
    nombre: f.nombre,
    telefono: f.telefono,
    direccion: f.direccion,
    limiteCreditoCentavos: f.limite_credito_centavos,
    saldoCentavos: f.saldo_centavos,
    ultimoPagoEn: f.ultimo_pago_en,
    activo: bool(f.activo),
  };
}

export function obtenerCliente(id: number): Cliente {
  const f = sql(`${SELECT_CLIENTE} WHERE c.id = ?`).get(id) as FilaCliente | undefined;
  if (!f) throw new ErrorNegocio('Cliente no encontrado');
  return aCliente(f);
}

export function saldoCliente(id: number): { saldoCentavos: number; limiteCreditoCentavos: number } {
  const c = obtenerCliente(id);
  return { saldoCentavos: c.saldoCentavos, limiteCreditoCentavos: c.limiteCreditoCentavos };
}

export function buscarClientes(texto: string, limite = 100): Cliente[] {
  const palabras = normalizarTexto(texto.trim()).split(/\s+/).filter(Boolean).slice(0, 5);
  const where = palabras.map(() => `(normalizar(c.nombre) LIKE ? ESCAPE '\\' OR c.telefono LIKE ? ESCAPE '\\')`);
  const params = palabras.flatMap((p) => {
    const patron = `%${p.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    return [patron, patron];
  });
  const filas = sql(
    `${SELECT_CLIENTE}
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY c.activo DESC, c.nombre COLLATE NOCASE
     LIMIT ${Math.trunc(limite)}`,
  ).all(...params) as FilaCliente[];
  return filas.map(aCliente);
}

export function guardarCliente(input: ClienteGuardarInput): Cliente {
  const nombre = input.nombre.trim();
  if (nombre === '') throw new ErrorNegocio('El nombre del cliente es obligatorio');
  if (!Number.isSafeInteger(input.limiteCreditoCentavos) || input.limiteCreditoCentavos < 0) {
    throw new ErrorNegocio('Limite de credito invalido');
  }
  const valores = [nombre, textoONulo(input.telefono), textoONulo(input.direccion), input.limiteCreditoCentavos, input.activo ? 1 : 0];
  const id = transaccion(() => {
    if (input.id) {
      const r = sql(
        'UPDATE clientes SET nombre = ?, telefono = ?, direccion = ?, limite_credito_centavos = ?, activo = ? WHERE id = ?',
      ).run(...valores, input.id);
      if (r.changes === 0) throw new ErrorNegocio('Cliente no encontrado');
      return input.id;
    }
    const nuevo = nuevoId('clientes');
    sql(
      'INSERT INTO clientes (id, nombre, telefono, direccion, limite_credito_centavos, activo) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(nuevo, ...valores);
    return nuevo;
  });
  return obtenerCliente(id);
}

export function registrarAbono(
  clienteId: number,
  montoCentavos: number,
  metodo: MetodoAbono,
  notas: string,
  turnoId: number,
  usuarioId: number,
): Cliente {
  if (!Number.isSafeInteger(montoCentavos) || montoCentavos <= 0) throw new ErrorNegocio('Monto de abono invalido');
  if (!['efectivo', 'tarjeta', 'transferencia'].includes(metodo)) throw new ErrorNegocio('Metodo de abono invalido');
  transaccion(() => {
    const { saldoCentavos } = saldoCliente(clienteId);
    if (montoCentavos > saldoCentavos) {
      throw new ErrorNegocio(`El abono excede el saldo del cliente (${formatoMoneda(saldoCentavos)})`);
    }
    sql(
      `INSERT INTO abonos_clientes (id, cliente_id, turno_id, usuario_id, monto_centavos, metodo_pago, notas)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(nuevoId('abonos_clientes'), clienteId, turnoId, usuarioId, montoCentavos, metodo, textoONulo(notas));
  });
  return obtenerCliente(clienteId);
}

export function estadoCuenta(clienteId: number): MovimientoCuenta[] {
  const filas = sql(
    `SELECT fecha, monto_centavos, tipo, referencia FROM v_cliente_estado_cuenta
     WHERE cliente_id = ?
     ORDER BY fecha IS NOT NULL, fecha, referencia`,
  ).all(clienteId) as { fecha: string | null; monto_centavos: number; tipo: MovimientoCuenta['tipo']; referencia: string }[];
  return filas.map((f) => ({ fecha: f.fecha, montoCentavos: f.monto_centavos, tipo: f.tipo, referencia: f.referencia }));
}
