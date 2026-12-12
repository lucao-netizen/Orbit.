-- Discord-Snowflake-IDs muessen Text sein. Als bigint/numeric wuerden sie
-- per JSON als Zahl an Bot/Dashboard gehen und jenseits von 2^53 an
-- Praezision verlieren, sodass Zeilen unter einer gerundeten Guild-ID
-- landen und gespeicherte Einstellungen nicht wiedergefunden werden.
-- Idempotent: laeuft nur, wenn der Spaltentyp noch nicht text ist.

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'guild_configs'
      and column_name = 'guild_id'
      and data_type <> 'text'
  ) then
    alter table public.guild_configs
      alter column guild_id type text using guild_id::text;
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'guild_runtime'
      and column_name = 'guild_id'
      and data_type <> 'text'
  ) then
    alter table public.guild_runtime
      alter column guild_id type text using guild_id::text;
  end if;
end $$;
