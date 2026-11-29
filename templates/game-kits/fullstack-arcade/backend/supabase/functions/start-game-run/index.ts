import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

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
  const { data: { user } } = await supabase.auth.getUser(authHeader.replace(/^Bearer\s+/i, ''));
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
