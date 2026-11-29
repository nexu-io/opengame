const corsHeaders = {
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
