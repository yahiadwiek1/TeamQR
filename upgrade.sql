-- Team QR v2 | Run in Supabase SQL Editor as postgres. Back up first.
begin;
alter table public.restaurants add column if not exists active boolean not null default true;
alter table public.teams add column if not exists members text[] not null default array[]::text[];
create index if not exists teamqr_teams_restaurant_idx on public.teams(restaurant_id);
alter table public.restaurants enable row level security;
alter table public.teams enable row level security;
alter table public.admin_users enable row level security;
revoke all on public.admin_users from public, anon, authenticated;
create schema if not exists teamqr_private;
revoke all on schema teamqr_private from public, anon, authenticated;
grant usage on schema teamqr_private to anon, authenticated;
create or replace function teamqr_private.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
 select exists(select 1 from public.admin_users a where a.user_id = (select auth.uid()));
$$;
revoke all on function teamqr_private.is_admin() from public, anon, authenticated;
grant execute on function teamqr_private.is_admin() to authenticated;
create or replace function public.is_admin() returns boolean
language sql stable security invoker set search_path = '' as $$ select teamqr_private.is_admin(); $$;
revoke all on function public.is_admin() from public, anon, authenticated;
grant execute on function public.is_admin() to authenticated;
-- Reset policies for the two application tables only.
do $$ declare p record; begin
 for p in select tablename, policyname from pg_policies where schemaname='public' and tablename in ('restaurants','teams') loop
 execute format('drop policy %I on public.%I',p.policyname,p.tablename);
 end loop;
end $$;
revoke all on public.restaurants, public.teams from public, anon, authenticated;
grant select on public.restaurants, public.teams to authenticated;
grant insert(name) on public.restaurants to authenticated;
grant update(name,active) on public.restaurants to authenticated;
grant update(points) on public.teams to authenticated;
create policy teamqr_restaurants_read on public.restaurants for select to authenticated using ((select public.is_admin()));
create policy teamqr_restaurants_create on public.restaurants for insert to authenticated with check ((select public.is_admin()));
create policy teamqr_restaurants_edit on public.restaurants for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy teamqr_teams_read on public.teams for select to authenticated using ((select public.is_admin()));
create policy teamqr_teams_points on public.teams for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
-- Public lookup: only a holder of an individual QR token gets the restaurant name/status.
create or replace function teamqr_private.lookup(p_qr_token uuid)
returns table(id uuid,name text,active boolean) language sql stable security definer set search_path = '' as $$
 select r.id,r.name,r.active from public.restaurants r where r.qr_token=p_qr_token;
$$;
revoke all on function teamqr_private.lookup(uuid) from public, anon, authenticated;
grant execute on function teamqr_private.lookup(uuid) to anon, authenticated;
create or replace function public.teamqr_lookup(p_qr_token uuid)
returns table(id uuid,name text,active boolean) language sql stable security invoker set search_path = '' as $$ select * from teamqr_private.lookup(p_qr_token); $$;
revoke all on function public.teamqr_lookup(uuid) from public, anon, authenticated;
grant execute on function public.teamqr_lookup(uuid) to anon, authenticated;
-- Public registration deliberately accepts no points or team number from the client.
create or replace function teamqr_private.register(p_qr_token uuid,p_team_name text,p_people_count integer,p_members text[])
returns bigint language plpgsql security definer set search_path = '' as $$
declare rid uuid; enabled boolean; result bigint;
begin
 if p_team_name is null or length(btrim(p_team_name)) not between 1 and 100 then raise exception 'اسم الفريق غير صالح'; end if;
 if p_people_count is null or p_people_count not between 1 and 100 or coalesce(cardinality(p_members),0) <> p_people_count or array_ndims(p_members) is distinct from 1 then raise exception 'عدد الأسماء يجب أن يطابق عدد الأفراد'; end if;
 if exists(select 1 from unnest(p_members) as m(name) where name is null or length(btrim(name)) not between 1 and 100) then raise exception 'تحقق من أسماء الأفراد'; end if;
 select r.id,r.active into rid,enabled from public.restaurants r where r.qr_token=p_qr_token for share;
 if rid is null then raise exception 'رمز QR غير صالح'; end if;
 if not enabled then raise exception 'التسجيل متوقف لهذا المطعم'; end if;
 insert into public.teams(restaurant_id,team_name,people_count,members,points)
 values(rid,btrim(p_team_name),p_people_count,array(select btrim(m.name) from unnest(p_members) as m(name)),0)
 returning team_number into result;
 return result;
end $$;
revoke all on function teamqr_private.register(uuid,text,integer,text[]) from public, anon, authenticated;
grant execute on function teamqr_private.register(uuid,text,integer,text[]) to anon, authenticated;
create or replace function public.teamqr_register(p_qr_token uuid,p_team_name text,p_people_count integer,p_members text[])
returns bigint language sql security invoker set search_path = '' as $$ select teamqr_private.register(p_qr_token,p_team_name,p_people_count,p_members); $$;
revoke all on function public.teamqr_register(uuid,text,integer,text[]) from public, anon, authenticated;
grant execute on function public.teamqr_register(uuid,text,integer,text[]) to anon, authenticated;
-- Close legacy public endpoints, which would bypass the new active/name checks.
do $$ begin
 if to_regprocedure('public.register_team(uuid,text,integer)') is not null then execute 'revoke all on function public.register_team(uuid,text,integer) from public, anon, authenticated'; end if;
 if to_regprocedure('public.get_restaurant_by_qr(uuid)') is not null then execute 'revoke all on function public.get_restaurant_by_qr(uuid) from public, anon, authenticated'; end if;
end $$;
-- Atomic point changes (no lost increments from multiple admins).
create or replace function public.teamqr_points(p_team_id bigint,p_value integer,p_mode text)
returns integer language plpgsql security invoker set search_path = '' as $$
declare result integer;
begin
 if not public.is_admin() then raise exception 'غير مصرح'; end if;
 if p_value is null or p_value not between -1000000 and 1000000 or p_mode is null or p_mode not in ('delta','set') then raise exception 'قيمة غير صالحة'; end if;
 update public.teams set points=case when p_mode='set' then greatest(0,p_value) else greatest(0,least(1000000,points::bigint+p_value))::integer end where id=p_team_id returning points into result;
 if not found then raise exception 'الفريق غير موجود'; end if;
 return result;
end $$;
revoke all on function public.teamqr_points(bigint,integer,text) from public, anon, authenticated;
grant execute on function public.teamqr_points(bigint,integer,text) to authenticated;
-- Delete only empty restaurants. Preserve existing teams and history.
create or replace function teamqr_private.delete_restaurant(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
 if not teamqr_private.is_admin() then raise exception 'غير مصرح'; end if;
 perform 1 from public.restaurants where id=p_id for update;
 if not found then raise exception 'المطعم غير موجود'; end if;
 if exists(select 1 from public.teams where restaurant_id=p_id) then raise exception 'المطعم يحتوي فرقاً؛ أوقف التسجيل بدلاً من الحذف'; end if;
 delete from public.restaurants where id=p_id;
end $$;
revoke all on function teamqr_private.delete_restaurant(uuid) from public, anon, authenticated;
grant execute on function teamqr_private.delete_restaurant(uuid) to authenticated;
create or replace function public.teamqr_delete_restaurant(p_id uuid)
returns void language sql security invoker set search_path = '' as $$ select teamqr_private.delete_restaurant(p_id); $$;
revoke all on function public.teamqr_delete_restaurant(uuid) from public, anon, authenticated;
grant execute on function public.teamqr_delete_restaurant(uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
-- Check that the new columns exist.
select table_name,column_name,data_type from information_schema.columns where table_schema='public' and ((table_name='restaurants' and column_name='active') or (table_name='teams' and column_name='members')) order by table_name;
