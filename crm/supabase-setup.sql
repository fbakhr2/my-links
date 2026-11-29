-- FRM sync: run this once in Supabase (SQL Editor -> New query -> paste -> Run).
-- One table holds every record (people, conversations, follow-ups, events, intros).
-- Row Level Security means each signed-in user can only ever read or write their own rows.

create table if not exists public.frm_records (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  collection text        not null,
  id         text        not null,
  data       jsonb,
  deleted    boolean     not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, collection, id)
);

create index if not exists frm_records_user_updated on public.frm_records (user_id, updated_at);

alter table public.frm_records enable row level security;

drop policy if exists "Users read own records" on public.frm_records;
drop policy if exists "Users insert own records" on public.frm_records;
drop policy if exists "Users update own records" on public.frm_records;
drop policy if exists "Users delete own records" on public.frm_records;

create policy "Users read own records" on public.frm_records
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users insert own records" on public.frm_records
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Users update own records" on public.frm_records
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users delete own records" on public.frm_records
  for delete to authenticated using ((select auth.uid()) = user_id);

-- The server stamps the time of every change, so devices can ask "what changed since I last looked?"
create or replace function public.frm_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at = clock_timestamp();
  return new;
end $$;

drop trigger if exists frm_touch on public.frm_records;
create trigger frm_touch before insert or update on public.frm_records
  for each row execute function public.frm_touch();

-- Not signed in = no access at all.
revoke all on public.frm_records from anon;
grant select, insert, update, delete on public.frm_records to authenticated;
