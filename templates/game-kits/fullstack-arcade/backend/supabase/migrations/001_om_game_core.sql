-- OpenMotion Full-Stack Game Core Schema (Idempotent + RLS)
create table if not exists public.player_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  nickname text not null default 'Player',
  platform text not null default 'web',
  platform_uid text,
  best_score integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.game_saves (
  user_id uuid not null references auth.users(id) on delete cascade,
  slot text not null default 'default',
  revision integer not null default 1,
  level integer not null default 1,
  coins integer not null default 0 check (coins >= 0),
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, slot)
);

create table if not exists public.game_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  seed text not null,
  started_at timestamptz not null default now(),
  consumed_at timestamptz,
  verified_score integer
);

create table if not exists public.leaderboard_scores (
  id bigint generated always as identity primary key,
  board_id text not null default 'main',
  user_id uuid not null references auth.users(id) on delete cascade,
  nickname text not null,
  score integer not null check (score >= 0 and score <= 100000),
  platform text not null default 'web',
  created_at timestamptz not null default now()
);

alter table public.player_profiles enable row level security;
alter table public.game_saves enable row level security;
alter table public.game_runs enable row level security;
alter table public.leaderboard_scores enable row level security;

drop policy if exists "profiles_read_public" on public.player_profiles;
create policy "profiles_read_public" on public.player_profiles for select using (true);
drop policy if exists "profiles_write_self" on public.player_profiles;
create policy "profiles_write_self" on public.player_profiles for all using (auth.uid() = id) with check (auth.uid() = id);
drop policy if exists "saves_self_only" on public.game_saves;
create policy "saves_self_only" on public.game_saves for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "lb_read_public" on public.leaderboard_scores;
create policy "lb_read_public" on public.leaderboard_scores for select using (true);
