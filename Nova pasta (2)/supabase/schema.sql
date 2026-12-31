-- 3ALOG Controle de Pátio | esquema inicial
create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  role text not null default 'conferente' check (role in ('admin','conferente')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists public.yard_blocks (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists public.yard_slots (
  id uuid primary key default gen_random_uuid(),
  block_id uuid not null references public.yard_blocks(id),
  name text not null,
  capacity integer check (capacity is null or capacity >= 0),
  active boolean not null default true,
  unique(block_id,name)
);
create table if not exists public.containers (
  id uuid primary key default gen_random_uuid(),
  container_no text not null unique,
  booking text not null,
  instruction text not null,
  vessel text,
  block_id uuid not null references public.yard_blocks(id),
  slot_id uuid not null references public.yard_slots(id),
  status text not null default 'in_yard' check(status in ('in_yard','out')),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.container_history (
  id uuid primary key default gen_random_uuid(),
  container_id uuid not null references public.containers(id) on delete cascade,
  action text not null,
  old_data jsonb,
  new_data jsonb,
  changed_by uuid references auth.users(id),
  changed_at timestamptz not null default now()
);

create or replace function public.is_active_user()
returns boolean language sql stable security definer set search_path=public
as $$ select exists(select 1 from public.profiles p where p.id=auth.uid() and p.active=true); $$;
create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path=public
as $$ select exists(select 1 from public.profiles p where p.id=auth.uid() and p.active=true and p.role='admin'); $$;

alter table public.profiles enable row level security;
alter table public.yard_blocks enable row level security;
alter table public.yard_slots enable row level security;
alter table public.containers enable row level security;
alter table public.container_history enable row level security;

create policy "profiles read self or admin" on public.profiles for select to authenticated using (id=auth.uid() or public.is_admin());
create policy "profiles admin update" on public.profiles for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "blocks read active users" on public.yard_blocks for select to authenticated using (public.is_active_user());
create policy "blocks admin manage" on public.yard_blocks for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "slots read active users" on public.yard_slots for select to authenticated using (public.is_active_user());
create policy "slots admin manage" on public.yard_slots for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "containers read active users" on public.containers for select to authenticated using (public.is_active_user());
create policy "containers insert active users" on public.containers for insert to authenticated with check (public.is_active_user() and created_by=auth.uid());
create policy "containers update active users" on public.containers for update to authenticated using (public.is_active_user()) with check (public.is_active_user());
create policy "containers delete admin" on public.containers for delete to authenticated using (public.is_admin());
create policy "history read active users" on public.container_history for select to authenticated using (public.is_active_user());
create policy "history insert active users" on public.container_history for insert to authenticated with check (public.is_active_user() and changed_by=auth.uid());

-- Registra automaticamente inclusão e alterações no histórico.
create or replace function public.log_container_change()
returns trigger language plpgsql security definer set search_path=public
as $$
begin
 if TG_OP='INSERT' then
  insert into public.container_history(container_id,action,new_data,changed_by)
  values(new.id,'CADASTRO',to_jsonb(new),auth.uid());
  return new;
 elsif TG_OP='UPDATE' then
  new.updated_at=now();
  insert into public.container_history(container_id,action,old_data,new_data,changed_by)
  values(new.id,'ALTERAÇÃO',to_jsonb(old),to_jsonb(new),auth.uid());
  return new;
 elsif TG_OP='DELETE' then
  insert into public.container_history(container_id,action,old_data,changed_by)
  values(old.id,'EXCLUSÃO',to_jsonb(old),auth.uid());
  return old;
 end if;
 return null;
end; $$;
drop trigger if exists trg_container_history on public.containers;
create trigger trg_container_history after insert or update or delete on public.containers
for each row execute function public.log_container_change();

-- Cria os seis blocos iniciais. Quadras e capacidades serão cadastradas pelo administrador.
insert into public.yard_blocks(name) values
('BLOCO 1'),('BLOCO 2'),('BLOCO 3'),('BLOCO 4'),('BLOCO 5'),('BLOCO 6')
on conflict(name) do nothing;

-- Após criar o primeiro usuário em Authentication > Users, cadastre seu perfil:
-- insert into public.profiles(id,full_name,role)
-- values ('UUID_DO_USUARIO','Éverson','admin');
-- Cadastre conferentes como role='conferente'.
