-- Two equal-sized teams. Round points stay on this game's board.
begin;
create table if not exists teamqr_private.survey_v2 (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  a bigint not null references public.teams(id) on delete cascade,
  b bigint not null references public.teams(id) on delete cascade,
  key_a uuid unique not null default gen_random_uuid(),
  key_b uuid unique not null default gen_random_uuid(),
  names text[] not null,
  totals integer[] not null default '{0,0}',
  phase text not null default 'lobby',
  round_no integer not null default 0,
  rev integer not null default 0,
  question text,
  answers jsonb not null default '[]',
  active integer,
  buzzer integer,
  winner integer,
  strikes integer not null default 0,
  pot integer not null default 0,
  expires_at timestamptz not null default clock_timestamp()+interval '8 hours',
  check(a<>b)
);
create index if not exists survey_a on teamqr_private.survey_v2(a);
create index if not exists survey_b on teamqr_private.survey_v2(b);
create index if not exists survey_place on teamqr_private.survey_v2(restaurant_id);
create index if not exists survey_expiry on teamqr_private.survey_v2(expires_at);
alter table teamqr_private.survey_v2 enable row level security;
revoke all on teamqr_private.survey_v2 from public,anon,authenticated;

create or replace function teamqr_private.survey_display(g teamqr_private.survey_v2,side_no integer)
returns jsonb language plpgsql set search_path='' as $$
declare outdata jsonb; shown jsonb;
begin
  if g.id is null then raise exception 'الغرفة غير متاحة. اطلب رابطًا جديدًا.'; end if;
  if g.expires_at<=clock_timestamp() then g.phase:='closed'; end if;
  select coalesce(jsonb_agg(case
      when side_no=0 or (entry->>'revealed')::boolean then entry
      else '{"revealed":false}'::jsonb end order by n),'[]'::jsonb)
    into shown from jsonb_array_elements(g.answers) with ordinality as a(entry,n);
  outdata:=jsonb_build_object('names',g.names,'totals',g.totals,'phase',g.phase,'rev',g.rev,
    'round',g.round_no,'question',g.question,'answers',shown,'buzzer',g.buzzer,
    'winner',g.winner,'active',g.active,'strikes',g.strikes,'pot',g.pot,'side',side_no);
  if side_no=0 then
    return outdata || jsonb_build_object('id',g.id,'key_a',g.key_a,'key_b',g.key_b);
  end if;
  return outdata;
end $$;
revoke all on function teamqr_private.survey_display(teamqr_private.survey_v2,integer) from public,anon,authenticated;

create or replace function teamqr_private.survey_control(p_room uuid,p_action text,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  g teamqr_private.survey_v2;
  ta public.teams; tb public.teams;
  who uuid:=auth.uid();
  opts jsonb;
  idx integer;
  side_no integer;
begin
  if who is null or public.is_admin() is not true then raise exception 'يلزم تسجيل دخول المشرف'; end if;
  if p_action='create' then
    select * into ta from public.teams where id=(p_payload->>'a')::bigint;
    select * into tb from public.teams where id=(p_payload->>'b')::bigint;
    if ta.id is null or tb.id is null or ta.id=tb.id or ta.restaurant_id<>tb.restaurant_id
        or ta.people_count is distinct from tb.people_count or coalesce(ta.people_count,0)<1 then
      raise exception 'اختر فريقين مختلفين ومتساويين في العدد من المطعم نفسه';
    end if;
    delete from teamqr_private.survey_v2 where expires_at<=clock_timestamp();
    insert into teamqr_private.survey_v2(owner_id,restaurant_id,a,b,names) values
      (who,ta.restaurant_id,ta.id,tb.id,array['#'||ta.team_number||' — '||ta.team_name,'#'||tb.team_number||' — '||tb.team_name])
      returning * into g;
    return teamqr_private.survey_display(g,0);
  end if;
  if p_action='state' then
    select * into g from teamqr_private.survey_v2 where id=p_room and owner_id=who;
  else
    select * into g from teamqr_private.survey_v2 where id=p_room and owner_id=who for update;
  end if;
  if not found or p_action='state' or g.phase='closed' or g.expires_at<=clock_timestamp() then
    return teamqr_private.survey_display(g,0);
  end if;
  -- A repeated click from a stale screen must never count a second mistake or award.
  if (p_payload->>'rev')::integer is distinct from g.rev then return teamqr_private.survey_display(g,0); end if;
  if p_action='start' and g.phase in ('lobby','done') then
    opts:=p_payload->'answers';
    g.question:=btrim(p_payload->>'question');
    if coalesce(length(g.question),0) not between 1 and 300 or jsonb_typeof(opts) is distinct from 'array'
       or jsonb_array_length(opts) not between 2 and 12
       or exists(select from jsonb_array_elements(opts) as a(x)
                 where coalesce(length(btrim(x->>'text')),0) not between 1 and 150
                   or coalesce(x->>'points','') !~ '^[1-9][0-9]{0,3}$')
       or (select count(distinct lower(btrim(x->>'text'))) from jsonb_array_elements(opts) as a(x))<>jsonb_array_length(opts)
       then raise exception 'أدخل سؤالًا و٢ إلى ١٢ إجابة مختلفة. نقاط كل إجابة من ١ إلى ٩٩٩٩.'; end if;
    select jsonb_agg(jsonb_build_object('text',btrim(x->>'text'),'points',(x->>'points')::integer,'revealed',false) order by n)
      into g.answers from jsonb_array_elements(opts) with ordinality as a(x,n);
    g.phase:='buzz';g.round_no:=g.round_no+1;g.pot:=0;g.strikes:=0;g.winner:=null;g.buzzer:=null;g.active:=null;
  elsif p_action='reset_buzz' and g.phase='buzz' then
    g.buzzer:=null;
  elsif p_action='choose' and g.phase='buzz' and g.buzzer is not null then
    side_no:=(p_payload->>'side')::integer;
    if coalesce(side_no,0) not in (1,2) then raise exception 'الفريق غير صالح'; end if;
    g.active:=side_no;g.phase:='play';
  elsif p_action='wrong' and g.phase in ('play','steal') then
    if g.phase='steal' then g.winner:=g.active;
    else
      g.strikes:=g.strikes+1;
      if g.strikes>=3 then g.phase:='steal'; end if;
    end if;
  elsif p_action='reveal' and g.phase in ('play','steal') then
    idx:=(p_payload->>'index')::integer;
    if idx is null or idx<0 or idx>=jsonb_array_length(g.answers) or (g.answers->idx->>'revealed')::boolean
      then raise exception 'اختر إجابة مخفية'; end if;
    g.pot:=g.pot+(g.answers->idx->>'points')::integer;
    g.answers:=jsonb_set(g.answers,array[idx::text,'revealed'],'true');
    if g.phase='steal' then g.winner:=3-g.active;
    elsif not exists(select from jsonb_array_elements(g.answers) as a(x) where not (x->>'revealed')::boolean)
      then g.winner:=g.active; end if;
  elsif p_action='close' then
    g.phase:='closed';
  else
    raise exception 'الإجراء غير متاح الآن';
  end if;
  if g.winner is not null and g.phase in ('play','steal') then
    g.totals[g.winner]:=g.totals[g.winner]+g.pot;
    g.phase:='done';
  end if;
  update teamqr_private.survey_v2 set round_no=g.round_no,phase=g.phase,totals=g.totals,question=g.question,
    answers=g.answers,active=g.active,buzzer=g.buzzer,winner=g.winner,strikes=g.strikes,pot=g.pot,rev=g.rev+1
    where id=g.id returning * into g;
  return teamqr_private.survey_display(g,0);
end $$;

create or replace function teamqr_private.survey_press(p_key uuid,p_buzz boolean,p_rev integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare g teamqr_private.survey_v2; side_no integer;
begin
  if p_buzz then
    select * into g from teamqr_private.survey_v2 where key_a=p_key or key_b=p_key for update;
  else
    select * into g from teamqr_private.survey_v2 where key_a=p_key or key_b=p_key;
  end if;
  side_no:=case when p_key=g.key_a then 1 else 2 end;
  if p_buzz and g.phase='buzz' and g.buzzer is null and p_rev=g.rev and g.expires_at>clock_timestamp() then
    update teamqr_private.survey_v2 set buzzer=side_no,rev=rev+1 where id=g.id returning * into g;
  end if;
  return teamqr_private.survey_display(g,side_no);
end $$;

create or replace function public.teamqr_survey_v2_host(p_room uuid,p_action text,p_payload jsonb)
returns jsonb language sql security invoker set search_path='' as $$
 select teamqr_private.survey_control(p_room,p_action,p_payload)
$$;
create or replace function public.teamqr_survey_v2_player(p_key uuid,p_buzz boolean,p_rev integer)
returns jsonb language sql security invoker set search_path='' as $$
 select teamqr_private.survey_press(p_key,p_buzz,p_rev)
$$;
revoke all on function public.teamqr_survey_v2_host(uuid,text,jsonb),teamqr_private.survey_control(uuid,text,jsonb),
  public.teamqr_survey_v2_player(uuid,boolean,integer),teamqr_private.survey_press(uuid,boolean,integer)
  from public,anon,authenticated;
grant execute on function public.teamqr_survey_v2_host(uuid,text,jsonb),teamqr_private.survey_control(uuid,text,jsonb)
  to authenticated;
grant execute on function public.teamqr_survey_v2_player(uuid,boolean,integer),teamqr_private.survey_press(uuid,boolean,integer)
  to anon,authenticated;
notify pgrst,'reload schema';
commit;
