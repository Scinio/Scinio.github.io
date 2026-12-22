-- Forum database. Paste all of this into the Supabase SQL Editor and run it once.
--
-- How it is protected: visitors can only read these tables. Every change goes through one of
-- the functions below, which check who is asking. The website's key is public, so any rule
-- that matters has to be enforced here and not in the page.

begin;

/* ---------- Tables ---------- */

create table public.profiles (
    id uuid primary key references auth.users (id) on delete cascade,
    username text not null check (username ~ '^[A-Za-z0-9_-]{3,20}$'),
    is_mod boolean not null default false,
    is_banned boolean not null default false,
    created_at timestamptz not null default now()
);
create unique index profiles_username_key on public.profiles (lower(username));

create table public.categories (
    id bigint generated always as identity primary key,
    name text not null,
    description text not null default '',
    position integer not null default 0,
    mods_only boolean not null default false -- Only moderators can start threads. Anyone can reply.
);

-- Deleting an account keeps its posts but removes the name from them
create table public.threads (
    id bigint generated always as identity primary key,
    category_id bigint not null references public.categories (id) on delete cascade,
    author_id uuid references public.profiles (id) on delete set null,
    title text not null check (char_length(title) between 3 and 120),
    is_pinned boolean not null default false,
    is_locked boolean not null default false,
    reply_count integer not null default 0,
    created_at timestamptz not null default now(),
    last_post_at timestamptz not null default now()
);
create index threads_category_idx on public.threads (category_id, is_pinned desc, last_post_at desc);
create index threads_author_idx on public.threads (author_id, created_at desc);

-- The oldest post in a thread is its opening post
create table public.posts (
    id bigint generated always as identity primary key,
    thread_id bigint not null references public.threads (id) on delete cascade,
    author_id uuid references public.profiles (id) on delete set null,
    body text not null check (char_length(body) between 1 and 5000),
    created_at timestamptz not null default now(),
    edited_at timestamptz
);
create index posts_thread_idx on public.posts (thread_id, id);
create index posts_author_idx on public.posts (author_id, created_at desc);

/* ---------- Reading: everyone can read, nobody can write directly ---------- */

alter table public.profiles enable row level security;
alter table public.categories enable row level security;
alter table public.threads enable row level security;
alter table public.posts enable row level security;

create policy "Anyone can read" on public.profiles for select using (true);
create policy "Anyone can read" on public.categories for select using (true);
create policy "Anyone can read" on public.threads for select using (true);
create policy "Anyone can read" on public.posts for select using (true);

revoke all on public.profiles, public.categories, public.threads, public.posts from public, anon, authenticated;
grant select on public.profiles, public.categories, public.threads, public.posts to anon, authenticated;

/* ---------- Checks shared by the functions below ---------- */

-- This schema is not reachable from the website
create schema private;
revoke all on schema private from public;

-- Returns the caller's profile, or stops if they may not post.
-- Locking the row makes one person's requests run one at a time, so the limits can't be raced.
create function private.member() returns public.profiles
language plpgsql set search_path = '' as $$
declare
    me public.profiles;
begin
    select * into me from public.profiles where id = auth.uid() for update;
    if me.id is null then raise exception 'Log in and pick a username first.'; end if;
    if me.is_banned then raise exception 'Your account is banned from posting.'; end if;
    return me;
end $$;

create function private.moderator() returns public.profiles
language plpgsql set search_path = '' as $$
declare
    me public.profiles := private.member();
begin
    if not me.is_mod then raise exception 'Only moderators can do that.'; end if;
    return me;
end $$;

-- Slows down spam. Moderators are not limited.
create function private.check_post_limit(me public.profiles) returns void
language plpgsql set search_path = '' as $$
begin
    if me.is_mod then return; end if;
    if exists (select 1 from public.posts where author_id = me.id and created_at > now() - interval '15 seconds') then
        raise exception 'You are posting too fast. Wait a few seconds and try again.';
    end if;
    if (select count(*) from public.posts where author_id = me.id and created_at > now() - interval '1 hour') >= 40 then
        raise exception 'You have posted a lot in the last hour. Take a break and try again later.';
    end if;
end $$;

/* ---------- Members ---------- */

create function public.create_profile(p_username text) returns void
language plpgsql security definer set search_path = '' as $$
begin
    if auth.uid() is null then raise exception 'Log in first.'; end if;
    if p_username is null or p_username !~ '^[A-Za-z0-9_-]{3,20}$' then
        raise exception 'Usernames are 3 to 20 letters, numbers, dashes or underscores.';
    end if;
    if exists (select 1 from public.profiles where id = auth.uid()) then
        raise exception 'You already have a username.';
    end if;
    insert into public.profiles (id, username) values (auth.uid(), p_username);
exception when unique_violation then
    raise exception 'That username is taken.';
end $$;

create function public.create_thread(p_category bigint, p_title text, p_body text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
    me public.profiles := private.member();
    cat public.categories;
    new_id bigint;
begin
    select * into cat from public.categories where id = p_category;
    if cat.id is null then raise exception 'That category does not exist.'; end if;
    if cat.mods_only and not me.is_mod then raise exception 'Only moderators can start threads here.'; end if;
    if char_length(btrim(coalesce(p_title, ''))) not between 3 and 120 then raise exception 'Titles are 3 to 120 characters.'; end if;
    if char_length(btrim(coalesce(p_body, ''))) not between 1 and 5000 then raise exception 'Posts are 1 to 5000 characters.'; end if;
    perform private.check_post_limit(me);
    if not me.is_mod and (select count(*) from public.threads where author_id = me.id and created_at > now() - interval '1 hour') >= 5 then
        raise exception 'You can start 5 threads an hour. Try again later.';
    end if;

    insert into public.threads (category_id, author_id, title) values (p_category, me.id, btrim(p_title)) returning id into new_id;
    insert into public.posts (thread_id, author_id, body) values (new_id, me.id, btrim(p_body));
    return new_id;
end $$;

create function public.create_post(p_thread bigint, p_body text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
    me public.profiles := private.member();
    target public.threads;
    new_id bigint;
begin
    select * into target from public.threads where id = p_thread for update;
    if target.id is null then raise exception 'That thread no longer exists.'; end if;
    if target.is_locked and not me.is_mod then raise exception 'This thread is locked.'; end if;
    if char_length(btrim(coalesce(p_body, ''))) not between 1 and 5000 then raise exception 'Posts are 1 to 5000 characters.'; end if;
    perform private.check_post_limit(me);

    insert into public.posts (thread_id, author_id, body) values (p_thread, me.id, btrim(p_body)) returning id into new_id;
    update public.threads set reply_count = reply_count + 1, last_post_at = now() where id = p_thread;
    return new_id;
end $$;

create function public.edit_post(p_post bigint, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
declare
    me public.profiles := private.member();
    target public.posts;
begin
    select * into target from public.posts where id = p_post;
    if target.id is null then raise exception 'That post no longer exists.'; end if;
    if target.author_id is distinct from me.id then raise exception 'You can only edit your own posts.'; end if;
    if not me.is_mod and exists (select 1 from public.threads where id = target.thread_id and is_locked) then
        raise exception 'This thread is locked.';
    end if;
    if char_length(btrim(coalesce(p_body, ''))) not between 1 and 5000 then raise exception 'Posts are 1 to 5000 characters.'; end if;
    update public.posts set body = btrim(p_body), edited_at = now() where id = p_post;
end $$;

-- Deleting the opening post deletes the thread. Returns true when that happened.
create function public.delete_post(p_post bigint) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
    me public.profiles := private.member();
    target public.posts;
    parent public.threads;
begin
    select * into target from public.posts where id = p_post;
    if target.id is null then raise exception 'That post no longer exists.'; end if;
    if not me.is_mod and target.author_id is distinct from me.id then raise exception 'You can only delete your own posts.'; end if;
    select * into parent from public.threads where id = target.thread_id for update;
    if parent.is_locked and not me.is_mod then raise exception 'This thread is locked.'; end if;

    if p_post = (select min(id) from public.posts where thread_id = parent.id) then
        if not me.is_mod and exists (select 1 from public.posts where thread_id = parent.id and author_id is distinct from me.id) then
            raise exception 'Other people have replied, so only a moderator can delete this thread.';
        end if;
        delete from public.threads where id = parent.id;
        return true;
    end if;

    delete from public.posts where id = p_post;
    update public.threads set
        reply_count = (select count(*) - 1 from public.posts where thread_id = parent.id),
        last_post_at = (select max(created_at) from public.posts where thread_id = parent.id)
    where id = parent.id;
    return false;
end $$;

-- A banned member can't delete their account, since signing up again would lift the ban
create function public.delete_account() returns void
language plpgsql security definer set search_path = '' as $$
begin
    if auth.uid() is null then raise exception 'Log in first.'; end if;
    if exists (select 1 from public.profiles where id = auth.uid() and is_banned) then
        raise exception 'Banned accounts can only be deleted by the site owner.';
    end if;
    delete from auth.users where id = auth.uid();
end $$;

/* ---------- Moderators ---------- */

create function public.set_thread_state(p_thread bigint, p_pinned boolean, p_locked boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
    perform private.moderator();
    update public.threads set is_pinned = p_pinned, is_locked = p_locked where id = p_thread;
end $$;

create function public.set_banned(p_user uuid, p_banned boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
    perform private.moderator();
    if exists (select 1 from public.profiles where id = p_user and is_mod) then
        raise exception 'Moderators cannot be banned.';
    end if;
    update public.profiles set is_banned = p_banned where id = p_user;
end $$;

/* ---------- Only logged-in visitors can call the functions ---------- */

revoke execute on all functions in schema private from public, anon, authenticated;

revoke execute on function
    public.create_profile(text),
    public.create_thread(bigint, text, text),
    public.create_post(bigint, text),
    public.edit_post(bigint, text),
    public.delete_post(bigint),
    public.delete_account(),
    public.set_thread_state(bigint, boolean, boolean),
    public.set_banned(uuid, boolean)
from public, anon;

grant execute on function
    public.create_profile(text),
    public.create_thread(bigint, text, text),
    public.create_post(bigint, text),
    public.edit_post(bigint, text),
    public.delete_post(bigint),
    public.delete_account(),
    public.set_thread_state(bigint, boolean, boolean),
    public.set_banned(uuid, boolean)
to authenticated;

/* ---------- Starting categories. Change them any time in the Table Editor. ---------- */

insert into public.categories (name, description, position, mods_only) values
    ('Announcements', 'News from the creator. Anyone can reply.', 1, true),
    ('Comic discussion', 'Talk about the latest pages, characters and theories.', 2, false),
    ('Off topic', 'Everything else.', 3, false);

commit;
