-- Team QR v2.1: enable team deletion for authorized admins only.
begin;
alter table public.teams enable row level security;
revoke delete on public.teams from public, anon;
grant delete on public.teams to authenticated;
drop policy if exists teamqr_teams_delete on public.teams;
create policy teamqr_teams_delete on public.teams
  for delete to authenticated using ((select public.is_admin()));
-- Restrictive guard also prevents any other permissive DELETE policy from bypassing admin authorization.
drop policy if exists teamqr_teams_delete_guard on public.teams;
create policy teamqr_teams_delete_guard on public.teams as restrictive
  for delete to authenticated using ((select public.is_admin()));
notify pgrst, 'reload schema';
commit;
select policyname, permissive, cmd, roles, qual from pg_policies
where schemaname='public' and tablename='teams' and cmd='DELETE';
