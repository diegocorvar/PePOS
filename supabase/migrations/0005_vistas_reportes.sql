-- =====================================================================
-- 0005_vistas_reportes.sql  |  Vistas ligeras para la futura app web movil (solo lectura)
--
-- Acceso: las vistas se ejecutan con los permisos de su dueno (las tablas siguen cerradas por RLS) y cada una
-- filtra con jwt_es_web(): solo un usuario con app_metadata.rol_web = 'dueno' | 'admin' (o service_role) ve filas.
-- Un JWT de caja (terminal_id) o un usuario sin rol_web recibe 0 filas. anon no tiene ni SELECT.
-- Ninguna vista expone password_hash ni otras columnas de `usuarios`.
--
-- Alcance temporal: los resumenes (v_web_ventas_dia, v_web_rotacion_productos) cubren TODA la historia; las vistas
-- que leen detalle (por hora, cortes) cubren la ventana de retencion B-12m (el detalle mas viejo se purga).
-- =====================================================================

-- Ventas por dia / caja / serie (permanente)
create or replace view v_web_ventas_dia as
select r.fecha, r.caja_id, c.nombre as caja, r.serie, r.num_tickets, r.num_cancelados,
       r.total_centavos, r.descuentos_centavos, r.devoluciones_centavos,
       r.total_centavos - r.devoluciones_centavos as neto_centavos,
       r.efectivo_centavos, r.tarjeta_centavos, r.transferencia_centavos, r.credito_centavos, r.vales_centavos
from resumen_ventas_dia r
left join cajas c on c.id = r.caja_id
where jwt_es_web();

-- Ventas por hora del dia (hora local de la tienda) y caja; detalle de la ventana de retencion
create or replace view v_web_ventas_hora as
select t.cerrado_en::date as fecha, extract(hour from t.cerrado_en)::integer as hora, tc.caja_id,
       count(*)::integer as num_tickets, sum(tt.total_centavos)::bigint as total_centavos
from tickets t
join lateral (select coalesce(sum(d.total_centavos), 0) as total_centavos from v_detalle_totales d where d.ticket_id = t.id) tt on true
left join turnos_caja tc on tc.id = t.turno_id
where t.estado = 'cerrado' and jwt_es_web()
group by 1, 2, 3;

-- Cortes consolidados de todas las cajas (port de v_turno_resumen); solo turnos con detalle vigente
create or replace view v_web_cortes as
select t.id as turno_id, t.caja_id, c.nombre as caja, t.estado, t.abierto_en, t.cerrado_en,
       t.fondo_inicial_centavos, v.ventas_efectivo_centavos, v.ventas_tarjeta_centavos, v.ventas_transferencia_centavos,
       v.ventas_vales_centavos, v.ventas_credito_centavos, v.abonos_efectivo_centavos, v.entradas_centavos,
       v.salidas_centavos, v.devoluciones_efectivo_centavos,
       t.fondo_inicial_centavos + v.ventas_efectivo_centavos + v.abonos_efectivo_centavos + v.entradas_centavos
         - v.salidas_centavos - v.devoluciones_efectivo_centavos as efectivo_esperado_centavos,
       t.efectivo_contado_centavos,
       t.efectivo_contado_centavos - (t.fondo_inicial_centavos + v.ventas_efectivo_centavos + v.abonos_efectivo_centavos
         + v.entradas_centavos - v.salidas_centavos - v.devoluciones_efectivo_centavos) as diferencia_centavos
from turnos_caja t
left join cajas c on c.id = t.caja_id
cross join lateral (
    select
        coalesce((select sum(p.monto_centavos) from ticket_pagos p join tickets k on k.id = p.ticket_id
                  where k.turno_id = t.id and k.estado = 'cerrado' and p.metodo = 'efectivo'), 0)::bigint      as ventas_efectivo_centavos,
        coalesce((select sum(p.monto_centavos) from ticket_pagos p join tickets k on k.id = p.ticket_id
                  where k.turno_id = t.id and k.estado = 'cerrado' and p.metodo = 'tarjeta'), 0)::bigint       as ventas_tarjeta_centavos,
        coalesce((select sum(p.monto_centavos) from ticket_pagos p join tickets k on k.id = p.ticket_id
                  where k.turno_id = t.id and k.estado = 'cerrado' and p.metodo = 'transferencia'), 0)::bigint as ventas_transferencia_centavos,
        coalesce((select sum(p.monto_centavos) from ticket_pagos p join tickets k on k.id = p.ticket_id
                  where k.turno_id = t.id and k.estado = 'cerrado' and p.metodo = 'vales'), 0)::bigint         as ventas_vales_centavos,
        coalesce((select sum(p.monto_centavos) from ticket_pagos p join tickets k on k.id = p.ticket_id
                  where k.turno_id = t.id and k.estado = 'cerrado' and p.metodo = 'credito'), 0)::bigint       as ventas_credito_centavos,
        coalesce((select sum(a.monto_centavos) from abonos_clientes a
                  where a.turno_id = t.id and a.metodo_pago = 'efectivo'), 0)::bigint                          as abonos_efectivo_centavos,
        coalesce((select sum(m.monto_centavos) from movimientos_caja m where m.turno_id = t.id and m.tipo = 'entrada'), 0)::bigint as entradas_centavos,
        coalesce((select sum(m.monto_centavos) from movimientos_caja m
                  where m.turno_id = t.id and m.tipo in ('salida', 'pago_proveedor')), 0)::bigint              as salidas_centavos,
        coalesce((select sum(dd.monto_reembolso_centavos) from devoluciones dv
                  join devolucion_detalles dd on dd.devolucion_id = dv.id
                  where dv.turno_id = t.id and dv.metodo_reembolso = 'efectivo'), 0)::bigint                   as devoluciones_efectivo_centavos
) v
where jwt_es_web()
  and t.abierto_en >= coalesce((select horizonte_purga from sync_mantenimiento where id = 1), '-infinity'::date);

-- Productos activos con existencia en o bajo su minimo
create or replace view v_web_stock_bajo as
select p.id as producto_id,
       trim(coalesce(m.nombre || ' ', '') || f.nombre || coalesce(' ' || p.presentacion, '') || coalesce(' · ' || p.sabor, '')) as nombre_completo,
       dep.nombre as departamento,
       coalesce(e.cantidad, 0) as existencia, p.inventario_minimo, p.inventario_maximo,
       greatest(p.inventario_maximo - coalesce(e.cantidad, 0), 0) as sugerido_reponer
from productos p
join productos_familia f on f.id = p.familia_id
left join marcas m on m.id = f.marca_id
left join departamentos dep on dep.id = f.departamento_id
left join existencias e on e.producto_id = p.id
where jwt_es_web() and f.controla_inventario and p.activo and f.activo and not p.eliminado and not f.eliminado
  and p.inventario_minimo > 0 and coalesce(e.cantidad, 0) <= p.inventario_minimo;

-- Rotacion: ventas de los ultimos 30 dias (resumen permanente) frente a la existencia vigente
create or replace view v_web_rotacion_productos as
select p.id as producto_id,
       trim(coalesce(m.nombre || ' ', '') || f.nombre || coalesce(' ' || p.presentacion, '') || coalesce(' · ' || p.sabor, '')) as nombre_completo,
       v.cantidad_30d, v.importe_30d_centavos, v.costo_30d_centavos,
       v.importe_30d_centavos - v.costo_30d_centavos as ganancia_30d_centavos,
       e.cantidad as existencia,
       case when v.cantidad_30d > 0 and e.cantidad is not null then round(e.cantidad / (v.cantidad_30d / 30.0), 1) end as dias_de_inventario
from (select rp.producto_id, sum(rp.cantidad) as cantidad_30d, sum(rp.importe_centavos)::bigint as importe_30d_centavos,
             sum(rp.costo_centavos)::bigint as costo_30d_centavos
      from resumen_producto_dia rp
      where rp.fecha >= (timezone('utc', now()))::date - 30
      group by rp.producto_id) v
join productos p on p.id = v.producto_id
join productos_familia f on f.id = p.familia_id
left join marcas m on m.id = f.marca_id
left join existencias e on e.producto_id = p.id
where jwt_es_web();

grant select on v_web_ventas_dia, v_web_ventas_hora, v_web_cortes, v_web_stock_bajo, v_web_rotacion_productos
    to authenticated, service_role;

-- PostgREST recarga su cache de esquema (nuevas funciones y vistas)
notify pgrst, 'reload schema';
