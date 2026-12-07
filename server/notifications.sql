-- HEAT: питание и напоминания
create table if not exists public.nutrition (
  user_id uuid primary key default auth.uid() references public.profiles(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create table if not exists public.reminder_settings (
  user_id uuid primary key default auth.uid() references public.profiles(id) on delete cascade,
  tz text not null default 'Asia/Makassar',
  items jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);
create table if not exists public.push_subs (
  endpoint text not null,
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  p256dh text not null,
  auth text not null,
  ua text not null default '',
  created_at timestamptz not null default now(),
  primary key (endpoint, user_id)
);
create table if not exists public.push_sent (
  user_id uuid not null,
  key text not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, key)
);
alter table public.nutrition enable row level security;
alter table public.reminder_settings enable row level security;
alter table public.push_subs enable row level security;
alter table public.push_sent enable row level security;
drop policy if exists "nutrition read" on public.nutrition;
drop policy if exists "nutrition write" on public.nutrition;
create policy "nutrition read" on public.nutrition for select using (user_id = auth.uid() or public.is_coach());
create policy "nutrition write" on public.nutrition for all using (user_id = auth.uid() or public.is_coach()) with check (user_id = auth.uid() or public.is_coach());
drop policy if exists "reminders own" on public.reminder_settings;
create policy "reminders own" on public.reminder_settings for all using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "subs own" on public.push_subs;
create policy "subs own" on public.push_subs for all using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.nutrition, public.reminder_settings, public.push_subs to authenticated;
revoke all on public.push_sent from anon, authenticated;
create extension if not exists pg_cron;
create extension if not exists pg_net;
select 'ok' as result;
create table if not exists public.push_config (k text primary key, v text not null);
alter table public.push_config enable row level security;
revoke all on public.push_config from anon, authenticated;
insert into public.push_config (k, v) values ('cron', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')) on conflict (k) do nothing;
select 'ok' as result;
-- расписание: каждые 5 минут вызывает функцию push
select cron.schedule('heat-push', '*/5 * * * *', $$
  select net.http_post(
    url := 'https://uqvlgiskezziqyrpsrce.supabase.co/functions/v1/push',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', (select v from public.push_config where k = 'cron')),
    body := '{}'::jsonb, timeout_milliseconds := 20000);
$$);
