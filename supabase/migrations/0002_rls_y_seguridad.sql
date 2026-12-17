-- =====================================================================
-- 0002_rls_y_seguridad.sql  |  RLS denegar-todo + identidad de terminal desde el JWT
--
-- Modelo: las cajas NO leen ni escriben tablas. Solo llaman RPCs SECURITY DEFINER (0003) con su JWT.
--   * Todas las tablas: RLS activo, sin ninguna politica permisiva y sin privilegios para anon/authenticated.
--     Ademas una politica RESTRICTIVA `denegar_todo` (defensa en profundidad: aunque alguien agregue despues
--     una politica permisiva por error, esta sigue cerrando el acceso directo).
--   * `terminal_id` se lee SOLO de auth.jwt() -> app_metadata (lo fija el administrador con la API de
--     administracion; `user_metadata` lo puede editar el propio usuario y jamas se consulta).
--   * service_role (Supabase) omite RLS: se usa solo desde la maquina del administrador (carga inicial,
--     purga, pruebas). Nunca debe estar en una PC de caja (configSync.ts la rechaza).
-- =====================================================================

-- Postgres portable: en Supabase roles, esquema auth y auth.jwt() ya existen y NO se tocan. En un Postgres
-- pelado (o PGlite para las pruebas locales) se crean los roles y un auth.jwt() equivalente, que lee
-- request.jwt.claims igual que PostgREST.
do $$
begin
    if not exists (select 1 from pg_roles where rolname = 'anon')          then create role anon          nologin noinherit; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin noinherit; end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role')  then create role service_role  nologin noinherit bypassrls; end if;
    if to_regprocedure('auth.jwt()') is null then
        execute 'create schema if not exists auth';
        execute $f$
            create function auth.jwt() returns jsonb language sql stable as
            $b$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $b$
        $f$;
        execute 'grant usage on schema auth to anon, authenticated, service_role';
        execute 'grant usage on schema public to anon, authenticated, service_role';
    end if;
end $$;

-- ---------------------------------------------------------------------
-- Helpers de identidad
-- ---------------------------------------------------------------------
-- terminal_id del JWT (0..8191) o 42501. Un usuario sin app_metadata.terminal_id no es una caja autorizada.
create or replace function jwt_terminal_id() returns integer
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
    v text := auth.jwt() -> 'app_metadata' ->> 'terminal_id';
begin
    if v is null or v !~ '^[0-9]{1,4}$' or v::integer > 8191 then
        raise exception 'No autorizado: el JWT no trae app_metadata.terminal_id valido' using errcode = '42501';
    end if;
    return v::integer;
end $$;

create or replace function jwt_es_servicio() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
    select coalesce(auth.jwt() ->> 'role', '') = 'service_role'
$$;

-- Usuarios de la app web (dueño): app_metadata.rol_web = 'dueno'. Las vistas de 0005 lo exigen.
create or replace function jwt_es_web() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
    select coalesce(auth.jwt() ->> 'role', '') = 'service_role'
        or coalesce(auth.jwt() -> 'app_metadata' ->> 'rol_web', '') in ('dueno', 'admin')
$$;

-- ---------------------------------------------------------------------
-- Cerrar el acceso directo: nada de tablas para anon / authenticated, hoy ni a futuro
-- ---------------------------------------------------------------------
alter default privileges in schema public revoke all on tables    from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from public, anon, authenticated;

revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

-- service_role (administrador): en Supabase ya lo tiene; en un Postgres pelado hay que concederlo
grant all on all tables    in schema public to service_role;
grant all on all sequences in schema public to service_role;
alter default privileges in schema public grant all on tables    to service_role;
alter default privileges in schema public grant all on sequences to service_role;

do $$
declare t text;
begin
    for t in select tablename from pg_tables where schemaname = 'public' loop
        execute format('alter table public.%I enable row level security', t);
        execute format('drop policy if exists denegar_todo on public.%I', t);
        execute format('create policy denegar_todo on public.%I as restrictive for all to anon, authenticated using (false) with check (false)', t);
    end loop;
end $$;

-- Las funciones de identidad son internas: las invocan las RPC (definer), no las cajas
revoke all on function jwt_terminal_id(), jwt_es_servicio(), jwt_es_web() from public, anon, authenticated;
grant execute on function jwt_terminal_id(), jwt_es_servicio(), jwt_es_web() to service_role;
-- jwt_es_web() la evalua QUIEN CONSULTA la vista (EXECUTE no usa los permisos del dueno de la vista). Es inocua:
-- solo devuelve si el JWT del que llama trae rol_web. Las demas siguen cerradas.
grant execute on function jwt_es_web() to authenticated;
