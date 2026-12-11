-- Clubs: every account belongs to (or has asked to join) a club. Club members see each
-- other's club courses. Joining an existing club needs an invite or an admin's approval.
-- In the app, owner = "Admin", editor = "Member", viewer = "Viewer".

alter table public.groups add column location text check (location is null or char_length(location) <= 120);

-- ---------------------------------------------------------------- join requests

create table public.group_join_requests (
  group_id uuid not null references public.groups (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  note text check (note is null or char_length(note) <= 500),
  created_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
create index group_join_requests_user on public.group_join_requests (user_id);

alter table public.group_join_requests enable row level security;
create policy "join requests: own or admins read" on public.group_join_requests for select to authenticated
  using (user_id = (select auth.uid()) or public.group_role(group_id) = 'owner');
create policy "join requests: withdraw or decline" on public.group_join_requests for delete to authenticated
  using (user_id = (select auth.uid()) or public.group_role(group_id) = 'owner');
-- Requests are made through request_to_join().
revoke all on public.group_join_requests from anon;

-- ---------------------------------------------------------------- membership rules

-- A club keeps at least one admin while it has members; a club with nobody left is removed.
create function public.group_members_keep_admin() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.role = 'owner' and (tg_op = 'DELETE' or new.role <> 'owner')
     and exists (select 1 from public.groups where id = old.group_id)
     and exists (select 1 from public.group_members where group_id = old.group_id and user_id <> old.user_id)
     and not exists (select 1 from public.group_members where group_id = old.group_id and user_id <> old.user_id and role = 'owner')
  then
    raise exception 'Make someone else an admin first: a club needs at least one admin.' using errcode = 'P0001';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

create trigger group_members_keep_admin before update or delete on public.group_members
  for each row execute function public.group_members_keep_admin();

create function public.group_members_remove_empty() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.group_members where group_id = old.group_id) then
    delete from public.groups where id = old.group_id;
  end if;
  return null;
end $$;

create trigger group_members_remove_empty after delete on public.group_members
  for each row execute function public.group_members_remove_empty();

-- Joining (by invite or approval) clears any pending request for that club.
create function public.group_members_clear_request() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.group_join_requests where group_id = new.group_id and user_id = new.user_id;
  return null;
end $$;

create trigger group_members_clear_request after insert on public.group_members
  for each row execute function public.group_members_clear_request();

-- ---------------------------------------------------------------- functions the app calls

-- Club directory for the "pick your club" step. Names and sizes only.
create function public.search_clubs(q text)
returns table (id uuid, name text, location text, members integer, is_member boolean, requested boolean)
language sql stable security definer set search_path = '' as $$
  select g.id, g.name, g.location,
    (select count(*)::int from public.group_members m where m.group_id = g.id) as members,
    exists (select 1 from public.group_members m where m.group_id = g.id and m.user_id = auth.uid()),
    exists (select 1 from public.group_join_requests r where r.group_id = g.id and r.user_id = auth.uid())
  from public.groups g
  where auth.uid() is not null
    and char_length(btrim(q)) >= 2
    and (position(lower(btrim(q)) in lower(g.name)) > 0 or position(lower(btrim(q)) in lower(coalesce(g.location, ''))) > 0)
  order by (lower(g.name) = lower(btrim(q))) desc, members desc, g.name
  limit 25
$$;

-- Ask to join a club. If there's an open invite for this email, join right away.
create function public.request_to_join(club uuid, note text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare
  me text;
  inv public.group_invites;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if not exists (select 1 from public.groups where id = club) then raise exception 'That club no longer exists' using errcode = 'P0002'; end if;
  if exists (select 1 from public.group_members where group_id = club and user_id = auth.uid()) then return 'member'; end if;
  select email into me from public.profiles where id = auth.uid();
  select * into inv from public.group_invites
    where group_id = club and lower(email) = lower(me) and accepted_at is null and expires_at > now()
    order by created_at desc limit 1;
  if found then
    insert into public.group_members (group_id, user_id, role) values (club, auth.uid(), inv.role) on conflict do nothing;
    update public.group_invites set accepted_at = now(), accepted_by = auth.uid() where id = inv.id;
    return 'joined';
  end if;
  insert into public.group_join_requests (group_id, user_id, note) values (club, auth.uid(), nullif(btrim(coalesce(note, '')), ''))
  on conflict (group_id, user_id) do update set note = excluded.note;
  return 'requested';
end $$;

-- Clubs I've asked to join and am waiting on.
create function public.my_join_requests()
returns table (group_id uuid, group_name text, location text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select g.id, g.name, g.location, r.created_at
  from public.group_join_requests r join public.groups g on g.id = r.group_id
  where r.user_id = auth.uid()
  order by r.created_at desc
$$;

-- Open invites sent to my email, so a new account sees them without the link.
create function public.my_club_invites()
returns table (token text, group_id uuid, group_name text, location text, role public.member_role, invited_by text, expires_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select i.token, g.id, g.name, g.location, i.role, coalesce(p.display_name, p.email), i.expires_at
  from public.group_invites i
  join public.groups g on g.id = i.group_id
  left join public.profiles p on p.id = i.invited_by
  where lower(i.email) = (select lower(email) from public.profiles where id = auth.uid())
    and i.accepted_at is null and i.expires_at > now()
    and not exists (select 1 from public.group_members m where m.group_id = i.group_id and m.user_id = auth.uid())
  order by i.created_at desc
$$;

-- For club admins: who is asking to join.
create function public.club_join_requests(club uuid)
returns table (user_id uuid, email text, display_name text, note text, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if public.group_role(club) is distinct from 'owner' then
    raise exception 'Only club admins can see join requests' using errcode = '42501';
  end if;
  return query
    select r.user_id, p.email, p.display_name, r.note, r.created_at
    from public.group_join_requests r join public.profiles p on p.id = r.user_id
    where r.group_id = club
    order by r.created_at;
end $$;

-- For club admins: let someone in (as a member or viewer), or decline.
create function public.answer_join_request(club uuid, requester uuid, approve boolean, new_role public.member_role default 'editor')
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.group_role(club) is distinct from 'owner' then
    raise exception 'Only club admins can answer join requests' using errcode = '42501';
  end if;
  if not exists (select 1 from public.group_join_requests where group_id = club and user_id = requester) then
    raise exception 'That request was withdrawn or already answered' using errcode = 'P0002';
  end if;
  if approve then
    insert into public.group_members (group_id, user_id, role) values (club, requester, new_role)
    on conflict (group_id, user_id) do nothing;
  end if;
  delete from public.group_join_requests where group_id = club and user_id = requester;
end $$;

revoke execute on function public.search_clubs(text), public.request_to_join(uuid, text), public.my_join_requests(),
  public.my_club_invites(), public.club_join_requests(uuid), public.answer_join_request(uuid, uuid, boolean, public.member_role)
  from public, anon;
grant execute on function public.search_clubs(text), public.request_to_join(uuid, text), public.my_join_requests(),
  public.my_club_invites(), public.club_join_requests(uuid), public.answer_join_request(uuid, uuid, boolean, public.member_role)
  to authenticated;

-- ---------------------------------------------------------------- courses: removed clubs

-- Same as before, except that when a club is removed its courses fall back to their owners
-- (group_id set to null by the foreign key) whoever removed the club.
create or replace function public.courses_before_update() returns trigger
language plpgsql set search_path = '' as $$
declare
  club_removed boolean := new.group_id is null and old.group_id is not null
    and not exists (select 1 from public.groups where id = old.group_id);
begin
  new.owner_id := old.owner_id;
  new.created_at := old.created_at;
  if auth.uid() is distinct from old.owner_id then
    if new.share_token is distinct from old.share_token then
      raise exception 'Only the owner can change the share link' using errcode = '42501';
    end if;
    if new.group_id is distinct from old.group_id and not club_removed then
      raise exception 'Only the owner can move a course to another group' using errcode = '42501';
    end if;
  end if;
  if new.group_id is distinct from old.group_id and new.group_id is not null
     and public.group_role(new.group_id) is distinct from 'owner'
     and public.group_role(new.group_id) is distinct from 'editor' then
    raise exception 'You can only save into groups where you are an editor' using errcode = '42501';
  end if;
  if new.data is distinct from old.data or new.name is distinct from old.name then
    new.version := old.version + 1;
    new.updated_at := now();
    new.updated_by := auth.uid();
  else
    new.version := old.version;
  end if;
  return new;
end $$;
