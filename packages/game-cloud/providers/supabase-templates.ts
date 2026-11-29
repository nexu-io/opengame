import type { GameCloudManifest } from '../contract.ts';

export const CORE_TABLES = [
  'player_profiles',
  'game_saves',
  'game_runs',
  'leaderboard_scores',
] as const;

export const MULTIPLAYER_TABLES = [
  'game_rooms',
  'game_room_players',
] as const;

export const CORE_FUNCTIONS = [
  'start-game-run',
  'submit-score-verify',
  'auth-platform-exchange',
] as const;

export const DEFAULT_MIGRATION_SQL = `-- OpenMotion Full-Stack Game Core Schema (Idempotent + RLS)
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

grant usage on schema public to anon, authenticated;
grant select on table public.player_profiles, public.leaderboard_scores to anon;
grant select, insert, update on table public.player_profiles, public.game_saves, public.game_runs, public.leaderboard_scores to authenticated;
grant usage, select on all sequences in schema public to authenticated;
`;

export const DEFAULT_MULTIPLAYER_MIGRATION_SQL = `-- OpenMotion Multiplayer Rooms & Realtime Presence Schema (Idempotent + RLS)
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

grant select, insert, update on table public.game_rooms, public.game_room_players to authenticated;
`;

export const DEFAULT_START_RUN_FUNCTION_TS = `import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  const authHeader = req.headers.get('Authorization') ?? '';
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );
  const { data: { user } } = await supabase.auth.getUser(authHeader.replace(/^Bearer\\s+/i, ''));
  if (!user) return new Response(JSON.stringify({ error: 'UNAUTHORIZED' }), { status: 401, headers: corsHeaders });

  const seed = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  const { data: run, error } = await supabase
    .from('game_runs')
    .insert({ user_id: user.id, seed })
    .select('id,seed,started_at')
    .single();
  if (error || !run) {
    return new Response(JSON.stringify({ error: error?.message ?? 'RUN_INSERT_FAILED' }), { status: 500, headers: corsHeaders });
  }
  return new Response(
    JSON.stringify({ runId: run.id, seed: run.seed, startedAt: run.started_at }),
    { status: 201, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
  );
});
`;

export function renderVerifyFunctionTs(antiCheat?: {
  minRunDurationMs?: number;
  maxScorePerSecond?: number;
  maxScore?: number;
}): string {
  const minRunDurationMs = Number.isFinite(antiCheat?.minRunDurationMs)
    ? Math.max(0, Math.round(antiCheat!.minRunDurationMs!))
    : 500;
  const maxScorePerSecond = Number.isFinite(antiCheat?.maxScorePerSecond)
    ? Math.max(1, Math.round(antiCheat!.maxScorePerSecond!))
    : 250;
  const maxScore = Number.isFinite(antiCheat?.maxScore)
    ? Math.max(1, Math.round(antiCheat!.maxScore!))
    : 100000;

  return `// @om-generated-anti-cheat
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const MIN_RUN_DURATION_MS = Number(Deno.env.get('OM_MIN_RUN_DURATION_MS') ?? ${minRunDurationMs});
const MAX_SCORE_PER_SECOND = Number(Deno.env.get('OM_MAX_SCORE_PER_SECOND') ?? ${maxScorePerSecond});
const MAX_SCORE = Number(Deno.env.get('OM_MAX_SCORE') ?? ${maxScore});

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  const authHeader = req.headers.get('Authorization') ?? '';
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );
  const { data: { user } } = await supabase.auth.getUser(authHeader.replace(/^Bearer\\s+/i, ''));
  if (!user) return new Response(JSON.stringify({ accepted: false, reason: 'UNAUTHORIZED' }), { status: 401, headers: corsHeaders });

  const { runId, score, board = 'main', platform = 'web' } = await req.json();
  if (!Number.isFinite(score) || score < 0 || score > MAX_SCORE) {
    return new Response(JSON.stringify({ accepted: false, reason: 'SCORE_OUT_OF_RANGE' }), { status: 400, headers: corsHeaders });
  }
  const { data: run } = await supabase.from('game_runs').select('*').eq('id', runId).eq('user_id', user.id).single();
  if (!run || run.consumed_at) {
    return new Response(JSON.stringify({ accepted: false, reason: 'INVALID_OR_CONSUMED_RUN' }), { status: 400, headers: corsHeaders });
  }
  // Use only server-measured elapsed time so clients cannot inflate duration to bypass rate limits.
  const elapsedMs = Math.max(0, Date.now() - new Date(run.started_at).getTime());
  if (score > 0 && elapsedMs < MIN_RUN_DURATION_MS) {
    return new Response(JSON.stringify({ accepted: false, reason: 'RUN_TOO_SHORT' }), { status: 400, headers: corsHeaders });
  }
  const maxAllowed = Math.max(50, Math.ceil((elapsedMs / 1000) * MAX_SCORE_PER_SECOND));
  if (score > maxAllowed) {
    return new Response(JSON.stringify({ accepted: false, reason: 'SCORE_RATE_EXCEEDED' }), { status: 400, headers: corsHeaders });
  }
  // Atomically consume the run ticket before inserting a score so concurrent submissions cannot double-insert.
  const { data: consumed, error: consumeErr } = await supabase
    .from('game_runs')
    .update({ consumed_at: new Date().toISOString(), verified_score: score })
    .eq('id', run.id)
    .eq('user_id', user.id)
    .is('consumed_at', null)
    .select('id')
    .maybeSingle();
  if (consumeErr || !consumed) {
    return new Response(JSON.stringify({ accepted: false, reason: 'RUN_ALREADY_CONSUMED' }), { status: 409, headers: corsHeaders });
  }
  const { data: profile } = await supabase.from('player_profiles').select('nickname,best_score').eq('id', user.id).maybeSingle();
  const nickname = profile?.nickname ?? 'Player';
  await supabase.from('leaderboard_scores').insert({ board_id: board, user_id: user.id, nickname, score, platform });
  if (!profile || score > profile.best_score) {
    await supabase.from('player_profiles').upsert({ id: user.id, nickname, best_score: score, platform });
  }
  const { count: higherCount } = await supabase
    .from('leaderboard_scores')
    .select('id', { count: 'exact', head: true })
    .eq('board_id', board)
    .gt('score', score);
  const rank = (typeof higherCount === 'number' ? higherCount : 0) + 1;
  return new Response(JSON.stringify({ accepted: true, score, board, rank }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
});
`;
}

export const DEFAULT_VERIFY_FUNCTION_TS = renderVerifyFunctionTs();

export const DEFAULT_PLATFORM_EXCHANGE_FUNCTION_TS = `const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  const body = await req.json().catch(() => ({}));
  const platform = typeof body?.platform === 'string' ? body.platform : 'wechat';
  const code = typeof body?.code === 'string' ? body.code : '';
  if (!code) {
    return new Response(JSON.stringify({ ok: false, error: 'MISSING_PLATFORM_CODE' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }
  // Configure WX_APP_SECRET / TT_CLIENT_SECRET / FB_APP_SECRET and implement the provider code exchange before enabling platform login.
  return new Response(
    JSON.stringify({
      ok: false,
      error: 'PLATFORM_EXCHANGE_NOT_CONFIGURED',
      platform,
      message: 'Configure platform app secrets and exchange handler in Edge Function environment before production deployment.',
    }),
    { status: 501, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
  );
});
`;

export function renderSupabaseConfigToml(manifest: GameCloudManifest): string {
  const { ports, projectSlug, authProviders, capabilities } = manifest;
  const allowAnon = authProviders.includes('anonymous');
  const allowSignup = authProviders.includes('email_password');
  const realtimeEnabled = Boolean(capabilities.realtime || capabilities.multiplayer || manifest.multiplayer?.enabled);

  return `# Isolated per-game Supabase configuration generated by OpenMotion Game Cloud
project_id = "${projectSlug}"

[api]
enabled = true
port = ${ports.api}
schemas = ["public", "graphql_public"]
extra_search_path = ["public", "extensions"]
max_rows = 1000

[db]
port = ${ports.db}
shadow_port = ${ports.shadowDb}
major_version = 15

[realtime]
enabled = ${realtimeEnabled ? 'true' : 'true'}

[studio]
enabled = true
port = ${ports.studio}

[inbucket]
enabled = true
port = ${ports.inbucket}

[auth]
enabled = true
site_url = "http://127.0.0.1:4173"
enable_signup = ${allowSignup}
enable_anonymous_sign_ins = ${allowAnon}

[auth.email]
enable_signup = ${allowSignup}
double_confirm_changes = false
enable_confirmations = false

[analytics]
enabled = false
port = ${ports.analytics}

[functions.start-game-run]
verify_jwt = true

[functions.submit-score-verify]
verify_jwt = true

[functions.auth-platform-exchange]
verify_jwt = false
`;
}
