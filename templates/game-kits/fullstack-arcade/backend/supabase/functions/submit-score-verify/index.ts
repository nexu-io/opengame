// @om-generated-anti-cheat
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const MIN_RUN_DURATION_MS = Number(Deno.env.get('OM_MIN_RUN_DURATION_MS') ?? 500);
const MAX_SCORE_PER_SECOND = Number(Deno.env.get('OM_MAX_SCORE_PER_SECOND') ?? 250);
const MAX_SCORE = Number(Deno.env.get('OM_MAX_SCORE') ?? 100000);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  const authHeader = req.headers.get('Authorization') ?? '';
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );
  const { data: { user } } = await supabase.auth.getUser(authHeader.replace(/^Bearer\s+/i, ''));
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
