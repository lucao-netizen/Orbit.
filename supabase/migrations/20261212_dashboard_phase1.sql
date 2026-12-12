-- Orbit Dashboard Phase 1
-- Gemeinsame Datenbasis für Bot (FadeHost) und Dashboard-API (Vercel).
--
-- Ausführen im Supabase SQL-Editor oder per Supabase CLI, BEVOR der
-- Phase-1-Code deployt wird. Die Migration ist idempotent und löscht
-- keine vorhandenen Daten. Alte flache guild_configs.config-Datensätze
-- werden von API/Bot beim Lesen auf das Bot-Schema migriert.

create extension if not exists pgcrypto;

-- Konfiguration pro Guild, exakt im Bot-Schema (utils/config-schema.js)
create table if not exists public.guild_configs (
  guild_id text primary key,
  config jsonb not null default '{}'::jsonb,
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by text
);

alter table public.guild_configs
  add column if not exists version integer not null default 1,
  add column if not exists updated_at timestamptz not null default now(),
  add column if not exists updated_by text;

-- Laufzeitdaten pro Guild (Tickets, Bewertungen, Drafts, Panel-IDs, ...)
-- guild_id '__global__' hält globale Daten wie ausstehende Bewertungen.
create table if not exists public.guild_runtime (
  guild_id text primary key,
  runtime jsonb not null default '{}'::jsonb,
  version integer not null default 1,
  updated_at timestamptz not null default now()
);

-- Dashboard-Aktionen, die Bot-Logik brauchen (Worker folgt in Phase 4)
create table if not exists public.dashboard_jobs (
  id uuid primary key default gen_random_uuid(),
  guild_id text not null,
  type text not null,
  payload jsonb not null default '{}'::jsonb,
  requested_by text not null,
  status text not null default 'pending'
    check (status in ('pending', 'running', 'done', 'failed')),
  result jsonb,
  error text,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);

create index if not exists dashboard_jobs_pending_idx
  on public.dashboard_jobs (status, created_at);

-- Audit-Log für Dashboard-Änderungen und Aktionen
create table if not exists public.audit_log (
  id uuid primary key default gen_random_uuid(),
  guild_id text not null,
  actor_id text not null,
  action text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists audit_log_guild_created_idx
  on public.audit_log (guild_id, created_at desc);

-- Heartbeat des Bots für Online-Anzeige im Dashboard
create table if not exists public.bot_status (
  id text primary key,
  guild_ids text[] not null default '{}',
  last_seen_at timestamptz not null default now(),
  version text
);

-- Serverseitige Dashboard-Sessions (Cookie enthält nur die Session-ID)
create table if not exists public.dashboard_sessions (
  id text primary key,
  data jsonb not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists dashboard_sessions_expires_idx
  on public.dashboard_sessions (expires_at);

-- RLS aktivieren. Bewusst KEINE Policies für anon/authenticated:
-- Nur Vercel-API und Bot greifen serverseitig mit Service-Role-Key zu.
-- Der Service-Role-Key darf niemals ins Frontend.
alter table public.guild_configs enable row level security;
alter table public.guild_runtime enable row level security;
alter table public.dashboard_jobs enable row level security;
alter table public.audit_log enable row level security;
alter table public.bot_status enable row level security;
alter table public.dashboard_sessions enable row level security;

-- Vorhandene permissive Policies auf diesen Tabellen entfernen, damit
-- alte Setups keine öffentlichen Zugriffe offen lassen.
do $$
declare
  pol record;
begin
  for pol in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in (
        'guild_configs', 'guild_runtime', 'dashboard_jobs',
        'audit_log', 'bot_status', 'dashboard_sessions'
      )
  loop
    execute format('drop policy %I on %I.%I', pol.policyname, pol.schemaname, pol.tablename);
  end loop;
end $$;

revoke all on public.guild_configs from public, anon, authenticated;
revoke all on public.guild_runtime from public, anon, authenticated;
revoke all on public.dashboard_jobs from public, anon, authenticated;
revoke all on public.audit_log from public, anon, authenticated;
revoke all on public.bot_status from public, anon, authenticated;
revoke all on public.dashboard_sessions from public, anon, authenticated;
