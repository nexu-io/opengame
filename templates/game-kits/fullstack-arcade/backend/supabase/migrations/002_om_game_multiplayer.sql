-- OpenMotion Multiplayer Rooms & Realtime Presence Schema (Idempotent + RLS)
create table if not exists public.game_rooms (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  host_user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'lobby' check (status in ('lobby', 'playing', 'finished')),
  max_players integer not null default 4 check (max_players between 2 and 32),
  state jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.game_room_players (
  room_id uuid not null references public.game_rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  nickname text not null default 'Player',
  seat integer not null default 0,
  ready boolean not null default false,
  joined_at timestamptz not null default now(),
  primary key (room_id, user_id)
);

alter table public.game_rooms enable row level security;
alter table public.game_room_players enable row level security;

drop policy if exists "rooms_read_authenticated" on public.game_rooms;
create policy "rooms_read_authenticated" on public.game_rooms for select to authenticated using (true);
drop policy if exists "rooms_insert_host" on public.game_rooms;
create policy "rooms_insert_host" on public.game_rooms for insert to authenticated with check (auth.uid() = host_user_id);
drop policy if exists "rooms_update_host" on public.game_rooms;
create policy "rooms_update_host" on public.game_rooms for update to authenticated using (auth.uid() = host_user_id);
drop policy if exists "room_players_read" on public.game_room_players;
create policy "room_players_read" on public.game_room_players for select to authenticated using (true);
drop policy if exists "room_players_write_self" on public.game_room_players;
create policy "room_players_write_self" on public.game_room_players for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

do $$
begin
  alter publication supabase_realtime add table public.game_rooms;
exception when duplicate_object then
  null;
end $$;
