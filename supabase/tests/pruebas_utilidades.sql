-- =====================================================================
-- pruebas_utilidades.sql  |  SOLO para pepos-staging (o la BD local de pruebas). NO es una migracion.
--
-- Define pruebas_limpiar(): borra lo que dejaron las pruebas de scripts/test-supabase.mjs. Las pruebas numeran
-- sus ids con el bit 39 del contador encendido (contador >= 2^39 = 549 755 813 888): ninguna caja real llega a
-- esos numeros, asi que el marcador identifica sin ambiguedad los datos de prueba. Tambien reinicia la
-- retencion (horizonte y marca de purga) que la prueba B-12m deja puesta.
--
-- Correrlo UNA vez en el SQL Editor de pepos-staging antes de las pruebas. En produccion no debe existir.
-- =====================================================================
create or replace function pruebas_limpiar() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
    k constant bigint := 1099511627775;       -- 2^40 - 1 (parte local del id)
    m constant bigint := 549755813888;        -- 2^39 (marcador de prueba)
    n integer;
    v jsonb := '{}'::jsonb;
    t text;
begin
    -- hijos primero
    delete from ticket_detalle_impuestos   where (ticket_detalle_id & k) >= m;
    delete from ticket_detalle_componentes where (ticket_detalle_id & k) >= m;
    delete from devolucion_detalles        where (id & k) >= m;
    delete from ticket_detalles            where (id & k) >= m;
    delete from ticket_pagos               where (id & k) >= m;
    delete from producto_codigos           where (id & k) >= m or (producto_id & k) >= m;
    delete from producto_impuestos         where (producto_id & k) >= m;
    delete from producto_proveedores       where (producto_id & k) >= m;
    delete from producto_componentes       where (paquete_id & k) >= m;
    delete from promociones_cantidad       where (id & k) >= m;
    delete from usuario_permisos           where (usuario_id & k) >= m;
    foreach t in array array['tickets','devoluciones','historial_inventario','movimientos_caja','abonos_clientes','turnos_caja',
                             'productos','productos_familia','marcas','departamentos','proveedores','clientes','usuarios'] loop
        execute format('delete from %I where (id & $1) >= $2', t) using k, m;
        get diagnostics n = row_count;
        v := v || jsonb_build_object(t, n);
    end loop;
    delete from existencias          where (producto_id & k) >= m;
    delete from resumen_producto_dia where (producto_id & k) >= m;
    delete from resumen_ventas_dia   where (caja_id & k) >= m;
    delete from ajustes              where clave like 'negocio\_prueba%' or clave like 'negocio.prueba%';
    delete from sync_alias           where (alias_id & k) >= m or (canonico_id & k) >= m;
    delete from sync_log             where ((fila_id & k) >= m) or clave like 'negocio%prueba%';
    delete from sync_conflictos      where ((fila_id & k) >= m) or detalle like '%negocio_prueba%' or detalle like '%prueba-epoca%';
    delete from sync_maximos         where (maximo & k) >= m;
    update sync_terminales set epoca = null where epoca like 'prueba-epoca%';
    update sync_mantenimiento set horizonte_purga = null, seq_purgado_hasta = 0, ultima_purga = null, ultimo_resultado = null where id = 1;
    return v;
end $$;

revoke all on function pruebas_limpiar() from public, anon, authenticated;
grant execute on function pruebas_limpiar() to service_role;
