-- FRM assistant keys: run this once in Supabase (SQL Editor -> New query -> paste -> Run).
-- Each key lets one AI assistant reach its owner's FRM data through the "frm-agent" Edge Function.
-- Only a SHA-256 hash of each key is stored; the key itself is shown once, in FRM, when you create it.

create table if not exists public.frm_agent_tokens (
  id           uuid        primary key default gen_random_uuid(),
  user_id      uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  name         text        not null default 'Assistant',
  token_hash   text        not null unique,
  can_write    boolean     not null default false,
  timezone     text,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);

create index if not exists frm_agent_tokens_user on public.frm_agent_tokens (user_id);

alter table public.frm_agent_tokens enable row level security;

drop policy if exists "Users read own keys" on public.frm_agent_tokens;
drop policy if exists "Users create own keys" on public.frm_agent_tokens;
drop policy if exists "Users revoke own keys" on public.frm_agent_tokens;

create policy "Users read own keys" on public.frm_agent_tokens
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users create own keys" on public.frm_agent_tokens
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Users revoke own keys" on public.frm_agent_tokens
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

revoke all on public.frm_agent_tokens from anon;
grant select, insert, update on public.frm_agent_tokens to authenticated;
