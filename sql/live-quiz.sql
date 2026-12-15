-- Team QR | Live questions. Run once on the existing Team QR v2 database.
-- No reset of admin policies, teams, scores, or the survey game.
begin;
create schema if not exists teamqr_private;
grant usage on schema teamqr_private to anon, authenticated;

create table if not exists teamqr_private.quiz_rooms (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  owner_id uuid not null,
  expires_at timestamptz not null default clock_timestamp() + interval '8 hours',
  closed boolean not null default false,
  round_no integer not null default 0,
  prompt text,
  choices jsonb,
  correct integer,
  max_points integer,
  begins timestamptz,
  winner bigint,
  winner_name text,
  award integer,
  elapsed_ms integer
);
create unique index if not exists quiz_one_open on teamqr_private.quiz_rooms(restaurant_id) where not closed;
create index if not exists quiz_places on teamqr_private.quiz_rooms(restaurant_id);
create index if not exists quiz_expiry on teamqr_private.quiz_rooms(expires_at);
create table if not exists teamqr_private.quiz_tickets (
  room_id uuid references teamqr_private.quiz_rooms(id) on delete cascade,
  team_id bigint references public.teams(id) on delete cascade,
  pin text not null,
  primary key(room_id,team_id),
  unique(room_id,pin)
);
create index if not exists quiz_ticket_teams on teamqr_private.quiz_tickets(team_id);
create table if not exists teamqr_private.quiz_players (
  room_id uuid,
  device uuid,
  team_id bigint not null,
  last_round integer not null default 0,
  primary key(room_id,device),
  foreign key(room_id,team_id) references teamqr_private.quiz_tickets(room_id,team_id) on delete cascade
);
create index if not exists quiz_team_players on teamqr_private.quiz_players(room_id,team_id);
alter table teamqr_private.quiz_rooms enable row level security;
alter table teamqr_private.quiz_tickets enable row level security;
alter table teamqr_private.quiz_players enable row level security;
revoke all on teamqr_private.quiz_rooms, teamqr_private.quiz_tickets, teamqr_private.quiz_players
 from public, anon, authenticated;

-- Called only inside the controlled functions. Handle code collisions and concurrent registrations.
create or replace function teamqr_private.quiz_pin(rid uuid, tid bigint)
returns text language plpgsql set search_path='' as $$
declare code text;
begin
  loop
    select pin into code from teamqr_private.quiz_tickets where room_id=rid and team_id=tid;
    if found then return code; end if;
    code := lpad(((('x'||left(gen_random_uuid()::text,8))::bit(32)::bigint % 1000000))::text,6,'0');
    insert into teamqr_private.quiz_tickets values(rid,tid,code) on conflict do nothing;
    if found then return code; end if;
  end loop;
end $$;
revoke all on function teamqr_private.quiz_pin(uuid,bigint) from public,anon,authenticated;

-- Support the uploaded registration page if the site still has only the original v2 registration RPC.
-- Never replace existing receipt endpoints. Both must be present or both absent.
do $install$
begin
  if to_regprocedure('public.teamqr_receipt_number(uuid,uuid)') is null
     and to_regprocedure('public.teamqr_register_remembered(uuid,uuid,text,integer,text[])') is null
     and not exists(select from pg_proc where pronamespace='public'::regnamespace
                    and proname in ('teamqr_receipt_number','teamqr_register_remembered')) then
    create table if not exists teamqr_private.quiz_receipts (
      restaurant_id uuid not null references public.restaurants(id) on delete cascade,
      receipt uuid not null,
      team_id bigint unique not null references public.teams(id) on delete cascade,
      primary key(restaurant_id,receipt)
    );
    alter table teamqr_private.quiz_receipts enable row level security;
    revoke all on teamqr_private.quiz_receipts from public,anon,authenticated;
    execute $ddl$
      create or replace function teamqr_private.quiz_receipt(p_qr_token uuid,p_receipt uuid,
           p_team_name text,p_people_count integer,p_members text[])
      returns bigint language plpgsql security definer set search_path='' as $fn$
      declare rid uuid; num bigint;
      begin
        if p_receipt is null then raise exception 'تعذر تحديد التسجيل'; end if;
        select id into rid from public.restaurants where qr_token=p_qr_token;
        if not found then raise exception 'المطعم غير موجود'; end if;
        if p_team_name is not null then
          perform pg_advisory_xact_lock(hashtextextended(p_receipt::text,0));
        end if;
        select t.team_number into num from teamqr_private.quiz_receipts x
          join public.teams t on t.id=x.team_id where x.restaurant_id=rid and x.receipt=p_receipt;
        if found or p_team_name is null then return num; end if;
        num := public.teamqr_register(p_qr_token,p_team_name,p_people_count,p_members);
        insert into teamqr_private.quiz_receipts select rid,p_receipt,t.id from public.teams t
          where t.restaurant_id=rid and t.team_number=num;
        return num;
      end $fn$
    $ddl$;
    execute $ddl$
      create function public.teamqr_receipt_number(p_qr_token uuid,p_receipt uuid)
      returns bigint language sql security invoker set search_path='' as $fn$
       select teamqr_private.quiz_receipt(p_qr_token,p_receipt,null,null,null)
      $fn$
    $ddl$;
    execute $ddl$
      create function public.teamqr_register_remembered(p_qr_token uuid,p_receipt uuid,p_team_name text,p_people_count integer,p_members text[])
      returns bigint language sql security invoker set search_path='' as $fn$
       select teamqr_private.quiz_receipt(p_qr_token,p_receipt,p_team_name,p_people_count,p_members)
      $fn$
    $ddl$;
    revoke all on function teamqr_private.quiz_receipt(uuid,uuid,text,integer,text[]),
      public.teamqr_receipt_number(uuid,uuid),public.teamqr_register_remembered(uuid,uuid,text,integer,text[]) from public;
    grant execute on function teamqr_private.quiz_receipt(uuid,uuid,text,integer,text[]),
      public.teamqr_receipt_number(uuid,uuid),public.teamqr_register_remembered(uuid,uuid,text,integer,text[]) to anon,authenticated;
  end if;
end $install$;

-- A registration receipt can reveal only its own team's current ticket.
create or replace function teamqr_private.quiz_ticket(p_qr_token uuid,p_receipt uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare rid uuid; tid bigint; num bigint;
begin
  if p_receipt is null or p_qr_token is null then return null; end if;
  select q.id into rid from teamqr_private.quiz_rooms q join public.restaurants r on r.id=q.restaurant_id
    where r.qr_token=p_qr_token and not q.closed and q.expires_at>clock_timestamp();
  if not found then return null; end if;
  if to_regprocedure('public.teamqr_receipt_number(uuid,uuid)') is not null then
    select public.teamqr_receipt_number(p_qr_token,p_receipt) into num;
  elsif to_regprocedure('public.teamqr_receipt_number(uuid,text)') is not null then
    select public.teamqr_receipt_number(p_qr_token,p_receipt::text) into num;
  else
    -- Older custom sites can still issue the same codes from the host panel.
    return null;
  end if;
  select t.id into tid from public.teams t join public.restaurants r on r.id=t.restaurant_id
    where r.qr_token=p_qr_token and t.team_number=num;
  if not found then return null; end if;
  return jsonb_build_object('room',rid,'pin',teamqr_private.quiz_pin(rid,tid));
end $$;

-- One state projection. No future question or answer key is sent to phones.
create or replace function teamqr_private.quiz_view(q teamqr_private.quiz_rooms, device_id uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
  stamp timestamptz := clock_timestamp();
  phase text;
  info jsonb;
  tid bigint;
  team text;
  attempted boolean;
begin
  if q.closed or q.expires_at<=stamp then return jsonb_build_object('phase','closed'); end if;
  if device_id is not null then
    select p.team_id,t.team_name,p.last_round=q.round_no and q.round_no>0 into tid,team,attempted
     from teamqr_private.quiz_players p join public.teams t on t.id=p.team_id
     where p.room_id=q.id and p.device=device_id and t.restaurant_id=q.restaurant_id;
    if not found then return jsonb_build_object('phase','join'); end if;
  end if;
  phase := case when q.begins is null then 'lobby' when q.winner is not null then 'won'
    when stamp<q.begins then 'countdown' when stamp>=q.begins+interval '30 seconds' then 'timeout' else 'play' end;
  info := jsonb_build_object('room',q.id,'round',q.round_no,'phase',phase,'max',q.max_points,
    'now',floor(extract(epoch from stamp)*1000),'start',floor(extract(epoch from q.begins)*1000));
  if phase in ('play','won','timeout') then
    info := info || jsonb_build_object('question',q.prompt,'options',q.choices);
  end if;
  if phase in ('won','timeout') then
    info := info || jsonb_build_object('correct',q.correct,'winner',q.winner_name,'award',q.award,
                                        'ms',q.elapsed_ms,'mine',coalesce(q.winner=tid,false));
  end if;
  if device_id is null then
    return info || (select jsonb_build_object('players',count(*),'teams',count(distinct team_id))
                       from teamqr_private.quiz_players where room_id=q.id);
  end if;
  return info || jsonb_build_object('team',team,'attempted',attempted);
end $$;
revoke all on function teamqr_private.quiz_view(teamqr_private.quiz_rooms,uuid) from public,anon,authenticated;

create or replace function teamqr_private.quiz_host(p_action text,p_restaurant uuid,p_room uuid,p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  q teamqr_private.quiz_rooms;
  opts jsonb;
  ans integer;
  cap integer;
  who uuid := auth.uid();
  codes jsonb;
begin
  if who is null or public.is_admin() is not true then raise exception 'يتطلب هذا الإجراء حساب المشرف'; end if;
  if p_action='open' then
    perform 1 from public.restaurants where id=p_restaurant for update;
    if not found then raise exception 'اختر مطعمًا'; end if;
    delete from teamqr_private.quiz_rooms where expires_at<=clock_timestamp();
    select * into q from teamqr_private.quiz_rooms where restaurant_id=p_restaurant and not closed;
    if not found then
      insert into teamqr_private.quiz_rooms(restaurant_id,owner_id) values(p_restaurant,who) returning * into q;
    end if;
  elsif p_action='state' then
    select * into q from teamqr_private.quiz_rooms where id=p_room;
  else
    select * into q from teamqr_private.quiz_rooms where id=p_room for update;
  end if;
  if q.id is null then return jsonb_build_object('phase','closed'); end if;
  if q.owner_id<>who then raise exception 'الغرفة مفتوحة لدى مشرف آخر'; end if;
  if q.closed or q.expires_at<=clock_timestamp() then return jsonb_build_object('phase','closed'); end if;
  if p_action='start' then
    if (p_data->>'round')::integer is distinct from q.round_no then raise exception 'تغيّر السؤال. حدّث الصفحة.'; end if;
    if q.begins is not null and q.winner is null and clock_timestamp()<q.begins+interval '30 seconds' then
      raise exception 'السؤال الحالي لم ينته بعد';
    end if;
    opts := p_data->'options'; ans := (p_data->>'correct')::integer; cap := (p_data->>'max')::integer;
    if length(btrim(coalesce(p_data->>'question',''))) not between 1 and 500
        or jsonb_typeof(opts) is distinct from 'array' or jsonb_array_length(opts)<>4
        or (select count(distinct lower(btrim(v))) from jsonb_array_elements_text(opts) as a(v)
            where length(btrim(v)) between 1 and 150)<>4
        or coalesce(ans,-1) not between 0 and 3 or coalesce(cap,0) not between 1 and 1000000
        then raise exception 'أدخل سؤالًا وأربع إجابات مختلفة وحدّد الإجابة الصحيحة والنقاط'; end if;
    if not exists(select from teamqr_private.quiz_players where room_id=q.id) then
      raise exception 'انتظر انضمام أول لاعب';
    end if;
    update teamqr_private.quiz_rooms set round_no=round_no+1,prompt=btrim(p_data->>'question'),
      choices=opts,correct=ans,max_points=cap,begins=clock_timestamp()+interval '3 seconds',
      winner=null,winner_name=null,award=null,elapsed_ms=null where id=q.id returning * into q;
  elsif p_action='codes' then
    select coalesce(jsonb_agg(jsonb_build_object('number',t.team_number,'name',t.team_name,
       'pin',teamqr_private.quiz_pin(q.id,t.id),'size',t.people_count,
       'joined',(select count(*) from teamqr_private.quiz_players where room_id=q.id and team_id=t.id))
       order by t.team_number),'[]'::jsonb) into codes from public.teams t where t.restaurant_id=q.restaurant_id;
    return codes;
  elsif p_action='close' then
    update teamqr_private.quiz_rooms set closed=true where id=q.id;
    delete from teamqr_private.quiz_tickets where room_id=q.id;
    return jsonb_build_object('phase','closed');
  elsif p_action not in ('state','open') then raise exception 'إجراء غير معروف';
  end if;
  return teamqr_private.quiz_view(q,null);
end $$;

-- The random device UUID is a bearer credential stored on the player's own phone.
-- Reads do not contend for the room lock. Joining and answering serialize with the host.
create or replace function teamqr_private.quiz_play(p_room uuid,p_device uuid,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  q teamqr_private.quiz_rooms;
  tid bigint;
  slots integer;
  pick integer;
  stamp timestamptz;
  ms integer;
  earned integer;
  old_score integer;
  title text;
begin
  if p_device is null or p_room is null then raise exception 'افتح رابط الانضمام من جديد'; end if;
  if p_action='state' then
    select * into q from teamqr_private.quiz_rooms where id=p_room;
  else
    select * into q from teamqr_private.quiz_rooms where id=p_room for update;
  end if;
  stamp := clock_timestamp();
  if q.id is null or q.closed or q.expires_at<=stamp then return jsonb_build_object('phase','closed'); end if;
  if p_action='join' then
    select x.team_id,t.people_count into tid,slots from teamqr_private.quiz_tickets x
      join public.teams t on t.id=x.team_id and t.restaurant_id=q.restaurant_id
      where x.room_id=q.id and x.pin=p_data->>'pin';
    if not found then raise exception 'رمز الفريق غير صحيح لهذه الغرفة'; end if;
    if not exists(select from teamqr_private.quiz_players where room_id=q.id and device=p_device) then
      if (select count(*) from teamqr_private.quiz_players where room_id=q.id and team_id=tid)>=slots then
        raise exception 'اكتمل عدد لاعبي هذا الفريق. استخدم المتصفح الذي انضممت منه.';
      end if;
      insert into teamqr_private.quiz_players(room_id,device,team_id) values(q.id,p_device,tid);
    end if;
  elsif p_action='answer' then
    pick := (p_data->>'choice')::integer;
    -- Stale, replayed and late submissions just receive the latest safe state.
    if (p_data->>'round')::integer=q.round_no and pick between 0 and 3 and q.winner is null
       and stamp>=q.begins and stamp<q.begins+interval '30 seconds' then
      update teamqr_private.quiz_players set last_round=q.round_no
        where room_id=q.id and device=p_device and last_round<q.round_no returning team_id into tid;
      if found and pick=q.correct then
        select coalesce(t.points,0),t.team_name into old_score,title from public.teams t
          where t.id=tid and t.restaurant_id=q.restaurant_id for update;
        if not found then raise exception 'هذا الفريق لم يعد مسجلاً'; end if;
        ms := floor(extract(epoch from (stamp-q.begins))*1000)::integer;
        earned := least(greatest(0,1000000-old_score),ceil(q.max_points::numeric*(30000-ms)/30000)::integer);
        update public.teams set points=old_score+earned where id=tid;
        update teamqr_private.quiz_rooms set winner=tid,winner_name=title,award=earned,elapsed_ms=ms
          where id=q.id returning * into q;
      end if;
    end if;
  elsif p_action is distinct from 'state' then raise exception 'إجراء غير معروف';
  end if;
  return teamqr_private.quiz_view(q,p_device);
end $$;

create or replace function public.teamqr_quiz_host(p_action text,p_restaurant uuid,p_room uuid,p_data jsonb)
returns jsonb language sql security invoker set search_path='' as $$
  select teamqr_private.quiz_host(p_action,p_restaurant,p_room,p_data)
$$;
create or replace function public.teamqr_quiz_play(p_room uuid,p_device uuid,p_action text,p_data jsonb)
returns jsonb language sql security invoker set search_path='' as $$
  select teamqr_private.quiz_play(p_room,p_device,p_action,p_data)
$$;
create or replace function public.teamqr_quiz_ticket(p_qr_token uuid,p_receipt uuid)
returns jsonb language sql security invoker set search_path='' as $$
  select teamqr_private.quiz_ticket(p_qr_token,p_receipt)
$$;
revoke all on function teamqr_private.quiz_host(text,uuid,uuid,jsonb),public.teamqr_quiz_host(text,uuid,uuid,jsonb),
  teamqr_private.quiz_play(uuid,uuid,text,jsonb),public.teamqr_quiz_play(uuid,uuid,text,jsonb),
  teamqr_private.quiz_ticket(uuid,uuid),public.teamqr_quiz_ticket(uuid,uuid) from public,anon,authenticated;
grant execute on function teamqr_private.quiz_host(text,uuid,uuid,jsonb),public.teamqr_quiz_host(text,uuid,uuid,jsonb)
  to authenticated;
grant execute on function teamqr_private.quiz_play(uuid,uuid,text,jsonb),public.teamqr_quiz_play(uuid,uuid,text,jsonb),
  teamqr_private.quiz_ticket(uuid,uuid),public.teamqr_quiz_ticket(uuid,uuid) to anon,authenticated;
notify pgrst,'reload schema';
commit;
