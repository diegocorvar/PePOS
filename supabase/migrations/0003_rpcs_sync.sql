-- =====================================================================
-- 0003_rpcs_sync.sql  |  RPCs de sincronizacion (SECURITY DEFINER, search_path fijo)
--
--   sync_push(p_lote jsonb)                     sube hasta 200 eventos; un fallo no tumba el lote
--   sync_pull(p_desde_seq, p_limite, ...)       baja cambios con servidor_seq > cursor
--   sync_estado_terminal()                      max(id) por tabla de la terminal (recuperar contadores)
--   sync_uso_espacio()                          tamano de la BD frente al limite del plan gratuito
--   sync_resolver_conflicto(p_id)               marca un conflicto como atendido
--
-- Formato del lote:
--   { "epoca": "a1b2..", "desfase_reloj_seg": 3, "caja_id": 1, "serie": "A",          -- caja/serie: opcionales
--     "eventos": [ { "tabla": "tickets", "id": 1099511627777,
--                    "base_version": 3,            -- catalogo: version que la caja vio al editar
--                    "alcance": "precios",         -- solo productos: 'precios' | 'ficha' (por omision 'ficha')
--                    "datos": { ...columnas de la fila (como SELECT * de SQLite)... },
--                    "hijos": { ...agregado: ver README... } } ] }
--   `ajustes` usa "clave" en lugar de "id".  `desfase_reloj_seg` = segundos que hay que SUMAR al reloj de la
--   caja para obtener el del servidor (servidor - caja).
--
-- Resultado por evento: 'ok' | 'duplicado_ok' | 'conflicto' | 'error' (+ servidor_seq, version, alias_id,
--   codigo y detalle en espanol). Un `aviso` acompana a un 'ok' cuando se aplico ultimo-gana y se anoto un conflicto.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Helpers internos (nadie fuera del servidor los llama: se revoca EXECUTE al final)
-- ---------------------------------------------------------------------
-- Cerradura unica de escritura: toda publicacion de cambios se serializa con ella.
create or replace function _siguiente_seq() returns bigint
language plpgsql as $$
declare v bigint;
begin
    perform pg_advisory_xact_lock(7340251);
    update sync_secuencia set ultimo = ultimo + 1 where id = 1 returning ultimo into v;
    return v;
end $$;

-- JSON canonico: llaves ordenadas (jsonb ya las ordena) y arreglos ordenados por contenido
create or replace function _canon(p jsonb) returns jsonb
language plpgsql immutable as $$
begin
    case jsonb_typeof(p)
        when 'array' then
            return coalesce((select jsonb_agg(c order by c::text) from (select _canon(e) as c from jsonb_array_elements(p) e) s), '[]'::jsonb);
        when 'object' then
            return coalesce((select jsonb_object_agg(k, _canon(v)) from jsonb_each(p) kv(k, v)), '{}'::jsonb);
        else
            return p;
    end case;
end $$;

create or replace function _hash(p jsonb) returns text
language sql immutable as $$
    select encode(sha256(convert_to(_canon(p)::text, 'UTF8')), 'hex')
$$;

create or replace function _res(p_item jsonb, p_resultado text, p_codigo text default null, p_detalle text default null,
                                p_seq bigint default null, p_version integer default null, p_alias bigint default null,
                                p_aviso text default null) returns jsonb
language sql immutable as $$
    select jsonb_strip_nulls(jsonb_build_object(
        'tabla', p_item -> 'tabla', 'id', coalesce(p_item -> 'id', p_item -> 'clave'),
        'resultado', p_resultado, 'codigo', p_codigo, 'detalle', p_detalle,
        'servidor_seq', p_seq, 'version', p_version, 'alias_id', p_alias, 'aviso', p_aviso))
$$;

create or replace function _conflicto(p_tabla text, p_fila bigint, p_tipo text, p_detalle text, p_origen integer,
                                      p_datos jsonb default null) returns void
language sql as $$
    insert into sync_conflictos (tabla, fila_id, tipo, detalle, origen_terminal, datos)
    values (p_tabla, p_fila, p_tipo, p_detalle, p_origen, p_datos)
$$;

-- Publica un cambio: asigna servidor_seq, deja el renglon en sync_log y lo estampa en la fila raiz.
create or replace function _registrar(p_tabla text, p_fila bigint, p_clave text, p_origen integer,
                                      p_mod boolean default false) returns bigint
language plpgsql as $$
declare v_seq bigint;
begin
    v_seq := _siguiente_seq();
    insert into sync_log (servidor_seq, tabla, fila_id, clave, llave, origen_terminal, modificado_servidor)
    values (v_seq, p_tabla, p_fila, p_clave, coalesce(p_fila::text, p_clave), p_origen, p_mod);
    case p_tabla
        when 'existencias' then update existencias set servidor_seq = v_seq where producto_id = p_fila;
        when 'ajustes'     then update ajustes     set servidor_seq = v_seq where clave = p_clave;
        else execute format('update %I set servidor_seq = $1 where id = $2', p_tabla) using v_seq, p_fila;
    end case;
    return v_seq;
end $$;

-- Columnas que el servidor administra: nunca se copian tal cual desde la caja
create or replace function _cols_servidor() returns text[]
language sql immutable as $$
    select array['servidor_seq','recibido_en','origen_terminal','version','version_precios','version_ficha','payload_hash','creado_en_corregido']
$$;

-- Columnas de la tabla que traen los datos (en el orden de la tabla), sin las del servidor
create or replace function _cols(p_tabla text, p_ejemplo jsonb, p_excluir text[] default '{}') returns text[]
language sql stable as $$
    select coalesce(array_agg(a.attname::text order by a.attnum), '{}')
    from pg_attribute a
    where a.attrelid = to_regclass('public.' || quote_ident(p_tabla))
      and a.attnum > 0 and not a.attisdropped
      and p_ejemplo ? a.attname::text
      and not (a.attname::text = any (p_excluir))
$$;

-- INSERT de una fila o un arreglo de filas. `p_extra` fuerza columnas (llave del padre, hash, origen) y es lo
-- unico que puede escribir columnas del servidor.
create or replace function _insertar(p_tabla text, p_filas jsonb, p_extra jsonb default '{}'::jsonb) returns integer
language plpgsql as $$
declare
    v_arr jsonb;
    v_cols text;
    n integer;
begin
    v_arr := case when jsonb_typeof(p_filas) = 'array' then p_filas else jsonb_build_array(p_filas) end;
    if v_arr is null or jsonb_array_length(v_arr) = 0 then return 0; end if;
    select jsonb_agg((e - _cols_servidor()) || p_extra) into v_arr from jsonb_array_elements(v_arr) e;
    select string_agg(quote_ident(c), ', ') into v_cols from unnest(_cols(p_tabla, v_arr -> 0)) c;
    execute format('insert into %I (%s) select %s from jsonb_populate_recordset(null::%I, $1)', p_tabla, v_cols, v_cols, p_tabla)
        using v_arr;
    get diagnostics n = row_count;
    return n;
end $$;

-- UPDATE por id con las columnas permitidas que vengan en `p_datos`
create or replace function _actualizar(p_tabla text, p_id bigint, p_datos jsonb, p_permitidas text[]) returns void
language plpgsql as $$
declare v_cols text;
begin
    select string_agg(quote_ident(c), ', ') into v_cols
    from unnest(_cols(p_tabla, p_datos)) c
    where c = any (p_permitidas);
    if v_cols is null then return; end if;
    execute format('update %I t set (%s) = (select %s from jsonb_populate_record(null::%I, $1)) where t.id = $2',
                   p_tabla, v_cols, v_cols, p_tabla)
        using p_datos, p_id;
end $$;

create or replace function _alias_de(p_tabla text, p_id bigint) returns bigint
language sql stable as $$
    select canonico_id from sync_alias where tabla = p_tabla and alias_id = p_id
$$;

-- Reemplaza el valor de una columna id por su canonico si fue fusionado
create or replace function _mapear(p_obj jsonb, p_col text, p_tabla text) returns jsonb
language sql stable as $$
    select case when p_obj ->> p_col is not null and _alias_de(p_tabla, (p_obj ->> p_col)::bigint) is not null
                then p_obj || jsonb_build_object(p_col, _alias_de(p_tabla, (p_obj ->> p_col)::bigint))
                else p_obj end
$$;

create or replace function _mapear_arr(p_arr jsonb, p_col text, p_tabla text) returns jsonb
language sql stable as $$
    select coalesce(jsonb_agg(_mapear(e, p_col, p_tabla)), '[]'::jsonb) from jsonb_array_elements(coalesce(p_arr, '[]'::jsonb)) e
$$;

-- El id lo emitio la terminal que lo sube (id >> 40 = terminal). Los ids negativos son del sistema (-1 >> 40 = -1):
-- solo la carga inicial con service_role puede crearlos.
create or replace function _dueno_ok(p_id bigint, p_ctx jsonb) returns boolean
language sql immutable as $$
    select coalesce((p_ctx ->> 'servicio')::boolean, false)
        or (p_id >= 0 and (p_id >> 40) = (p_ctx ->> 'origen')::bigint)
$$;

create or replace function _ids_ajenos(p_arr jsonb, p_ctx jsonb) returns boolean
language sql immutable as $$
    select exists (select 1 from jsonb_array_elements(coalesce(p_arr, '[]'::jsonb)) e
                   where not _dueno_ok((e ->> 'id')::bigint, p_ctx))
$$;

-- a ocurrio despues que b: en la misma terminal manda el id (el reloj tiene resolucion de segundos);
-- entre terminales distintas, el reloj corregido
create or replace function _posterior(a_id bigint, a_origen integer, a_corr timestamp,
                                      b_id bigint, b_origen integer, b_corr timestamp) returns boolean
language sql immutable as $$
    select case when a_origen = b_origen then a_id > b_id else a_corr > b_corr end
$$;

create or replace function _nombre_norm(p text) returns text
language sql immutable as $$ select lower(regexp_replace(btrim(p), '\s+', ' ', 'g')) $$;

-- ---------------------------------------------------------------------
-- Eventos inmutables
-- ---------------------------------------------------------------------
create or replace function _resumen_dia(p_fecha date, p_caja bigint, p_serie text, p_tickets integer, p_cancelados integer,
                                        p_total numeric, p_desc numeric, p_dev numeric, p_efe numeric, p_tar numeric,
                                        p_tra numeric, p_cre numeric, p_val numeric) returns void
language sql as $$
    insert into resumen_ventas_dia (fecha, caja_id, serie, num_tickets, num_cancelados, total_centavos, descuentos_centavos,
        devoluciones_centavos, efectivo_centavos, tarjeta_centavos, transferencia_centavos, credito_centavos, vales_centavos)
    values (p_fecha, p_caja, p_serie, p_tickets, p_cancelados, p_total, p_desc, p_dev, p_efe, p_tar, p_tra, p_cre, p_val)
    on conflict (fecha, caja_id, serie) do update set
        num_tickets            = resumen_ventas_dia.num_tickets            + excluded.num_tickets,
        num_cancelados         = resumen_ventas_dia.num_cancelados         + excluded.num_cancelados,
        total_centavos         = resumen_ventas_dia.total_centavos         + excluded.total_centavos,
        descuentos_centavos    = resumen_ventas_dia.descuentos_centavos    + excluded.descuentos_centavos,
        devoluciones_centavos  = resumen_ventas_dia.devoluciones_centavos  + excluded.devoluciones_centavos,
        efectivo_centavos      = resumen_ventas_dia.efectivo_centavos      + excluded.efectivo_centavos,
        tarjeta_centavos       = resumen_ventas_dia.tarjeta_centavos       + excluded.tarjeta_centavos,
        transferencia_centavos = resumen_ventas_dia.transferencia_centavos + excluded.transferencia_centavos,
        credito_centavos       = resumen_ventas_dia.credito_centavos       + excluded.credito_centavos,
        vales_centavos         = resumen_ventas_dia.vales_centavos         + excluded.vales_centavos
$$;

-- Ticket cerrado o cancelado + lineas (impuestos, componentes) + pagos
create or replace function _aplicar_ticket(p_item jsonb, p_ctx jsonb) returns jsonb
language plpgsql as $$
declare
    v_id      bigint := (p_item ->> 'id')::bigint;
    v_origen  integer := (p_ctx ->> 'origen')::integer;
    v_datos   jsonb := coalesce(p_item -> 'datos', '{}'::jsonb) || jsonb_build_object('id', (p_item ->> 'id')::bigint);
    v_hijos   jsonb := coalesce(p_item -> 'hijos', '{}'::jsonb);
    v_estado  text := coalesce(p_item -> 'datos' ->> 'estado', '');
    v_hash    text;
    v_previo  record;
    v_otro    bigint;
    v_fecha   date;
    v_caja    bigint;
    v_horizonte date;
    v_seq     bigint;
begin
    if not _dueno_ok(v_id, p_ctx) or _ids_ajenos(v_hijos -> 'detalles', p_ctx) or _ids_ajenos(v_hijos -> 'pagos', p_ctx) then
        return _res(p_item, 'error', 'id_de_otra_terminal',
                    format('El ticket %s (o sus lineas/pagos) no pertenece a la terminal %s', v_id, v_origen));
    end if;
    if v_estado not in ('cerrado', 'cancelado') then
        return _res(p_item, 'error', 'estado_invalido',
                    format('Solo se aceptan tickets cerrados o cancelados (llego: %s)', nullif(v_estado, '')));
    end if;

    v_hash := _hash(jsonb_build_object('datos', v_datos, 'hijos', v_hijos));
    select payload_hash, servidor_seq into v_previo from tickets where id = v_id;
    if found then
        if v_previo.payload_hash = v_hash then
            return _res(p_item, 'duplicado_ok', null, 'El ticket ya estaba registrado', v_previo.servidor_seq);
        end if;
        perform _conflicto('tickets', v_id, 'id_duplicado_hash_distinto',
            'El id ya existe con otro contenido: la caja reutilizo un id (contador atrasado tras restaurar un respaldo)', v_origen);
        return _res(p_item, 'error', 'id_duplicado_hash_distinto',
                    'CRITICO: el id ya existe con otro contenido. La caja reutiliza ids (contador atrasado tras restaurar un respaldo); detener su sincronizacion y recuperar contadores con sync_estado_terminal()');
    end if;

    v_fecha := coalesce((v_datos ->> 'cerrado_en')::timestamp, (v_datos ->> 'cancelado_en')::timestamp)::date;
    select horizonte_purga into v_horizonte from sync_mantenimiento where id = 1;
    if v_horizonte is not null and v_fecha < v_horizonte then
        return _res(p_item, 'error', 'fuera_de_retencion',
                    format('El ticket es del %s, anterior al horizonte de retencion (%s): su detalle ya se purgo', v_fecha, v_horizonte));
    end if;

    if v_estado = 'cerrado' then
        select id into v_otro from tickets where serie = v_datos ->> 'serie' and folio = (v_datos ->> 'folio')::bigint and id <> v_id;
        if found then
            perform _conflicto('tickets', v_id, 'folio_duplicado',
                format('El folio %s-%s ya lo tiene el ticket %s', v_datos ->> 'serie', v_datos ->> 'folio', v_otro), v_origen);
            return _res(p_item, 'error', 'folio_duplicado',
                        format('El folio %s-%s ya existe en el ticket %s', v_datos ->> 'serie', v_datos ->> 'folio', v_otro));
        end if;
    end if;

    perform _insertar('tickets', v_datos, jsonb_build_object('payload_hash', v_hash, 'origen_terminal', v_origen));
    perform _insertar('ticket_detalles', v_hijos -> 'detalles', jsonb_build_object('ticket_id', v_id));
    perform _insertar('ticket_detalle_impuestos',
        (select coalesce(jsonb_agg(i || jsonb_build_object('ticket_detalle_id', d -> 'id')), '[]'::jsonb)
         from jsonb_array_elements(coalesce(v_hijos -> 'detalles', '[]'::jsonb)) d,
              jsonb_array_elements(coalesce(d -> 'impuestos', '[]'::jsonb)) i));
    perform _insertar('ticket_detalle_componentes',
        (select coalesce(jsonb_agg(c || jsonb_build_object('ticket_detalle_id', d -> 'id')), '[]'::jsonb)
         from jsonb_array_elements(coalesce(v_hijos -> 'detalles', '[]'::jsonb)) d,
              jsonb_array_elements(coalesce(d -> 'componentes', '[]'::jsonb)) c));
    perform _insertar('ticket_pagos', v_hijos -> 'pagos', jsonb_build_object('ticket_id', v_id));

    -- Resumenes permanentes: solo en la insercion real (un reintento ya salio arriba como duplicado_ok)
    select coalesce(caja_id, null) into v_caja from turnos_caja where id = (v_datos ->> 'turno_id')::bigint;
    v_caja := coalesce(v_caja, nullif(p_ctx ->> 'caja_id', '')::bigint, v_origen);
    if v_estado = 'cerrado' then
        perform _resumen_dia(v_fecha, v_caja, v_datos ->> 'serie', 1, 0,
            (select coalesce(sum(total_centavos), 0) from v_detalle_totales where ticket_id = v_id),
            (select coalesce(sum(descuento_centavos), 0) from v_detalle_totales where ticket_id = v_id), 0,
            (select coalesce(sum(monto_centavos), 0) from ticket_pagos where ticket_id = v_id and metodo = 'efectivo'),
            (select coalesce(sum(monto_centavos), 0) from ticket_pagos where ticket_id = v_id and metodo = 'tarjeta'),
            (select coalesce(sum(monto_centavos), 0) from ticket_pagos where ticket_id = v_id and metodo = 'transferencia'),
            (select coalesce(sum(monto_centavos), 0) from ticket_pagos where ticket_id = v_id and metodo = 'credito'),
            (select coalesce(sum(monto_centavos), 0) from ticket_pagos where ticket_id = v_id and metodo = 'vales'));
        insert into resumen_producto_dia (fecha, producto_id, cantidad, importe_centavos, costo_centavos)
        select v_fecha, producto_id, sum(cantidad), sum(total_centavos), sum(costo_centavos)
        from v_detalle_totales where ticket_id = v_id group by producto_id
        on conflict (fecha, producto_id) do update set
            cantidad         = resumen_producto_dia.cantidad         + excluded.cantidad,
            importe_centavos = resumen_producto_dia.importe_centavos + excluded.importe_centavos,
            costo_centavos   = resumen_producto_dia.costo_centavos   + excluded.costo_centavos;
    else
        perform _resumen_dia(v_fecha, v_caja, v_datos ->> 'serie', 0, 1, 0, 0, 0, 0, 0, 0, 0, 0);
    end if;

    v_seq := _registrar('tickets', v_id, null, v_origen);
    return _res(p_item, 'ok', null, null, v_seq);
end $$;

-- Devolucion + lineas. Siempre se acepta (el dinero ya salio); si excede lo vendido se anota un conflicto.
create or replace function _aplicar_devolucion(p_item jsonb, p_ctx jsonb) returns jsonb
language plpgsql as $$
declare
    v_id      bigint := (p_item ->> 'id')::bigint;
    v_origen  integer := (p_ctx ->> 'origen')::integer;
    v_datos   jsonb := coalesce(p_item -> 'datos', '{}'::jsonb) || jsonb_build_object('id', (p_item ->> 'id')::bigint);
    v_hijos   jsonb := coalesce(p_item -> 'hijos', '{}'::jsonb);
    v_hash    text;
    v_previo  record;
    v_fecha   date := (p_item -> 'datos' ->> 'creado_en')::timestamp::date;
    v_caja    bigint;
    v_serie   text;
    v_horizonte date;
    d         jsonb;
    v_vendida numeric;
    v_ya      numeric;
    v_total   bigint;
    v_seq     bigint;
begin
    if not _dueno_ok(v_id, p_ctx) or _ids_ajenos(v_hijos -> 'detalles', p_ctx) then
        return _res(p_item, 'error', 'id_de_otra_terminal',
                    format('La devolucion %s (o sus lineas) no pertenece a la terminal %s', v_id, v_origen));
    end if;
    v_hash := _hash(jsonb_build_object('datos', v_datos, 'hijos', v_hijos));
    select payload_hash, servidor_seq into v_previo from devoluciones where id = v_id;
    if found then
        if v_previo.payload_hash = v_hash then
            return _res(p_item, 'duplicado_ok', null, 'La devolucion ya estaba registrada', v_previo.servidor_seq);
        end if;
        perform _conflicto('devoluciones', v_id, 'id_duplicado_hash_distinto', 'El id ya existe con otro contenido', v_origen);
        return _res(p_item, 'error', 'id_duplicado_hash_distinto',
                    'CRITICO: el id ya existe con otro contenido (contador atrasado tras restaurar un respaldo)');
    end if;
    select horizonte_purga into v_horizonte from sync_mantenimiento where id = 1;
    if v_horizonte is not null and v_fecha < v_horizonte then
        return _res(p_item, 'error', 'fuera_de_retencion', format('La devolucion es del %s, anterior al horizonte de retencion', v_fecha));
    end if;

    -- Doble devolucion de la misma linea desde dos cajas: se acepta y se anota (antes de insertar, para sumar lo previo)
    for d in select * from jsonb_array_elements(coalesce(v_hijos -> 'detalles', '[]'::jsonb)) loop
        select cantidad into v_vendida from ticket_detalles where id = (d ->> 'ticket_detalle_id')::bigint;
        if found then
            select coalesce(sum(cantidad), 0) into v_ya from devolucion_detalles where ticket_detalle_id = (d ->> 'ticket_detalle_id')::bigint;
            if v_ya + (d ->> 'cantidad')::numeric > v_vendida then
                perform _conflicto('devoluciones', v_id, 'devolucion_excedida',
                    format('La linea %s vendio %s y ya tenia %s devueltas; esta devolucion agrega %s',
                           d ->> 'ticket_detalle_id', v_vendida, v_ya, d ->> 'cantidad'), v_origen, d);
            end if;
        end if;
    end loop;

    perform _insertar('devoluciones', v_datos, jsonb_build_object('payload_hash', v_hash, 'origen_terminal', v_origen));
    perform _insertar('devolucion_detalles', v_hijos -> 'detalles', jsonb_build_object('devolucion_id', v_id));

    select caja_id into v_caja from turnos_caja where id = (v_datos ->> 'turno_id')::bigint;
    v_caja := coalesce(v_caja, nullif(p_ctx ->> 'caja_id', '')::bigint, v_origen);
    select serie into v_serie from tickets where id = (v_datos ->> 'ticket_id')::bigint;
    v_serie := coalesce(v_serie, nullif(p_ctx ->> 'serie', ''), 'A');
    select coalesce(sum(monto_reembolso_centavos), 0) into v_total from devolucion_detalles where devolucion_id = v_id;
    perform _resumen_dia(v_fecha, v_caja, v_serie, 0, 0, 0, 0, v_total, 0, 0, 0, 0, 0);

    insert into resumen_producto_dia (fecha, producto_id, num_devueltos, devuelto_centavos)
    select v_fecha, t.producto_id, sum(dd.cantidad), sum(dd.monto_reembolso_centavos)
    from devolucion_detalles dd join ticket_detalles t on t.id = dd.ticket_detalle_id
    where dd.devolucion_id = v_id group by t.producto_id
    on conflict (fecha, producto_id) do update set
        num_devueltos     = resumen_producto_dia.num_devueltos     + excluded.num_devueltos,
        devuelto_centavos = resumen_producto_dia.devuelto_centavos + excluded.devuelto_centavos;

    v_seq := _registrar('devoluciones', v_id, null, v_origen);
    return _res(p_item, 'ok', null, null, v_seq);
end $$;

-- Movimientos de caja y abonos: filas planas e inmutables
create or replace function _aplicar_plano(p_tabla text, p_item jsonb, p_ctx jsonb) returns jsonb
language plpgsql as $$
declare
    v_id     bigint := (p_item ->> 'id')::bigint;
    v_origen integer := (p_ctx ->> 'origen')::integer;
    v_datos  jsonb := coalesce(p_item -> 'datos', '{}'::jsonb) || jsonb_build_object('id', (p_item ->> 'id')::bigint);
    v_hash   text;
    v_previo text;
    v_prev_seq bigint;
    v_seq    bigint;
begin
    if not _dueno_ok(v_id, p_ctx) then
        return _res(p_item, 'error', 'id_de_otra_terminal', format('El id %s no pertenece a la terminal %s', v_id, v_origen));
    end if;
    v_hash := _hash(v_datos);
    execute format('select payload_hash, servidor_seq from %I where id = $1', p_tabla) into v_previo, v_prev_seq using v_id;
    if v_previo is not null then
        if v_previo = v_hash then
            return _res(p_item, 'duplicado_ok', null, 'El registro ya existia', v_prev_seq);
        end if;
        perform _conflicto(p_tabla, v_id, 'id_duplicado_hash_distinto', 'El id ya existe con otro contenido', v_origen);
        return _res(p_item, 'error', 'id_duplicado_hash_distinto',
                    'CRITICO: el id ya existe con otro contenido (contador atrasado tras restaurar un respaldo)');
    end if;
    perform _insertar(p_tabla, v_datos, jsonb_build_object('payload_hash', v_hash, 'origen_terminal', v_origen));
    v_seq := _registrar(p_tabla, v_id, null, v_origen);
    return _res(p_item, 'ok', null, null, v_seq);
end $$;

-- Turno: se inserta al abrir y solo admite el cierre del mismo turno
create or replace function _aplicar_turno(p_item jsonb, p_ctx jsonb) returns jsonb
language plpgsql as $$
declare
    v_id     bigint := (p_item ->> 'id')::bigint;
    v_origen integer := (p_ctx ->> 'origen')::integer;
    v_datos  jsonb := coalesce(p_item -> 'datos', '{}'::jsonb) || jsonb_build_object('id', (p_item ->> 'id')::bigint);
    v_estado text := coalesce(p_item -> 'datos' ->> 'estado', '');
    v_hash   text;
    r        turnos_caja;
    v_seq    bigint;
begin
    if not _dueno_ok(v_id, p_ctx) then
        return _res(p_item, 'error', 'id_de_otra_terminal', format('El turno %s no pertenece a la terminal %s', v_id, v_origen));
    end if;
    if v_estado not in ('abierto', 'cerrado') then
        return _res(p_item, 'error', 'estado_invalido', 'El turno debe estar abierto o cerrado');
    end if;
    -- Hash de lo inmutable (la apertura): el cierre llega despues con los mismos datos de apertura
    v_hash := _hash(jsonb_build_object('caja_id', v_datos -> 'caja_id', 'usuario_apertura_id', v_datos -> 'usuario_apertura_id',
                                       'fondo_inicial_centavos', v_datos -> 'fondo_inicial_centavos', 'abierto_en', v_datos -> 'abierto_en'));
    select * into r from turnos_caja where id = v_id;
    if not found then
        perform _insertar('turnos_caja', v_datos, jsonb_build_object('payload_hash', v_hash, 'origen_terminal', v_origen));
        return _res(p_item, 'ok', null, null, _registrar('turnos_caja', v_id, null, v_origen));
    end if;
    if r.payload_hash <> v_hash then
        perform _conflicto('turnos_caja', v_id, 'id_duplicado_hash_distinto', 'El id ya existe con otra apertura', v_origen);
        return _res(p_item, 'error', 'id_duplicado_hash_distinto',
                    'CRITICO: el id ya existe con otra apertura (contador atrasado tras restaurar un respaldo)');
    end if;
    if r.estado = 'abierto' and v_estado = 'cerrado' then
        perform _actualizar('turnos_caja', v_id, v_datos,
                            array['usuario_cierre_id', 'efectivo_contado_centavos', 'cerrado_en', 'estado']);
        return _res(p_item, 'ok', 'turno_cerrado', null, _registrar('turnos_caja', v_id, null, v_origen));
    end if;
    if r.estado = 'cerrado' and v_estado = 'cerrado'
       and (r.usuario_cierre_id is distinct from nullif(v_datos ->> 'usuario_cierre_id', '')::bigint
            or r.efectivo_contado_centavos is distinct from nullif(v_datos ->> 'efectivo_contado_centavos', '')::bigint
            or r.cerrado_en is distinct from nullif(v_datos ->> 'cerrado_en', '')::timestamp) then
        perform _conflicto('turnos_caja', v_id, 'turno_cerrado_distinto', 'El turno ya estaba cerrado con otro corte', v_origen, v_datos);
        return _res(p_item, 'error', 'turno_cerrado_distinto', 'El turno ya estaba cerrado con datos de cierre distintos');
    end if;
    return _res(p_item, 'duplicado_ok', null, 'El turno ya estaba registrado', r.servidor_seq);
end $$;

-- Kardex: deltas y conteos fisicos. Linea de tiempo comun = creado_en + desfase del reloj de la caja.
--   existencias = ultimo conteo + suma de los movimientos posteriores a el (de cualquier terminal).
--   * delta posterior al ultimo conteo (o sin conteo)  -> se suma
--   * delta anterior al ultimo conteo                  -> ya estaba en el conteo: no se suma (el kardex si lo guarda)
--   * conteo                                           -> se recalcula contra los movimientos posteriores ya recibidos
--   * conteo menos reciente que otro ya recibido       -> no cambia la existencia
create or replace function _aplicar_kardex(p_item jsonb, p_ctx jsonb) returns jsonb
language plpgsql as $$
declare
    v_id      bigint := (p_item ->> 'id')::bigint;
    v_origen  integer := (p_ctx ->> 'origen')::integer;
    v_datos   jsonb := coalesce(p_item -> 'datos', '{}'::jsonb) || jsonb_build_object('id', (p_item ->> 'id')::bigint);
    v_corr    timestamp;
    v_hash    text;
    v_previo  record;
    v_pid     bigint := (p_item -> 'datos' ->> 'producto_id')::bigint;
    v_cant    numeric := (p_item -> 'datos' ->> 'cantidad')::numeric;
    v_conteo  numeric := nullif(p_item -> 'datos' ->> 'conteo', '')::numeric;
    v_tipo    text := p_item -> 'datos' ->> 'tipo_movimiento';
    v_nuevo   numeric;
    v_aplicar boolean := true;
    c         record;
    v_aviso   text;
    v_seq     bigint;
begin
    if not _dueno_ok(v_id, p_ctx) then
        return _res(p_item, 'error', 'id_de_otra_terminal', format('El movimiento %s no pertenece a la terminal %s', v_id, v_origen));
    end if;
    v_hash := _hash(v_datos);
    select payload_hash, servidor_seq into v_previo from historial_inventario where id = v_id;
    if found then
        if v_previo.payload_hash = v_hash then
            return _res(p_item, 'duplicado_ok', null, 'El movimiento ya existia', v_previo.servidor_seq);
        end if;
        perform _conflicto('historial_inventario', v_id, 'id_duplicado_hash_distinto', 'El id ya existe con otro contenido', v_origen);
        return _res(p_item, 'error', 'id_duplicado_hash_distinto',
                    'CRITICO: el id ya existe con otro contenido (contador atrasado tras restaurar un respaldo)');
    end if;
    if v_conteo is not null and v_tipo <> 'ajuste_manual' then
        return _res(p_item, 'error', 'conteo_invalido', 'Solo un ajuste_manual puede traer conteo fisico');
    end if;

    v_corr := (v_datos ->> 'creado_en')::timestamp + make_interval(secs => coalesce((p_ctx ->> 'desfase')::integer, 0));
    perform _insertar('historial_inventario', v_datos,
        jsonb_build_object('payload_hash', v_hash, 'origen_terminal', v_origen, 'creado_en_corregido', v_corr));

    if v_conteo is not null then
        -- Conteo: ¿hay otro mas reciente ya recibido?
        if exists (select 1 from historial_inventario k
                   where k.producto_id = v_pid and k.conteo is not null and k.id <> v_id
                     and _posterior(k.id, k.origen_terminal, k.creado_en_corregido, v_id, v_origen, v_corr)) then
            v_aplicar := false;
        else
            select v_conteo + coalesce(sum(k.cantidad), 0) into v_nuevo
            from historial_inventario k
            where k.producto_id = v_pid and k.conteo is null and k.id <> v_id
              and _posterior(k.id, k.origen_terminal, k.creado_en_corregido, v_id, v_origen, v_corr);
            insert into existencias (producto_id, cantidad) values (v_pid, v_nuevo)
            on conflict (producto_id) do update set cantidad = excluded.cantidad, actualizado_en = now();
        end if;
        -- Ventas de OTRA terminal alrededor del conteo (±10 min)
        if exists (select 1 from historial_inventario k
                   where k.producto_id = v_pid and k.origen_terminal <> v_origen and k.conteo is null
                     and k.tipo_movimiento in ('venta', 'cancelacion_venta', 'devolucion')
                     and k.creado_en_corregido between v_corr - interval '10 minutes' and v_corr + interval '10 minutes') then
            perform _conflicto('historial_inventario', v_id, 'conteo_concurrente',
                format('Conteo del producto %s con ventas de otra terminal en ±10 min; la existencia se recalculo sumando lo posterior (%s)', v_pid, v_nuevo),
                v_origen, jsonb_build_object('producto_id', v_pid, 'conteo', v_conteo));
            v_aviso := 'conteo_concurrente';
        end if;
    else
        select k.id, k.origen_terminal, k.creado_en_corregido into c
        from historial_inventario k
        where k.producto_id = v_pid and k.conteo is not null and k.id <> v_id
        order by k.creado_en_corregido desc, k.id desc limit 1;
        if found and not _posterior(v_id, v_origen, v_corr, c.id, c.origen_terminal, c.creado_en_corregido) then
            v_aplicar := false;      -- ocurrio antes del ultimo conteo: ya esta reflejado en el
        else
            insert into existencias (producto_id, cantidad) values (v_pid, v_cant)
            on conflict (producto_id) do update set cantidad = existencias.cantidad + excluded.cantidad, actualizado_en = now();
        end if;
        if v_tipo in ('venta', 'cancelacion_venta', 'devolucion') then
            for c in select k.id from historial_inventario k
                     where k.producto_id = v_pid and k.origen_terminal <> v_origen and k.conteo is not null
                       and k.creado_en_corregido between v_corr - interval '10 minutes' and v_corr + interval '10 minutes' loop
                perform _conflicto('historial_inventario', c.id, 'conteo_concurrente',
                    format('Movimiento %s de otra terminal cae a ±10 min del conteo %s (producto %s)', v_id, c.id, v_pid),
                    v_origen, jsonb_build_object('producto_id', v_pid, 'movimiento_id', v_id));
                v_aviso := 'conteo_concurrente';
            end loop;
        end if;
    end if;

    v_seq := _registrar('historial_inventario', v_id, null, v_origen);
    if v_aplicar then
        perform _registrar('existencias', v_pid, null, v_origen, true);
    end if;
    return _res(p_item, 'ok', null, case when not v_aplicar then 'Movimiento anterior al ultimo conteo: no cambia la existencia' end,
                v_seq, null, null, v_aviso);
end $$;

-- ---------------------------------------------------------------------
-- Catalogo editable por todas las cajas
-- ---------------------------------------------------------------------
-- Marcas, departamentos, proveedores (nombre unico normalizado -> fusion con alias), familias, clientes, usuarios.
create or replace function _aplicar_catalogo(p_tabla text, p_item jsonb, p_ctx jsonb) returns jsonb
language plpgsql as $$
declare
    v_id      bigint := (p_item ->> 'id')::bigint;
    v_origen  integer := (p_ctx ->> 'origen')::integer;
    v_datos   jsonb := coalesce(p_item -> 'datos', '{}'::jsonb);
    v_hijos   jsonb := coalesce(p_item -> 'hijos', '{}'::jsonb);
    v_base    integer := nullif(p_item ->> 'base_version', '')::integer;
    v_alias   bigint;
    v_version integer;
    v_otro    bigint;
    v_existe  boolean;
    v_elim    boolean;
    v_seq     bigint;
    v_aviso   text;
    v_mod     boolean := false;
    v_nombre_unico boolean := p_tabla in ('marcas', 'departamentos', 'proveedores');
begin
    -- Una edicion sobre un id ya fusionado se aplica al canonico
    if v_nombre_unico then
        v_alias := _alias_de(p_tabla, v_id);
        if v_alias is not null then v_id := v_alias; v_mod := true; end if;
    else
        v_alias := null;
    end if;
    v_datos := v_datos || jsonb_build_object('id', v_id);
    if p_tabla = 'productos_familia' then
        v_datos := _mapear(_mapear(v_datos, 'marca_id', 'marcas'), 'departamento_id', 'departamentos');
    end if;
    v_elim := coalesce((v_datos ->> 'eliminado')::boolean, false);

    execute format('select version from %I where id = $1', p_tabla) into v_version using v_id;
    v_existe := v_version is not null;

    if not v_existe then
        if not _dueno_ok(v_id, p_ctx) then
            return _res(p_item, 'error', 'id_ajeno_inexistente',
                        format('La fila %s no existe en el servidor y su id no pertenece a la terminal %s', v_id, v_origen));
        end if;
        if v_nombre_unico and not v_elim then
            execute format('select id from %I where _nombre_norm(nombre) = _nombre_norm($1) and not eliminado and id <> $2 limit 1', p_tabla)
                into v_otro using v_datos ->> 'nombre', v_id;
            if v_otro is not null then
                -- Misma marca creada en dos cajas: se fusiona hacia la existente (primero gana)
                insert into sync_alias (tabla, alias_id, canonico_id) values (p_tabla, v_id, v_otro)
                on conflict (tabla, alias_id) do nothing;
                perform _registrar('sync_alias', (select id from sync_alias where tabla = p_tabla and alias_id = v_id), null, v_origen, true);
                perform _conflicto(p_tabla, v_id, 'nombre_duplicado_fusionado',
                    format('"%s" ya existia como id %s: el id %s se fusiono hacia el (alias)', v_datos ->> 'nombre', v_otro, v_id), v_origen, v_datos);
                return _res(p_item, 'conflicto', 'fusionado',
                            format('Ya existia "%s" (id %s): usar ese id', v_datos ->> 'nombre', v_otro), null, null, v_otro);
            end if;
        end if;
        if p_tabla = 'usuarios' then
            select id into v_otro from usuarios where usuario = v_datos ->> 'usuario' and id <> v_id;
            if found then
                perform _conflicto('usuarios', v_id, 'usuario_duplicado',
                    format('El usuario "%s" ya lo tiene el id %s (primero gana)', v_datos ->> 'usuario', v_otro), v_origen);
                return _res(p_item, 'conflicto', 'usuario_duplicado', format('El usuario "%s" ya existe (id %s)', v_datos ->> 'usuario', v_otro));
            end if;
        end if;
        perform _insertar(p_tabla, v_datos, jsonb_build_object('origen_terminal', v_origen));
        v_version := 1;
    else
        if v_base is not null and v_base <> v_version then
            perform _conflicto(p_tabla, v_id, 'edicion_concurrente',
                format('La caja edito la version %s pero el servidor ya iba en la %s: gano el ultimo en llegar', v_base, v_version), v_origen, v_datos);
            v_aviso := 'edicion_concurrente';
        end if;
        if v_nombre_unico and not v_elim then
            execute format('select id from %I where _nombre_norm(nombre) = _nombre_norm($1) and not eliminado and id <> $2 limit 1', p_tabla)
                into v_otro using v_datos ->> 'nombre', v_id;
            if v_otro is not null then
                perform _conflicto(p_tabla, v_id, 'nombre_duplicado',
                    format('No se aplico el cambio: "%s" ya lo usa el id %s', v_datos ->> 'nombre', v_otro), v_origen, v_datos);
                return _res(p_item, 'conflicto', 'nombre_duplicado', format('El nombre "%s" ya lo usa el id %s', v_datos ->> 'nombre', v_otro));
            end if;
        end if;
        if p_tabla = 'usuarios' then
            select id into v_otro from usuarios where usuario = v_datos ->> 'usuario' and id <> v_id;
            if found then
                perform _conflicto('usuarios', v_id, 'usuario_duplicado',
                    format('No se aplico el cambio: el usuario "%s" ya lo tiene el id %s', v_datos ->> 'usuario', v_otro), v_origen);
                return _res(p_item, 'conflicto', 'usuario_duplicado', format('El usuario "%s" ya existe (id %s)', v_datos ->> 'usuario', v_otro));
            end if;
        end if;
        -- Una familia solo se da de baja si de verdad quedo vacia (otra caja pudo mover una variante hacia ella)
        if p_tabla = 'productos_familia' and v_elim
           and exists (select 1 from productos p where p.familia_id = v_id and not p.eliminado) then
            v_datos := v_datos || jsonb_build_object('eliminado', false);
            v_mod := true;
            perform _conflicto('productos_familia', v_id, 'familia_no_vacia',
                'Otra caja tiene variantes activas en esta familia: no se dio de baja', v_origen);
        end if;
        perform _actualizar(p_tabla, v_id, v_datos,
            (select array_agg(a.attname::text) from pg_attribute a
             where a.attrelid = to_regclass('public.' || quote_ident(p_tabla)) and a.attnum > 0 and not a.attisdropped
               and a.attname::text <> all (array['id'] || _cols_servidor())));
        execute format('update %I set version = version + 1, origen_terminal = $1, recibido_en = now() where id = $2', p_tabla)
            using v_origen, v_id;
        v_version := v_version + 1;
    end if;

    if p_tabla = 'usuarios' and v_hijos ? 'permisos' then
        delete from usuario_permisos where usuario_id = v_id;
        perform _insertar('usuario_permisos', v_hijos -> 'permisos', jsonb_build_object('usuario_id', v_id));
    end if;

    v_seq := _registrar(p_tabla, v_id, null, v_origen, v_mod);
    return _res(p_item, 'ok', null, null, v_seq, v_version, v_alias, v_aviso);
end $$;

-- Ajustes: solo claves globales del negocio
create or replace function _aplicar_ajuste(p_item jsonb, p_ctx jsonb) returns jsonb
language plpgsql as $$
declare
    v_clave  text := coalesce(p_item ->> 'clave', p_item -> 'datos' ->> 'clave');
    v_origen integer := (p_ctx ->> 'origen')::integer;
    v_valor  text := p_item -> 'datos' ->> 'valor';
    v_base   integer := nullif(p_item ->> 'base_version', '')::integer;
    v_version integer;
    v_aviso  text;
begin
    if v_clave is null or v_clave !~ '^negocio[_.][A-Za-z0-9_.]+$' then
        return _res(jsonb_set(p_item, '{clave}', to_jsonb(v_clave)), 'error', 'ajuste_local',
                    format('El ajuste "%s" es local de cada PC (impresora_*, cajon_*, ...) y no se sincroniza; solo claves negocio_*', v_clave));
    end if;
    if v_valor is null then
        return _res(jsonb_set(p_item, '{clave}', to_jsonb(v_clave)), 'error', 'valor_requerido', 'El ajuste necesita datos.valor');
    end if;
    select version into v_version from ajustes where clave = v_clave;
    if not found then
        insert into ajustes (clave, valor, origen_terminal) values (v_clave, v_valor, v_origen);
        v_version := 1;
    else
        if v_base is not null and v_base <> v_version then
            perform _conflicto('ajustes', null, 'edicion_concurrente',
                format('Ajuste %s: la caja edito la version %s y el servidor ya iba en la %s (gano el ultimo)', v_clave, v_base, v_version), v_origen);
            v_aviso := 'edicion_concurrente';
        end if;
        update ajustes set valor = v_valor, version = version + 1, origen_terminal = v_origen, recibido_en = now() where clave = v_clave;
        v_version := v_version + 1;
    end if;
    return _res(jsonb_set(p_item, '{clave}', to_jsonb(v_clave)), 'ok', null, null,
                _registrar('ajustes', null, v_clave, v_origen), v_version, null, v_aviso);
end $$;

-- Codigos de barras de un producto: conjunto con borrado logico. Primero gana el codigo repetido.
-- Devuelve true si el servidor dejo algun codigo distinto de como lo mando la caja.
create or replace function _sync_codigos(p_producto bigint, p_codigos jsonb, p_origen integer) returns boolean
language plpgsql as $$
declare
    c         jsonb;
    v_cid     bigint;
    v_barras  text;
    v_elim    boolean;
    v_princ   boolean;
    v_otro    record;
    v_perdio  boolean := false;
begin
    update producto_codigos set eliminado = true, es_principal = false
    where producto_id = p_producto and not eliminado
      and id <> all (array(select (e ->> 'id')::bigint from jsonb_array_elements(p_codigos) e));
    for c in select * from jsonb_array_elements(p_codigos) loop
        v_cid    := (c ->> 'id')::bigint;
        v_barras := c ->> 'codigo_barras';
        v_elim   := coalesce((c ->> 'eliminado')::boolean, false);
        v_princ  := coalesce((c ->> 'es_principal')::boolean, false);
        if not v_elim then
            select id, producto_id into v_otro from producto_codigos where codigo_barras = v_barras and not eliminado and id <> v_cid limit 1;
            if found then
                v_elim := true; v_perdio := true;
                if not exists (select 1 from producto_codigos where id = v_cid and eliminado) then
                    perform _conflicto('producto_codigos', v_cid, 'codigo_barras_duplicado',
                        format('El codigo %s ya pertenece al producto %s (primero gana): el codigo %s del producto %s quedo desactivado',
                               v_barras, v_otro.producto_id, v_cid, p_producto), p_origen, c);
                end if;
            end if;
        end if;
        if v_elim then v_princ := false; end if;
        if v_princ then
            update producto_codigos set es_principal = false where producto_id = p_producto and id <> v_cid and es_principal;
        end if;
        insert into producto_codigos (id, producto_id, codigo_barras, descripcion_presentacion, factor_conversion,
                                      precio_venta_centavos, es_principal, eliminado)
        values (v_cid, p_producto, v_barras, c ->> 'descripcion_presentacion', coalesce((c ->> 'factor_conversion')::numeric, 1),
                nullif(c ->> 'precio_venta_centavos', '')::bigint, v_princ, v_elim)
        on conflict (id) do update set producto_id = excluded.producto_id, codigo_barras = excluded.codigo_barras,
            descripcion_presentacion = excluded.descripcion_presentacion, factor_conversion = excluded.factor_conversion,
            precio_venta_centavos = excluded.precio_venta_centavos, es_principal = excluded.es_principal,
            eliminado = excluded.eliminado;
    end loop;
    return v_perdio;
end $$;

-- Productos: alcance 'precios' (solo columnas de precio) o 'ficha' (todo lo demas + hijos). Nunca toca existencias.
create or replace function _aplicar_producto(p_item jsonb, p_ctx jsonb) returns jsonb
language plpgsql as $$
declare
    v_id      bigint := (p_item ->> 'id')::bigint;
    v_origen  integer := (p_ctx ->> 'origen')::integer;
    v_alcance text := coalesce(p_item ->> 'alcance', 'ficha');
    v_datos   jsonb := coalesce(p_item -> 'datos', '{}'::jsonb) || jsonb_build_object('id', (p_item ->> 'id')::bigint);
    v_hijos   jsonb := coalesce(p_item -> 'hijos', '{}'::jsonb);
    v_base    integer := nullif(p_item ->> 'base_version', '')::integer;
    r         productos;
    m         productos;
    v_existe  boolean;
    v_otro    bigint;
    v_mod     boolean := false;
    v_aviso   text;
    v_seq     bigint;
    v_ver     integer;
    v_fam     record;
begin
    if v_alcance not in ('precios', 'ficha') then
        return _res(p_item, 'error', 'alcance_invalido', 'El alcance de un producto es precios o ficha');
    end if;
    select * into r from productos where id = v_id;
    v_existe := found;

    if not v_existe then
        if not _dueno_ok(v_id, p_ctx) then
            return _res(p_item, 'error', 'id_ajeno_inexistente',
                        format('El producto %s no existe en el servidor y su id no pertenece a la terminal %s', v_id, v_origen));
        end if;
        m := jsonb_populate_record(null::productos, v_datos);
    elsif v_alcance = 'ficha' then
        m := jsonb_populate_record(null::productos, to_jsonb(r) || (v_datos - _cols_servidor()));
    end if;

    -- Misma variante (familia + presentacion + sabor) ya viva en otro producto: no tumba el lote, queda como conflicto
    if (not v_existe or v_alcance = 'ficha') and not m.eliminado then
        select id into v_otro from productos
        where id <> v_id and not eliminado and familia_id = m.familia_id
          and coalesce(lower(presentacion), '') = coalesce(lower(m.presentacion), '')
          and coalesce(lower(sabor), '') = coalesce(lower(m.sabor), '')
        limit 1;
        if found then
            perform _conflicto('productos', v_id, 'variante_duplicada',
                format('El producto %s choca con el %s (misma familia, presentacion y sabor); no se aplico', v_id, v_otro), v_origen, v_datos);
            perform _conflicto('productos', v_otro, 'variante_duplicada',
                format('El producto %s (otra caja) quiso ser la misma variante que este', v_id), v_origen);
            return _res(p_item, 'conflicto', 'variante_duplicada',
                        format('Ya existe el producto %s con la misma familia, presentacion y sabor', v_otro));
        end if;
    end if;

    if not v_existe then
        perform _insertar('productos', v_datos, jsonb_build_object('origen_terminal', v_origen));
        v_ver := 1;
    elsif v_alcance = 'precios' then
        if v_base is not null and v_base <> r.version_precios then
            perform _conflicto('productos', v_id, 'precio_concurrente',
                format('Precio del producto %s: la caja edito la version %s y el servidor ya iba en la %s (gano el ultimo)', v_id, v_base, r.version_precios),
                v_origen, v_datos);
            v_aviso := 'precio_concurrente';
        end if;
        perform _actualizar('productos', v_id, v_datos,
            array['precio_costo_centavos', 'precio_venta_centavos', 'precio_mayoreo_centavos', 'cantidad_mayoreo', 'actualizado_en']);
        update productos set version_precios = version_precios + 1, origen_terminal = v_origen, recibido_en = now() where id = v_id;
        v_ver := r.version_precios + 1;
    else
        if v_base is not null and v_base <> r.version_ficha then
            perform _conflicto('productos', v_id, 'ficha_concurrente',
                format('Ficha del producto %s: la caja edito la version %s y el servidor ya iba en la %s (gano el ultimo)', v_id, v_base, r.version_ficha),
                v_origen, v_datos);
            v_aviso := 'ficha_concurrente';
        end if;
        perform _actualizar('productos', v_id, v_datos,
            array['familia_id', 'presentacion_cantidad', 'presentacion_unidad', 'presentacion', 'sabor', 'inventario_minimo',
                  'inventario_maximo', 'es_acceso_rapido', 'activo', 'eliminado', 'actualizado_en']);
        update productos set version_ficha = version_ficha + 1, origen_terminal = v_origen, recibido_en = now() where id = v_id;
        v_ver := r.version_ficha + 1;
    end if;

    -- Hijos del agregado (solo con ficha o al crear): conjunto completo que reemplaza al anterior
    if not v_existe or v_alcance = 'ficha' then
        if v_hijos ? 'impuestos' then
            delete from producto_impuestos where producto_id = v_id;
            perform _insertar('producto_impuestos', v_hijos -> 'impuestos', jsonb_build_object('producto_id', v_id));
        end if;
        if v_hijos ? 'proveedores' then
            delete from producto_proveedores where producto_id = v_id;
            perform _insertar('producto_proveedores', _mapear_arr(v_hijos -> 'proveedores', 'proveedor_id', 'proveedores'),
                              jsonb_build_object('producto_id', v_id));
        end if;
        if v_hijos ? 'componentes' then
            delete from producto_componentes where paquete_id = v_id;
            perform _insertar('producto_componentes', v_hijos -> 'componentes', jsonb_build_object('paquete_id', v_id));
        end if;
        if v_hijos ? 'promociones' then
            delete from promociones_cantidad where producto_id = v_id;
            perform _insertar('promociones_cantidad', v_hijos -> 'promociones', jsonb_build_object('producto_id', v_id));
        end if;
        if v_hijos ? 'codigos' then
            if _sync_codigos(v_id, v_hijos -> 'codigos', v_origen) then v_mod := true; end if;
        end if;

        -- Variante viva hacia una familia dada de baja por otra caja (p. ej. por quedar vacia): la familia revive
        if not m.eliminado then
            select id, eliminado into v_fam from productos_familia where id = m.familia_id;
            if found and v_fam.eliminado then
                update productos_familia set eliminado = false, activo = true, version = version + 1,
                       origen_terminal = v_origen, recibido_en = now() where id = m.familia_id;
                perform _registrar('productos_familia', m.familia_id, null, v_origen, true);
                perform _conflicto('productos_familia', m.familia_id, 'familia_revivida',
                    format('El producto %s volvio a usar la familia %s que otra caja habia dado de baja: se reactivo', v_id, m.familia_id), v_origen);
            end if;
        end if;
    end if;

    v_seq := _registrar('productos', v_id, null, v_origen, v_mod);
    return _res(p_item, 'ok', null, null, v_seq, v_ver, null, v_aviso);
end $$;

-- Tablas de referencia (roles, permisos, impuestos, cajas, ...): solo la carga inicial con service_role
create or replace function _aplicar_referencia(p_tabla text, p_item jsonb, p_ctx jsonb) returns jsonb
language plpgsql as $$
declare
    v_datos jsonb := coalesce(p_item -> 'datos', '{}'::jsonb);
    v_cols  text;
    v_set   text;
    v_pk    text := case p_tabla when 'rol_permisos' then 'rol_id, permiso_id' else 'id' end;
begin
    if not coalesce((p_ctx ->> 'servicio')::boolean, false) then
        return _res(p_item, 'error', 'solo_carga_inicial', format('La tabla %s solo la carga el administrador (service_role)', p_tabla));
    end if;
    select string_agg(quote_ident(c), ', ') into v_cols from unnest(_cols(p_tabla, v_datos)) c;
    select string_agg(format('%I = excluded.%I', c, c), ', ') into v_set from unnest(_cols(p_tabla, v_datos)) c
    where c <> all (string_to_array(replace(v_pk, ' ', ''), ','));
    execute format('insert into %I (%s) select %s from jsonb_populate_record(null::%I, $1) on conflict (%s) %s',
                   p_tabla, v_cols, v_cols, p_tabla, v_pk,
                   case when v_set is null then 'do nothing' else 'do update set ' || v_set end)
        using v_datos;
    return _res(p_item, 'ok');
end $$;

-- ---------------------------------------------------------------------
-- sync_push
-- ---------------------------------------------------------------------
create or replace function sync_push(p_lote jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
    v_servicio boolean := jwt_es_servicio();
    v_term     integer := case when jwt_es_servicio() then null else jwt_terminal_id() end;
    v_origen   integer;
    v_eventos  jsonb;
    v_ctx      jsonb;
    v_epoca    text := nullif(p_lote ->> 'epoca', '');
    v_prev_epoca text;
    v_epoca_cambio boolean := false;
    v_item     jsonb;
    v_idx      integer;
    v_res      jsonb;
    v_resultados jsonb := '[]'::jsonb;
    v_estado   text;
    v_msg      text;
    v_n_ok integer := 0; v_n_dup integer := 0; v_n_conf integer := 0; v_n_err integer := 0;
begin
    if p_lote is null or jsonb_typeof(p_lote -> 'eventos') is distinct from 'array' then
        raise exception 'El lote debe traer un arreglo "eventos"' using errcode = '22023';
    end if;
    v_eventos := p_lote -> 'eventos';
    if jsonb_array_length(v_eventos) > 200 then
        raise exception 'Un lote admite como maximo 200 eventos (llegaron %)', jsonb_array_length(v_eventos) using errcode = '22023';
    end if;
    v_origen := coalesce(v_term, nullif(p_lote ->> 'terminal_origen', '')::integer, 0);
    if v_origen < 0 or v_origen > 8191 then
        raise exception 'terminal_origen fuera de rango' using errcode = '22023';
    end if;
    v_ctx := jsonb_build_object('origen', v_origen, 'servicio', v_servicio,
        'desfase', coalesce(nullif(p_lote ->> 'desfase_reloj_seg', '')::integer, 0),
        'caja_id', p_lote -> 'caja_id', 'serie', p_lote -> 'serie');

    -- Un solo escritor a la vez: el orden de confirmacion coincide con servidor_seq
    perform pg_advisory_xact_lock(7340251);

    if v_term is not null then
        select epoca into v_prev_epoca from sync_terminales where terminal_id = v_term;
        insert into sync_terminales (terminal_id, epoca, desfase_reloj_seg) values (v_term, v_epoca, (v_ctx ->> 'desfase')::integer)
        on conflict (terminal_id) do update set epoca = coalesce(excluded.epoca, sync_terminales.epoca),
            desfase_reloj_seg = excluded.desfase_reloj_seg, ultimo_contacto = now();
        if v_epoca is not null and v_prev_epoca is not null and v_prev_epoca <> v_epoca then
            v_epoca_cambio := true;
            perform _conflicto('sync_terminales', v_term, 'epoca_nueva',
                format('La terminal %s cambio de epoca (%s -> %s): restauro un respaldo; revisar sus contadores', v_term, v_prev_epoca, v_epoca), v_term);
        end if;
    end if;

    v_idx := 0;
    for v_item in select e from jsonb_array_elements(v_eventos) e loop
        begin
            case v_item ->> 'tabla'
                when 'tickets'              then v_res := _aplicar_ticket(v_item, v_ctx);
                when 'devoluciones'         then v_res := _aplicar_devolucion(v_item, v_ctx);
                when 'turnos_caja'          then v_res := _aplicar_turno(v_item, v_ctx);
                when 'movimientos_caja'     then v_res := _aplicar_plano('movimientos_caja', v_item, v_ctx);
                when 'abonos_clientes'      then v_res := _aplicar_plano('abonos_clientes', v_item, v_ctx);
                when 'historial_inventario' then v_res := _aplicar_kardex(v_item, v_ctx);
                when 'productos'            then v_res := _aplicar_producto(v_item, v_ctx);
                when 'marcas'               then v_res := _aplicar_catalogo('marcas', v_item, v_ctx);
                when 'departamentos'        then v_res := _aplicar_catalogo('departamentos', v_item, v_ctx);
                when 'proveedores'          then v_res := _aplicar_catalogo('proveedores', v_item, v_ctx);
                when 'productos_familia'    then v_res := _aplicar_catalogo('productos_familia', v_item, v_ctx);
                when 'clientes'             then v_res := _aplicar_catalogo('clientes', v_item, v_ctx);
                when 'usuarios'             then v_res := _aplicar_catalogo('usuarios', v_item, v_ctx);
                when 'ajustes'              then v_res := _aplicar_ajuste(v_item, v_ctx);
                when 'roles' then v_res := _aplicar_referencia('roles', v_item, v_ctx);
                when 'permisos' then v_res := _aplicar_referencia('permisos', v_item, v_ctx);
                when 'rol_permisos' then v_res := _aplicar_referencia('rol_permisos', v_item, v_ctx);
                when 'unidades_medida' then v_res := _aplicar_referencia('unidades_medida', v_item, v_ctx);
                when 'impuestos' then v_res := _aplicar_referencia('impuestos', v_item, v_ctx);
                when 'cajas' then v_res := _aplicar_referencia('cajas', v_item, v_ctx);
                else v_res := _res(v_item, 'error', 'tabla_desconocida', format('La tabla "%s" no se sincroniza', v_item ->> 'tabla'));
            end case;
        exception when others then
            -- La subtransaccion de este evento ya se revirtio (incluidos sus servidor_seq): el resto del lote sigue
            get stacked diagnostics v_estado = returned_sqlstate, v_msg = message_text;
            v_res := _res(v_item, 'error', 'excepcion', format('%s (SQLSTATE %s)', v_msg, v_estado));
            perform _conflicto(coalesce(v_item ->> 'tabla', '?'), nullif(v_item ->> 'id', '')::bigint, 'error_inesperado',
                               format('%s (SQLSTATE %s)', v_msg, v_estado), v_origen);
        end;
        v_res := v_res || jsonb_build_object('indice', v_idx);
        case v_res ->> 'resultado'
            when 'ok' then v_n_ok := v_n_ok + 1;
            when 'duplicado_ok' then v_n_dup := v_n_dup + 1;
            when 'conflicto' then v_n_conf := v_n_conf + 1;
            else v_n_err := v_n_err + 1;
        end case;
        v_resultados := v_resultados || v_res;
        v_idx := v_idx + 1;
    end loop;

    return jsonb_build_object(
        'ultimo_seq', (select ultimo from sync_secuencia where id = 1),
        'epoca_cambio', v_epoca_cambio,
        'resumen', jsonb_build_object('ok', v_n_ok, 'duplicado_ok', v_n_dup, 'conflicto', v_n_conf, 'error', v_n_err),
        'resultados', v_resultados);
end $$;

-- ---------------------------------------------------------------------
-- sync_pull
-- ---------------------------------------------------------------------
-- Estado actual de una fila raiz con su agregado ({fila, hijos}); null si ya no existe (purgada)
create or replace function _fila_json(p_tabla text, p_fila bigint, p_clave text) returns jsonb
language plpgsql stable as $$
declare v jsonb;
begin
    case p_tabla
        when 'tickets' then
            select jsonb_build_object('fila', to_jsonb(t) - 'payload_hash', 'hijos', jsonb_build_object(
                'detalles', coalesce((select jsonb_agg(to_jsonb(d) || jsonb_build_object(
                        'impuestos',   coalesce((select jsonb_agg(to_jsonb(i)) from ticket_detalle_impuestos i where i.ticket_detalle_id = d.id), '[]'::jsonb),
                        'componentes', coalesce((select jsonb_agg(to_jsonb(c)) from ticket_detalle_componentes c where c.ticket_detalle_id = d.id), '[]'::jsonb))
                        order by d.id) from ticket_detalles d where d.ticket_id = t.id), '[]'::jsonb),
                'pagos', coalesce((select jsonb_agg(to_jsonb(p) order by p.id) from ticket_pagos p where p.ticket_id = t.id), '[]'::jsonb)))
            into v from tickets t where t.id = p_fila;
        when 'devoluciones' then
            select jsonb_build_object('fila', to_jsonb(t) - 'payload_hash', 'hijos', jsonb_build_object(
                'detalles', coalesce((select jsonb_agg(to_jsonb(d) order by d.id) from devolucion_detalles d where d.devolucion_id = t.id), '[]'::jsonb)))
            into v from devoluciones t where t.id = p_fila;
        when 'productos' then
            select jsonb_build_object('fila', to_jsonb(t), 'hijos', jsonb_build_object(
                'codigos',      coalesce((select jsonb_agg(to_jsonb(x) order by x.id) from producto_codigos x where x.producto_id = t.id), '[]'::jsonb),
                'impuestos',    coalesce((select jsonb_agg(to_jsonb(x)) from producto_impuestos x where x.producto_id = t.id), '[]'::jsonb),
                'proveedores',  coalesce((select jsonb_agg(to_jsonb(x)) from producto_proveedores x where x.producto_id = t.id), '[]'::jsonb),
                'componentes',  coalesce((select jsonb_agg(to_jsonb(x)) from producto_componentes x where x.paquete_id = t.id), '[]'::jsonb),
                'promociones',  coalesce((select jsonb_agg(to_jsonb(x) order by x.id) from promociones_cantidad x where x.producto_id = t.id), '[]'::jsonb)))
            into v from productos t where t.id = p_fila;
        when 'usuarios' then
            select jsonb_build_object('fila', to_jsonb(t), 'hijos', jsonb_build_object(
                'permisos', coalesce((select jsonb_agg(to_jsonb(x)) from usuario_permisos x where x.usuario_id = t.id), '[]'::jsonb)))
            into v from usuarios t where t.id = p_fila;
        when 'ajustes' then
            select jsonb_build_object('fila', to_jsonb(t)) into v from ajustes t where t.clave = p_clave;
        when 'existencias' then
            select jsonb_build_object('fila', to_jsonb(t)) into v from existencias t where t.producto_id = p_fila;
        when 'marcas' then select jsonb_build_object('fila', to_jsonb(t)) into v from marcas t where t.id = p_fila;
        when 'departamentos' then select jsonb_build_object('fila', to_jsonb(t)) into v from departamentos t where t.id = p_fila;
        when 'proveedores' then select jsonb_build_object('fila', to_jsonb(t)) into v from proveedores t where t.id = p_fila;
        when 'productos_familia' then select jsonb_build_object('fila', to_jsonb(t)) into v from productos_familia t where t.id = p_fila;
        when 'clientes' then select jsonb_build_object('fila', to_jsonb(t)) into v from clientes t where t.id = p_fila;
        when 'turnos_caja' then select jsonb_build_object('fila', to_jsonb(t) - 'payload_hash') into v from turnos_caja t where t.id = p_fila;
        when 'movimientos_caja' then select jsonb_build_object('fila', to_jsonb(t) - 'payload_hash') into v from movimientos_caja t where t.id = p_fila;
        when 'abonos_clientes' then select jsonb_build_object('fila', to_jsonb(t) - 'payload_hash') into v from abonos_clientes t where t.id = p_fila;
        when 'historial_inventario' then select jsonb_build_object('fila', to_jsonb(t) - 'payload_hash') into v from historial_inventario t where t.id = p_fila;
        when 'sync_alias' then select jsonb_build_object('fila', to_jsonb(t)) into v from sync_alias t where t.id = p_fila;
        else v := null;
    end case;
    return v;
end $$;

create or replace function sync_pull(p_desde_seq bigint default 0, p_limite integer default 500,
                                     p_incluir_propios boolean default false) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
    v_servicio boolean := jwt_es_servicio();
    v_term     integer := case when jwt_es_servicio() then null else jwt_terminal_id() end;
    v_desde    bigint := greatest(coalesce(p_desde_seq, 0), 0);
    v_lim      integer := least(greatest(coalesce(p_limite, 500), 1), 500);
    v_purgado  bigint;
    v_ultimo   bigint;
    v_cambios  jsonb;
    v_ref      jsonb := null;
begin
    select seq_purgado_hasta into v_purgado from sync_mantenimiento where id = 1;
    -- Cursor anterior a una purga: faltarian cambios que ya no existen; la caja debe bajar el catalogo completo
    if v_desde > 0 and v_desde < v_purgado then
        return jsonb_build_object('requiere_resincronizacion_catalogo', true, 'ultimo_seq', v_desde, 'hay_mas', false,
                                  'cambios', '[]'::jsonb, 'conflictos_pendientes', '[]'::jsonb);
    end if;

    -- El cursor cubre TODA la pagina (tambien lo que no se entrega: propios, renglones ya superados por uno mas nuevo)
    select coalesce(max(servidor_seq), v_desde) into v_ultimo
    from (select servidor_seq from sync_log where servidor_seq > v_desde order by servidor_seq limit v_lim) s;

    select coalesce(jsonb_agg(jsonb_build_object('servidor_seq', p.servidor_seq, 'tabla', p.tabla, 'id', p.fila_id, 'clave', p.clave,
                       'origen_terminal', p.origen_terminal, 'modificado_servidor', p.modificado_servidor) || f.cuerpo
                    order by p.servidor_seq), '[]'::jsonb)
    into v_cambios
    from sync_log p
    cross join lateral (select _fila_json(p.tabla, p.fila_id, p.clave) as cuerpo) f
    where p.servidor_seq > v_desde and p.servidor_seq <= v_ultimo
      and f.cuerpo is not null
      and not exists (select 1 from sync_log n where n.tabla = p.tabla and n.llave = p.llave and n.servidor_seq > p.servidor_seq)
      and (p_incluir_propios or v_term is null or p.origen_terminal <> v_term or p.modificado_servidor
           or p.tabla in ('existencias', 'sync_alias'));

    if v_desde = 0 then
        v_ref := jsonb_build_object(
            'roles', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from roles x),
            'permisos', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from permisos x),
            'rol_permisos', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from rol_permisos x),
            'unidades_medida', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from unidades_medida x),
            'impuestos', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from impuestos x),
            'cajas', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from cajas x));
    end if;

    return jsonb_strip_nulls(jsonb_build_object(
        'ultimo_seq', v_ultimo,
        'hay_mas', exists (select 1 from sync_log where servidor_seq > v_ultimo),
        'cambios', v_cambios,
        'referencia', v_ref,
        'conflictos_pendientes', (select coalesce(jsonb_agg(to_jsonb(c) order by c.id), '[]'::jsonb)
                                  from (select id, tabla, fila_id, tipo, detalle, creado_en, origen_terminal
                                        from sync_conflictos where not resuelto order by id desc limit 200) c)));
end $$;

-- ---------------------------------------------------------------------
-- sync_estado_terminal / sync_uso_espacio / sync_resolver_conflicto
-- ---------------------------------------------------------------------
create or replace function sync_estado_terminal() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
    v_term   integer := jwt_terminal_id();
    v_desde  bigint := v_term::bigint << 40;
    v_hasta  bigint := (v_term::bigint + 1) << 40;
    t        text;
    v_max    bigint;
    v_hwm    bigint;
    v_out    jsonb := '{}'::jsonb;
begin
    foreach t in array array['departamentos','marcas','proveedores','productos_familia','productos','producto_codigos',
                             'promociones_cantidad','clientes','turnos_caja','movimientos_caja','abonos_clientes','tickets',
                             'ticket_detalles','ticket_pagos','devoluciones','devolucion_detalles','historial_inventario'] loop
        execute format('select max(id) from %I where id >= $1 and id < $2', t) into v_max using v_desde, v_hasta;
        select maximo into v_hwm from sync_maximos where terminal_id = v_term and tabla = t;
        v_max := greatest(v_max, v_hwm);
        v_out := v_out || jsonb_build_object(t, jsonb_build_object('max_id', v_max, 'contador', v_max - v_desde));
    end loop;
    return jsonb_build_object('terminal_id', v_term, 'ahora', now(),
        'epoca', (select epoca from sync_terminales where terminal_id = v_term),
        'maximos', v_out);
end $$;

create or replace function sync_uso_espacio() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
    v_bytes  bigint := pg_database_size(current_database());
    v_limite bigint := 524288000;       -- 500 MB del plan gratuito
    v_pct    numeric;
begin
    perform jwt_terminal_id();
    v_pct := round(100.0 * v_bytes / v_limite, 2);
    return jsonb_build_object(
        'db_bytes', v_bytes, 'limite_bytes', v_limite, 'porcentaje_usado', v_pct, 'alerta_70', v_pct >= 70,
        'filas_aprox', (select coalesce(jsonb_object_agg(s.relname, greatest(s.n_live_tup, 0)), '{}'::jsonb)
                        from pg_stat_user_tables s
                        where s.schemaname = 'public' and s.relname in ('tickets','ticket_detalles','ticket_pagos','devoluciones',
                            'historial_inventario','productos','productos_familia','producto_codigos','clientes','existencias',
                            'resumen_ventas_dia','resumen_producto_dia','sync_log','sync_conflictos')));
end $$;

create or replace function sync_resolver_conflicto(p_id bigint) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
    perform jwt_terminal_id();
    update sync_conflictos set resuelto = true where id = p_id and not resuelto;
    return found;
end $$;

-- ---------------------------------------------------------------------
-- Permisos: solo cajas autenticadas (y el administrador). anon nunca; los helpers solo los usa el servidor.
-- ---------------------------------------------------------------------
do $$
declare f text;
begin
    for f in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname like '\_%' loop
        execute format('revoke all on function %s from public, anon, authenticated', f);
    end loop;
end $$;

revoke all on function sync_push(jsonb), sync_pull(bigint, integer, boolean), sync_estado_terminal(), sync_uso_espacio(),
                       sync_resolver_conflicto(bigint) from public, anon;
grant execute on function sync_push(jsonb), sync_pull(bigint, integer, boolean), sync_estado_terminal(), sync_uso_espacio(),
                          sync_resolver_conflicto(bigint) to authenticated, service_role;
