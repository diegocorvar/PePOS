-- =====================================================================
-- 0004_retencion_y_cron.sql  |  Retencion B-12m: detalle 12 meses, resumenes para siempre
--
-- Plan gratuito = 500 MB. El detalle (lineas, pagos, kardex, tickets) mas viejo que N meses se borra DESPUES de
-- comprobar que su dia ya esta consolidado en resumen_ventas_dia / resumen_producto_dia (que se llenan en la
-- misma transaccion que acepta el ticket o la devolucion). Catalogo, existencias, resumenes y turnos no se tocan.
--
-- La purga NO genera eventos: borra directo (sin _registrar), asi ninguna caja recibe "ticket borrado". Para que
-- una caja con cursor anterior a la purga no quede inconsistente, se guarda `seq_purgado_hasta`: sync_pull le
-- responde requiere_resincronizacion_catalogo = true. `horizonte_purga` impide que un reintento tardio vuelva a
-- sumar al resumen un dia que ya se purgo. `sync_maximos` conserva el mayor id borrado por terminal.
-- =====================================================================

create or replace function _purga_hwm(p_tabla text, p_ids bigint[]) returns void
language plpgsql as $$
begin
    execute format('insert into sync_maximos (terminal_id, tabla, maximo)
                    select (id >> 40)::integer, %L, max(id) from %I where id = any($1) and id >= 0 group by 1
                    on conflict (terminal_id, tabla) do update set maximo = greatest(sync_maximos.maximo, excluded.maximo)',
                   p_tabla, p_tabla) using p_ids;
end $$;

-- Borra los renglones de sync_log de las filas purgadas (sin crear ninguno) y devuelve el mayor servidor_seq quitado
create or replace function _purga_log(p_tabla text, p_ids bigint[]) returns bigint
language sql as $$
    with d as (delete from sync_log where tabla = p_tabla and fila_id = any(p_ids) returning servidor_seq)
    select coalesce(max(servidor_seq), 0) from d
$$;

create or replace function purgar_detalle_antiguo(p_meses integer default 12, p_lote integer default 2000,
                                                  p_max_lotes integer default 500) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
    v_corte     date;
    v_bloq      date[];
    v_ids       bigint[];
    v_n         integer;
    v_lotes     integer := 0;
    v_seq_max   bigint := 0;
    v_borr      jsonb := jsonb_build_object('tickets', 0, 'ticket_detalles', 0, 'ticket_pagos', 0, 'devoluciones', 0,
                                            'devolucion_detalles', 0, 'historial_inventario', 0);
    v_horizonte date;
    v_completo  boolean := true;
    v_sin_resumen jsonb;
begin
    if p_meses is null or p_meses < 1 then
        raise exception 'p_meses debe ser >= 1' using errcode = '22023';
    end if;
    p_lote := least(greatest(coalesce(p_lote, 2000), 100), 10000);
    v_corte := (timezone('utc', now()) - make_interval(months => p_meses))::date;

    -- Dias con detalle viejo cuyo resumen NO existe: no se purgan (nunca se borra lo que no esta resumido)
    select coalesce(array_agg(distinct d order by d), '{}') into v_bloq from (
        select cerrado_en::date as d from tickets t
        where t.estado = 'cerrado' and t.cerrado_en < v_corte
          and not exists (select 1 from resumen_ventas_dia r where r.fecha = t.cerrado_en::date)
        union all
        select cancelado_en::date from tickets t
        where t.estado = 'cancelado' and t.cancelado_en < v_corte
          and not exists (select 1 from resumen_ventas_dia r where r.fecha = t.cancelado_en::date)
        union all
        select creado_en::date from devoluciones v
        where v.creado_en < v_corte and not exists (select 1 from resumen_ventas_dia r where r.fecha = v.creado_en::date)
        union all
        select t.cerrado_en::date from tickets t join ticket_detalles d on d.ticket_id = t.id
        where t.estado = 'cerrado' and t.cerrado_en < v_corte
          and not exists (select 1 from resumen_producto_dia rp where rp.fecha = t.cerrado_en::date and rp.producto_id = d.producto_id)
    ) x;

    -- Tickets (con lineas, impuestos, componentes y pagos) en lotes chicos
    loop
        exit when v_lotes >= p_max_lotes;
        select array_agg(id) into v_ids from (
            select id from tickets
            where coalesce(cerrado_en, cancelado_en) < v_corte and coalesce(cerrado_en, cancelado_en)::date <> all (v_bloq)
            order by id limit p_lote) s;
        exit when v_ids is null;
        perform _purga_hwm('tickets', v_ids);
        perform _purga_hwm('ticket_detalles', array(select id from ticket_detalles where ticket_id = any (v_ids)));
        perform _purga_hwm('ticket_pagos', array(select id from ticket_pagos where ticket_id = any (v_ids)));
        delete from ticket_detalle_impuestos    where ticket_detalle_id in (select id from ticket_detalles where ticket_id = any (v_ids));
        delete from ticket_detalle_componentes  where ticket_detalle_id in (select id from ticket_detalles where ticket_id = any (v_ids));
        delete from ticket_detalles where ticket_id = any (v_ids);
        get diagnostics v_n = row_count;
        v_borr := jsonb_set(v_borr, '{ticket_detalles}', to_jsonb((v_borr ->> 'ticket_detalles')::int + v_n));
        delete from ticket_pagos where ticket_id = any (v_ids);
        get diagnostics v_n = row_count;
        v_borr := jsonb_set(v_borr, '{ticket_pagos}', to_jsonb((v_borr ->> 'ticket_pagos')::int + v_n));
        delete from tickets where id = any (v_ids);
        get diagnostics v_n = row_count;
        v_borr := jsonb_set(v_borr, '{tickets}', to_jsonb((v_borr ->> 'tickets')::int + v_n));
        v_seq_max := greatest(v_seq_max, _purga_log('tickets', v_ids));
        v_lotes := v_lotes + 1;
    end loop;

    -- Devoluciones
    loop
        exit when v_lotes >= p_max_lotes;
        select array_agg(id) into v_ids from (
            select id from devoluciones where creado_en < v_corte and creado_en::date <> all (v_bloq) order by id limit p_lote) s;
        exit when v_ids is null;
        perform _purga_hwm('devoluciones', v_ids);
        perform _purga_hwm('devolucion_detalles', array(select id from devolucion_detalles where devolucion_id = any (v_ids)));
        delete from devolucion_detalles where devolucion_id = any (v_ids);
        get diagnostics v_n = row_count;
        v_borr := jsonb_set(v_borr, '{devolucion_detalles}', to_jsonb((v_borr ->> 'devolucion_detalles')::int + v_n));
        delete from devoluciones where id = any (v_ids);
        get diagnostics v_n = row_count;
        v_borr := jsonb_set(v_borr, '{devoluciones}', to_jsonb((v_borr ->> 'devoluciones')::int + v_n));
        v_seq_max := greatest(v_seq_max, _purga_log('devoluciones', v_ids));
        v_lotes := v_lotes + 1;
    end loop;

    -- Kardex (la existencia vigente ya vive en `existencias`)
    loop
        exit when v_lotes >= p_max_lotes;
        select array_agg(id) into v_ids from (
            select id from historial_inventario where creado_en < v_corte order by id limit p_lote) s;
        exit when v_ids is null;
        perform _purga_hwm('historial_inventario', v_ids);
        delete from historial_inventario where id = any (v_ids);
        get diagnostics v_n = row_count;
        v_borr := jsonb_set(v_borr, '{historial_inventario}', to_jsonb((v_borr ->> 'historial_inventario')::int + v_n));
        v_seq_max := greatest(v_seq_max, _purga_log('historial_inventario', v_ids));
        v_lotes := v_lotes + 1;
    end loop;

    -- ¿Quedo algo por purgar? (si se agotaron los lotes de esta corrida, volver a llamar)
    v_completo := not exists (select 1 from tickets where coalesce(cerrado_en, cancelado_en) < v_corte
                                                    and coalesce(cerrado_en, cancelado_en)::date <> all (v_bloq))
              and not exists (select 1 from devoluciones where creado_en < v_corte and creado_en::date <> all (v_bloq))
              and not exists (select 1 from historial_inventario where creado_en < v_corte);

    delete from sync_conflictos where resuelto and creado_en < now() - interval '90 days';
    get diagnostics v_n = row_count;
    v_borr := v_borr || jsonb_build_object('sync_conflictos', v_n);

    -- Todo lo anterior a este dia ya esta purgado: no se aceptan reintentos tardios de esos dias
    v_horizonte := least(v_corte, coalesce((select min(x) from unnest(v_bloq) x), v_corte));
    v_sin_resumen := to_jsonb(v_bloq);
    update sync_mantenimiento set
        ultima_purga = now(),
        seq_purgado_hasta = greatest(seq_purgado_hasta, v_seq_max),
        horizonte_purga = greatest(coalesce(horizonte_purga, v_horizonte), v_horizonte),
        ultimo_resultado = jsonb_build_object('corte', v_corte, 'meses', p_meses, 'borrados', v_borr,
                                              'dias_sin_resumen_omitidos', v_sin_resumen, 'completo', v_completo)
    where id = 1;

    return (select ultimo_resultado from sync_mantenimiento where id = 1);
end $$;

-- Para el cron semanal: corre solo el primer domingo de cada mes (dia 1 a 7)
create or replace function purgar_detalle_si_corresponde() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
    if extract(day from timezone('utc', now())) > 7 then
        return jsonb_build_object('omitido', true, 'motivo', 'solo corre el primer domingo del mes');
    end if;
    return purgar_detalle_antiguo(12);
end $$;

-- Solo el administrador (service_role / postgres / pg_cron). Ninguna caja puede borrar historial.
revoke all on function _purga_hwm(text, bigint[]), _purga_log(text, bigint[]),
                       purgar_detalle_antiguo(integer, integer, integer), purgar_detalle_si_corresponde()
    from public, anon, authenticated;
grant execute on function purgar_detalle_antiguo(integer, integer, integer), purgar_detalle_si_corresponde() to service_role;

-- ---------------------------------------------------------------------
-- pg_cron: domingos 03:00 UTC (la funcion decide si es el primer domingo del mes). Si la extension no esta
-- disponible o no se puede activar desde aqui, queda el aviso con la instruccion manual y la migracion sigue.
-- ---------------------------------------------------------------------
do $$
begin
    if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
        begin
            create extension if not exists pg_cron;
            perform cron.schedule('pepos-purga-b12m', '0 3 * * 0', 'select public.purgar_detalle_si_corresponde()');
            raise notice 'pg_cron: tarea pepos-purga-b12m programada (domingos 03:00 UTC; corre el primer domingo del mes)';
        exception when others then
            raise notice 'No se pudo programar pg_cron (%). Activa la extension en Dashboard > Database > Extensions y ejecuta: select cron.schedule(''pepos-purga-b12m'', ''0 3 * * 0'', ''select public.purgar_detalle_si_corresponde()'');', sqlerrm;
        end;
    else
        raise notice 'pg_cron no esta disponible en este Postgres. Programa a mano (cron del sistema o el panel del proveedor): select public.purgar_detalle_si_corresponde();  una vez por semana, domingo 03:00. Mientras tanto se puede purgar con: select public.purgar_detalle_antiguo(12);';
    end if;
end $$;
