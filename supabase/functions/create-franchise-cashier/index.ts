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

const slugify = (value: string) =>
  value.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') ||
  'cashier';

const randomHex = (length = 10) => {
  const bytes = new Uint8Array(Math.ceil(length / 2));
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, length);
};

const generatePassword = () => {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const encoded = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  return `CK-${encoded}`;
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
    return jsonResponse({ error: 'Sign in as a franchise admin first.' }, 401);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: userData, error: userError } =
    await adminClient.auth.getUser(accessToken);
  if (userError || !userData.user) {
    return jsonResponse({ error: 'Your session is invalid or expired.' }, 401);
  }

  const { data: owner, error: ownerError } = await adminClient
    .from('cashiers')
    .select('role, active, branch_type')
    .eq('id', userData.user.id)
    .maybeSingle();
  if (ownerError) {
    return jsonResponse({ error: `Unable to verify your profile: ${ownerError.message}` }, 500);
  }
  if (owner?.role !== 'franchise_admin' || owner.active === false) {
    return jsonResponse({ error: 'Only an active franchise admin can create cashiers.' }, 403);
  }

  const { data: branch, error: branchError } = await adminClient
    .from('franchise_branches')
    .select('branch_key, display_name, location, active')
    .eq('branch_key', owner.branch_type)
    .maybeSingle();
  if (branchError) {
    return jsonResponse({ error: `Unable to verify your franchise: ${branchError.message}` }, 500);
  }
  if (!branch?.active) {
    return jsonResponse({ error: 'Your franchise branch is inactive.' }, 403);
  }

  let input: Record<string, unknown>;
  try {
    input = await request.json();
  } catch {
    return jsonResponse({ error: 'Request body must be valid JSON.' }, 400);
  }
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const phone = typeof input.phone === 'string' ? input.phone.trim() : '';
  const location =
    typeof input.location === 'string' && input.location.trim()
      ? input.location.trim()
      : branch.location;
  if (!name || !phone) {
    return jsonResponse({ error: 'Cashier name and phone are required.' }, 400);
  }
  if (name.length > 100 || phone.length > 40 || location.length > 120) {
    return jsonResponse({ error: 'One or more cashier fields exceed the allowed length.' }, 400);
  }

  const username = `${slugify(name).slice(0, 35)}-${randomHex()}`;
  const email = `${username}@chaikade.local`;
  const password = generatePassword();
  let cashierId: string | null = null;

  try {
    const { data: authData, error: authError } =
      await adminClient.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { name, role: 'cashier' },
      });
    if (authError) throw authError;
    if (!authData.user) throw new Error('Supabase returned no cashier account.');
    cashierId = authData.user.id;

    const { error: profileError } = await adminClient.from('cashiers').insert({
      id: cashierId,
      name,
      email,
      phone,
      location,
      branch_type: branch.branch_key,
      role: 'cashier',
      active: true,
      created_by: userData.user.id,
      temp_username: username,
      must_change_password: false,
    });
    if (profileError) throw profileError;

    return jsonResponse({
      cashier: {
        id: cashierId,
        name,
        phone,
        location,
        branch_type: branch.branch_key,
        active: true,
        temp_username: username,
      },
      credentials: { username, password },
    });
  } catch (error) {
    if (cashierId) {
      const { error: cleanupError } =
        await adminClient.auth.admin.deleteUser(cashierId);
      if (cleanupError) {
        const message = error instanceof Error ? error.message : 'Unexpected server error.';
        return jsonResponse(
          { error: `${message} Cleanup also failed: ${cleanupError.message}` },
          500,
        );
      }
    }

    return jsonResponse(
      { error: error instanceof Error ? error.message : 'Unexpected server error.' },
      500,
    );
  }
});
