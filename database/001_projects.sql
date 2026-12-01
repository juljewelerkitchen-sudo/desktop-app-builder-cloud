-- Staging migration; do not run on an unrelated database.
begin;
create schema if not exists desktop_builder;
revoke all on schema desktop_builder from public, anon, authenticated;
create table if not exists desktop_builder.preferences (
 owner_id text primary key check (char_length(owner_id) between 1 and 100),
 language text not null check (language in ('ru','en')),
 updated_at timestamptz not null default now()
);
create table if not exists desktop_builder.projects (
 id uuid primary key default gen_random_uuid(),
 owner_id text not null check (char_length(owner_id) between 1 and 100),
 name text not null check (char_length(name) between 1 and 64),
 html text not null check (char_length(html) between 1 and 100000),
 css text not null check (char_length(css) <= 100000),
 js text not null check (char_length(js) <= 100000),
 language text not null check (language in ('ru','en')),
 revision integer not null default 1 check (revision >= 1),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 check (octet_length(html)+octet_length(css)+octet_length(js)<=350000)
);
create index if not exists builder_projects_owner on desktop_builder.projects(owner_id,updated_at desc);
alter table desktop_builder.projects enable row level security;
alter table desktop_builder.preferences enable row level security;
revoke all on all tables in schema desktop_builder from public,anon,authenticated;
-- The runtime role is deliberately created without login credentials.
do $$ begin
 if not exists(select 1 from pg_roles where rolname='desktop_builder_runtime') then
  create role desktop_builder_runtime nologin noinherit;
 end if;
end $$;
grant usage on schema desktop_builder to desktop_builder_runtime;
grant select,insert,update,delete on desktop_builder.projects,desktop_builder.preferences to desktop_builder_runtime;
drop policy if exists project_backend on desktop_builder.projects;
create policy project_backend on desktop_builder.projects for all to desktop_builder_runtime
using (owner_id=current_setting('desktop_builder.owner',true))
with check (owner_id=current_setting('desktop_builder.owner',true));
drop policy if exists preference_backend on desktop_builder.preferences;
create policy preference_backend on desktop_builder.preferences for all to desktop_builder_runtime
using (owner_id=current_setting('desktop_builder.owner',true))
with check (owner_id=current_setting('desktop_builder.owner',true));
commit;
