import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const jsonResponse = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json',
    },
  });

const hashPassword = async (password: string) => {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(password),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
};

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed.' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: 'Server Supabase configuration is missing.' }, 500);
  }

  const accessToken = request.headers
    .get('Authorization')
    ?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!accessToken) {
    return jsonResponse({ error: 'Sign in to change your password.' }, 401);
  }

  let input: Record<string, unknown>;
  try {
    input = await request.json();
  } catch {
    return jsonResponse({ error: 'Request body must be valid JSON.' }, 400);
  }
  const password = typeof input.password === 'string' ? input.password : '';
  if (password.length < 8) {
    return jsonResponse({ error: 'Password must be at least 8 characters.' }, 400);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: userData, error: userError } =
    await adminClient.auth.getUser(accessToken);
  if (userError || !userData.user) {
    return jsonResponse({ error: 'Your session is invalid or expired.' }, 401);
  }

  const { data: profile, error: profileError } = await adminClient
    .from('cashiers')
    .select('role, active, must_change_password, branch_type, temp_password_hash')
    .eq('id', userData.user.id)
    .maybeSingle();
  if (profileError) {
    return jsonResponse({ error: `Unable to load your profile: ${profileError.message}` }, 500);
  }
  if (
    profile?.role !== 'franchise_admin' ||
    profile.active === false ||
    !profile.must_change_password
  ) {
    return jsonResponse(
      { error: 'This account is not awaiting a first-login password change.' },
      403,
    );
  }
  if (
    profile.temp_password_hash &&
    profile.temp_password_hash === await hashPassword(password)
  ) {
    return jsonResponse(
      { error: 'Choose a password different from the temporary password.' },
      400,
    );
  }

  const { data: branch, error: branchError } = await adminClient
    .from('franchise_branches')
    .select('active')
    .eq('branch_key', profile.branch_type)
    .maybeSingle();
  if (branchError) {
    return jsonResponse({ error: `Unable to verify branch status: ${branchError.message}` }, 500);
  }
  if (!branch?.active) {
    return jsonResponse({ error: 'This franchise branch is inactive.' }, 403);
  }

  const { error: passwordError } =
    await adminClient.auth.admin.updateUserById(userData.user.id, { password });
  if (passwordError) {
    return jsonResponse({ error: passwordError.message }, 400);
  }

  const { data: updatedProfile, error: updateError } = await adminClient
    .from('cashiers')
    .update({ must_change_password: false, temp_password_hash: null })
    .eq('id', userData.user.id)
    .eq('must_change_password', true)
    .select('id')
    .maybeSingle();
  if (updateError) {
    return jsonResponse({ error: `Password changed, but profile update failed: ${updateError.message}` }, 500);
  }
  if (!updatedProfile) {
    return jsonResponse({ error: 'Password changed, but the first-login flag was not updated.' }, 409);
  }

  return jsonResponse({ ok: true });
});
