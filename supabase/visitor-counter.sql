-- Visitor counter for the home page. Paste all of this into the Supabase SQL Editor and run it once.
-- Running it again is safe and keeps the count.
--
-- To set the count yourself:  update public.visitor_counter set visits = 0;

begin;

-- One row holding one number. Nothing about the visitors is stored.
create table if not exists public.visitor_counter (
    id integer primary key default 1 check (id = 1),
    visits bigint not null default 0
);
insert into public.visitor_counter (id) values (1) on conflict do nothing;

-- The website can't touch the table directly, only call the function below
alter table public.visitor_counter enable row level security;
revoke all on public.visitor_counter from public, anon, authenticated;

-- Returns the count, after adding one if this is a new visitor
create or replace function public.count_visitor(p_is_new boolean) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
    total bigint;
begin
    if p_is_new then
        update public.visitor_counter set visits = visits + 1 where id = 1 returning visits into total;
    else
        select visits into total from public.visitor_counter where id = 1;
    end if;
    return total;
end $$;

revoke execute on function public.count_visitor(boolean) from public;
grant execute on function public.count_visitor(boolean) to anon, authenticated;

commit;
