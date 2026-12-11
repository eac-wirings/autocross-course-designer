-- Track Builder cloud: accounts, clubs/groups, saved courses, versions, sharing.
-- Everything is protected by row-level security; the website talks to the database
-- directly with the publishable key, so these policies are the whole access model.

-- ---------------------------------------------------------------- types

create type public.member_role as enum ('owner', 'editor', 'viewer');

-- ---------------------------------------------------------------- profiles

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  display_name text,
  created_at timestamptz not null default now()
);
create unique index profiles_email_lower on public.profiles (lower(email));

create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, email, display_name)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', split_part(coalesce(new.email, ''), '@', 1))
  )
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Keep the profile email in step when someone changes their sign-in email.
create function public.handle_user_email_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.profiles set email = coalesce(new.email, '') where id = new.id;
  return new;
end $$;

create trigger on_auth_user_email_changed after update of email on auth.users
  for each row when (old.email is distinct from new.email)
  execute function public.handle_user_email_change();

-- ---------------------------------------------------------------- groups (clubs)

create table public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 120),
  created_by uuid references public.profiles (id) on delete set null default auth.uid(),
  apex_org_id text,
  created_at timestamptz not null default now()
);

create table public.group_members (
  group_id uuid not null references public.groups (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role public.member_role not null default 'editor',
  created_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
create index group_members_user on public.group_members (user_id);

create table public.group_invites (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  email text not null check (email ~ '^[^@\s]+@[^@\s]+$'),
  role public.member_role not null default 'editor' check (role <> 'owner'),
  token text not null unique default encode(extensions.gen_random_bytes(24), 'hex'),
  invited_by uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '14 days',
  accepted_at timestamptz,
  accepted_by uuid references public.profiles (id) on delete set null
);
create index group_invites_group on public.group_invites (group_id);
create index group_invites_email on public.group_invites (lower(email)) where accepted_at is null;

-- ---------------------------------------------------------------- courses

create table public.courses (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  group_id uuid references public.groups (id) on delete set null,
  name text not null default 'Untitled course' check (char_length(name) <= 200),
  data jsonb not null,
  version integer not null default 1,
  -- Read-only link: anyone with the token can view through get_shared_course().
  share_token text unique,
  updated_by uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index courses_owner on public.courses (owner_id, updated_at desc);
create index courses_group on public.courses (group_id, updated_at desc) where group_id is not null;

create table public.course_versions (
  id bigint generated always as identity primary key,
  course_id uuid not null references public.courses (id) on delete cascade,
  version integer not null,
  name text,
  data jsonb not null,
  saved_by uuid references public.profiles (id) on delete set null,
  saved_at timestamptz not null default now(),
  unique (course_id, version)
);

create table public.course_shares (
  course_id uuid not null references public.courses (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role public.member_role not null default 'viewer' check (role <> 'owner'),
  created_at timestamptz not null default now(),
  primary key (course_id, user_id)
);
create index course_shares_user on public.course_shares (user_id);

-- ---------------------------------------------------------------- access helpers
-- security definer so policies can ask "is this user in that group?" without
-- recursing through the group_members policies.

create function public.group_role(g uuid) returns public.member_role
language sql stable security definer set search_path = '' as $$
  select role from public.group_members where group_id = g and user_id = auth.uid()
$$;

create function public.is_group_member(g uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.group_members where group_id = g and user_id = auth.uid())
$$;

create function public.shares_group_with(u uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.group_members a
    join public.group_members b on b.group_id = a.group_id
    where a.user_id = auth.uid() and b.user_id = u
  )
$$;

create function public.can_read_course(c uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.courses k
    where k.id = c and (
      k.owner_id = auth.uid()
      or (k.group_id is not null and exists (select 1 from public.group_members m where m.group_id = k.group_id and m.user_id = auth.uid()))
      or exists (select 1 from public.course_shares s where s.course_id = k.id and s.user_id = auth.uid())
    )
  )
$$;

create function public.can_edit_course(c uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.courses k
    where k.id = c and (
      k.owner_id = auth.uid()
      or (k.group_id is not null and exists (select 1 from public.group_members m where m.group_id = k.group_id and m.user_id = auth.uid() and m.role in ('owner', 'editor')))
      or exists (select 1 from public.course_shares s where s.course_id = k.id and s.user_id = auth.uid() and s.role = 'editor')
    )
  )
$$;

create function public.owns_course(c uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.courses where id = c and owner_id = auth.uid())
$$;

create function public.shared_role(c uuid) returns public.member_role
language sql stable security definer set search_path = '' as $$
  select role from public.course_shares where course_id = c and user_id = auth.uid()
$$;

create function public.safe_uuid(t text) returns uuid
language plpgsql immutable set search_path = '' as $$
begin
  return t::uuid;
exception when others then
  return null;
end $$;

-- ---------------------------------------------------------------- triggers

-- The creator of a group becomes its owner.
create function public.add_group_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null then
    insert into public.group_members (group_id, user_id, role) values (new.id, auth.uid(), 'owner')
    on conflict do nothing;
  end if;
  return new;
end $$;

create trigger groups_add_owner after insert on public.groups
  for each row execute function public.add_group_owner();

-- Saves bump the version; ownership, the share link and the group can only be changed by the owner.
create function public.courses_before_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.owner_id := old.owner_id;
  new.created_at := old.created_at;
  if auth.uid() is distinct from old.owner_id then
    if new.share_token is distinct from old.share_token then
      raise exception 'Only the owner can change the share link' using errcode = '42501';
    end if;
    if new.group_id is distinct from old.group_id then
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

create trigger courses_before_update before update on public.courses
  for each row execute function public.courses_before_update();

-- Every save is kept as a version (the latest 50 per course).
create function public.courses_record_version() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.version <> old.version then
    insert into public.course_versions (course_id, version, name, data, saved_by)
    values (new.id, new.version, new.name, new.data, auth.uid())
    on conflict (course_id, version) do nothing;
    delete from public.course_versions
    where course_id = new.id and version <= new.version - 50;
  end if;
  return null;
end $$;

create trigger courses_record_version after insert or update on public.courses
  for each row execute function public.courses_record_version();

-- ---------------------------------------------------------------- row-level security

alter table public.profiles enable row level security;
alter table public.groups enable row level security;
alter table public.group_members enable row level security;
alter table public.group_invites enable row level security;
alter table public.courses enable row level security;
alter table public.course_versions enable row level security;
alter table public.course_shares enable row level security;

-- profiles: yourself, people in your groups, and people a course you can see is shared with.
create policy "profiles: read" on public.profiles for select to authenticated
  using (
    id = (select auth.uid())
    or public.shares_group_with(id)
    or exists (select 1 from public.course_shares s where s.user_id = profiles.id and public.can_read_course(s.course_id))
  );
create policy "profiles: update own" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- groups
create policy "groups: members read" on public.groups for select to authenticated
  using (public.is_group_member(id) or created_by = (select auth.uid()));
create policy "groups: create" on public.groups for insert to authenticated
  with check (created_by = (select auth.uid()));
create policy "groups: owners update" on public.groups for update to authenticated
  using (public.group_role(id) = 'owner') with check (public.group_role(id) = 'owner');
create policy "groups: owners delete" on public.groups for delete to authenticated
  using (public.group_role(id) = 'owner');

-- group members: members see each other; owners manage; anyone can leave.
create policy "members: read" on public.group_members for select to authenticated
  using (public.is_group_member(group_id));
create policy "members: owners add" on public.group_members for insert to authenticated
  with check (public.group_role(group_id) = 'owner');
create policy "members: owners change role" on public.group_members for update to authenticated
  using (public.group_role(group_id) = 'owner') with check (public.group_role(group_id) = 'owner');
create policy "members: owners remove, or leave" on public.group_members for delete to authenticated
  using (public.group_role(group_id) = 'owner' or user_id = (select auth.uid()));

-- invites: owners manage them; the invited person accepts through accept_invite().
create policy "invites: owners read" on public.group_invites for select to authenticated
  using (public.group_role(group_id) = 'owner');
create policy "invites: owners create" on public.group_invites for insert to authenticated
  with check (public.group_role(group_id) = 'owner' and invited_by = (select auth.uid()) and accepted_at is null);
create policy "invites: owners delete" on public.group_invites for delete to authenticated
  using (public.group_role(group_id) = 'owner');

-- courses
-- Written inline (not via can_read_course) so a new row is visible to its own insert ... returning.
create policy "courses: read" on public.courses for select to authenticated
  using (
    owner_id = (select auth.uid())
    or (group_id is not null and public.is_group_member(group_id))
    or public.shared_role(id) is not null
  );
create policy "courses: create" on public.courses for insert to authenticated
  with check (
    owner_id = (select auth.uid())
    and (group_id is null or public.group_role(group_id) in ('owner', 'editor'))
  );
create policy "courses: edit" on public.courses for update to authenticated
  using (
    owner_id = (select auth.uid())
    or (group_id is not null and public.group_role(group_id) in ('owner', 'editor'))
    or public.shared_role(id) = 'editor'
  ) with check (true);
create policy "courses: owner deletes" on public.courses for delete to authenticated
  using (owner_id = (select auth.uid()));

-- versions are written by the trigger only.
create policy "versions: read" on public.course_versions for select to authenticated
  using (public.can_read_course(course_id));

-- shares: the owner manages them; the person shared with can see (and remove) their own.
create policy "shares: read" on public.course_shares for select to authenticated
  using (user_id = (select auth.uid()) or public.owns_course(course_id));
create policy "shares: owner adds" on public.course_shares for insert to authenticated
  with check (public.owns_course(course_id));
create policy "shares: owner changes" on public.course_shares for update to authenticated
  using (public.owns_course(course_id))
  with check (public.owns_course(course_id));
create policy "shares: owner or recipient removes" on public.course_shares for delete to authenticated
  using (user_id = (select auth.uid()) or public.owns_course(course_id));

-- Nothing is readable without signing in, except through get_shared_course().
revoke all on public.profiles, public.groups, public.group_members, public.group_invites,
  public.courses, public.course_versions, public.course_shares from anon;

-- ---------------------------------------------------------------- functions the app calls

-- Read-only link. Works without signing in.
create function public.get_shared_course(token text)
returns table (name text, data jsonb, version integer, updated_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select k.name, k.data, k.version, k.updated_at from public.courses k
  where k.share_token is not null and k.share_token = token
$$;

-- What an invite is for, so the sign-in screen can say "Join <club>".
create function public.invite_info(invite_token text)
returns table (group_name text, email text, role public.member_role, expired boolean, accepted boolean)
language sql stable security definer set search_path = '' as $$
  select g.name, i.email, i.role, i.expires_at < now(), i.accepted_at is not null
  from public.group_invites i join public.groups g on g.id = i.group_id
  where i.token = invite_token
$$;

-- Join a group from an invite. The invite must be for the signed-in email.
create function public.accept_invite(invite_token text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  inv public.group_invites;
  me text;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  select * into inv from public.group_invites where token = invite_token for update;
  if not found then raise exception 'This invite link is not valid' using errcode = 'P0002'; end if;
  if inv.accepted_at is not null then raise exception 'This invite has already been used' using errcode = 'P0001'; end if;
  if inv.expires_at < now() then raise exception 'This invite has expired. Ask for a new one.' using errcode = 'P0001'; end if;
  select email into me from public.profiles where id = auth.uid();
  if lower(me) <> lower(inv.email) then
    raise exception 'This invite was sent to %. Sign in with that email to accept it.', inv.email using errcode = '42501';
  end if;
  insert into public.group_members (group_id, user_id, role) values (inv.group_id, auth.uid(), inv.role)
  on conflict (group_id, user_id) do nothing;
  update public.group_invites set accepted_at = now(), accepted_by = auth.uid() where id = inv.id;
  return inv.group_id;
end $$;

-- Share a course with a registered user by email. Returns false if no account uses that email.
create function public.share_course_with_email(course uuid, share_email text, share_role public.member_role default 'viewer')
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  target uuid;
begin
  if share_role = 'owner' then raise exception 'Use editor or viewer' using errcode = '22023'; end if;
  if not exists (select 1 from public.courses where id = course and owner_id = auth.uid()) then
    raise exception 'Only the owner can share this course' using errcode = '42501';
  end if;
  select id into target from public.profiles where lower(email) = lower(btrim(share_email));
  if target is null then return false; end if;
  if target = auth.uid() then return true; end if;
  insert into public.course_shares (course_id, user_id, role) values (course, target, share_role)
  on conflict (course_id, user_id) do update set role = excluded.role;
  return true;
end $$;

revoke execute on function public.get_shared_course(text) from public;
revoke execute on function public.invite_info(text) from public;
revoke execute on function public.accept_invite(text) from public;
revoke execute on function public.share_course_with_email(uuid, text, public.member_role) from public;
grant execute on function public.get_shared_course(text) to anon, authenticated;
grant execute on function public.invite_info(text) to anon, authenticated;
grant execute on function public.accept_invite(text) to authenticated;
grant execute on function public.share_course_with_email(uuid, text, public.member_role) to authenticated;

-- Internal helpers are for policies, not for calling from the app.
revoke execute on function public.group_role(uuid), public.is_group_member(uuid), public.shares_group_with(uuid),
  public.can_read_course(uuid), public.can_edit_course(uuid), public.owns_course(uuid), public.shared_role(uuid) from public, anon;
grant execute on function public.group_role(uuid), public.is_group_member(uuid), public.shares_group_with(uuid),
  public.can_read_course(uuid), public.can_edit_course(uuid), public.owns_course(uuid), public.shared_role(uuid) to authenticated;

-- ---------------------------------------------------------------- storage: background images

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('course-files', 'course-files', false, 15728640, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do nothing;

-- Files live under <course id>/..., and follow that course's access.
create policy "course files: read" on storage.objects for select to authenticated
  using (bucket_id = 'course-files' and public.can_read_course(public.safe_uuid((storage.foldername(name))[1])));
create policy "course files: upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'course-files' and public.can_edit_course(public.safe_uuid((storage.foldername(name))[1])));
create policy "course files: replace" on storage.objects for update to authenticated
  using (bucket_id = 'course-files' and public.can_edit_course(public.safe_uuid((storage.foldername(name))[1])));
create policy "course files: delete" on storage.objects for delete to authenticated
  using (bucket_id = 'course-files' and public.can_edit_course(public.safe_uuid((storage.foldername(name))[1])));
