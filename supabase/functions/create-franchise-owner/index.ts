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
  value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'franchise';

const randomHex = (length = 6) => {
  const bytes = new Uint8Array(Math.ceil(length / 2));
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, length);
};

const hashPassword = async (password: string) => {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(password),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
};

const describeError = (error: unknown) => {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error.trim()) return error;

  if (typeof error === 'object' && error !== null) {
    const record = error as {
      message?: unknown;
      details?: unknown;
      hint?: unknown;
      code?: unknown;
      msg?: unknown;
      error_description?: unknown;
      error?: unknown;
    };
    const parts = [
      record.message,
      record.msg,
      record.error_description,
      record.error,
      record.details,
      record.hint,
      record.code,
    ]
      .filter((part): part is string => typeof part === 'string' && !!part.trim());
    if (parts.length) return parts.join(' ');

    const properties = Object.getOwnPropertyNames(error)
      .filter((property) => property !== 'stack');
    return `Unrecognized error object${properties.length ? ` (${properties.join(', ')})` : ''}.`;
  }

  return 'Unexpected server error.';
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

  const authorization = request.headers.get('Authorization') || '';
  const accessToken = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!accessToken) {
    return jsonResponse({ error: 'Sign in as an admin to create a franchise.' }, 401);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: userData, error: userError } =
    await adminClient.auth.getUser(accessToken);
  if (userError || !userData.user) {
    return jsonResponse({ error: 'Your admin session is invalid or expired.' }, 401);
  }

  const { data: callerProfile, error: callerError } = await adminClient
    .from('cashiers')
    .select('role, active')
    .eq('id', userData.user.id)
    .maybeSingle();
  if (callerError) {
    return jsonResponse({ error: `Unable to verify admin access: ${callerError.message}` }, 500);
  }
  if (callerProfile?.role !== 'admin' || callerProfile.active === false) {
    return jsonResponse({ error: 'Only an active admin can create franchises.' }, 403);
  }

  let input: Record<string, unknown>;
  try {
    input = await request.json();
  } catch {
    return jsonResponse({ error: 'Request body must be valid JSON.' }, 400);
  }

  const displayName = typeof input.display_name === 'string' ? input.display_name.trim() : '';
  const location = typeof input.location === 'string' ? input.location.trim() : '';
  const ownerName = typeof input.owner_name === 'string' ? input.owner_name.trim() : '';
  const ownerPhone = typeof input.owner_phone === 'string' ? input.owner_phone.trim() : '';
  const royaltyRate = Number(input.royalty_rate);
  const active = input.active === undefined ? true : input.active;

  if (!displayName || !location || !ownerName || !ownerPhone) {
    return jsonResponse(
      { error: 'Display name, location, owner name, and owner phone are required.' },
      400,
    );
  }
  if (!Number.isFinite(royaltyRate) || royaltyRate < 0 || royaltyRate > 100) {
    return jsonResponse({ error: 'Royalty percentage must be between 0 and 100.' }, 400);
  }
  if (typeof active !== 'boolean') {
    return jsonResponse({ error: 'Status must be active or inactive.' }, 400);
  }

  if (
    displayName.length > 80 ||
    location.length > 120 ||
    ownerName.length > 100 ||
    ownerPhone.length > 40
  ) {
    return jsonResponse({ error: 'One or more branch fields exceed the allowed length.' }, 400);
  }

  const phoneDigits = ownerPhone.replace(/\D/g, '');
  if (phoneDigits.length < 9) {
    return jsonResponse(
      { error: 'Owner phone must contain at least 9 digits to create a temporary password.' },
      400,
    );
  }

  const branchBase = slugify(displayName).slice(0, 40).replace(/-+$/g, '') || 'franchise';
  const branchKey = `${branchBase}-${randomHex(10)}`;
  const usernameBase = slugify(ownerName).replace(/-/g, '').slice(0, 35) || 'owner';
  const username = `${usernameBase}${phoneDigits.slice(-3)}@gmail.com`;
  const tempEmail = username;
  const tempPassword = phoneDigits.slice(3);

  let franchiseId: string | null = null;
  let authUserId: string | null = null;
  let failedStep = 'branch record creation';

  try {
    failedStep = 'branch record creation';
    const { data: franchise, error: franchiseError } = await adminClient
      .from('franchise_branches')
      .insert({
        branch_key: branchKey,
        display_name: displayName,
        location,
        owner_name: ownerName,
        owner_phone: ownerPhone,
        royalty_rate: royaltyRate,
        active,
      })
      .select()
      .single();
    if (franchiseError) throw franchiseError;
    franchiseId = franchise.id;

    failedStep = 'owner auth account creation';
    const { data: authData, error: authError } =
      await adminClient.auth.admin.createUser({
        email: tempEmail,
        password: tempPassword,
        email_confirm: true,
        user_metadata: { name: ownerName, role: 'franchise_admin' },
      });
    if (authError) throw authError;
    if (!authData.user) throw new Error('Supabase returned no owner account.');
    authUserId = authData.user.id;

    failedStep = 'owner profile creation';
    const { error: profileError } = await adminClient.from('cashiers').insert({
      id: authUserId,
      name: ownerName,
      email: tempEmail,
      phone: ownerPhone,
      location,
      branch_type: branchKey,
      role: 'franchise_admin',
      active,
      must_change_password: true,
      temp_username: username,
      temp_password_hash: await hashPassword(tempPassword),
      created_by: userData.user.id,
    });
    if (profileError) throw profileError;

    return jsonResponse({
      franchise,
      credentials: { username, password: tempPassword },
    });
  } catch (error) {
    const cleanupErrors: string[] = [];
    const errorCode = typeof error === 'object' && error !== null && 'code' in error
      && typeof error.code === 'string'
      ? error.code
      : undefined;
    console.error(`[create-franchise-owner] ${failedStep} failed`, {
      errorType: error instanceof Error ? error.name : typeof error,
      code: errorCode,
    });

    if (authUserId) {
      const { error: deleteUserError } =
        await adminClient.auth.admin.deleteUser(authUserId);
      if (deleteUserError) cleanupErrors.push(deleteUserError.message);
    }
    if (franchiseId) {
      const { error: deleteFranchiseError } = await adminClient
        .from('franchise_branches')
        .delete()
        .eq('id', franchiseId);
      if (deleteFranchiseError) cleanupErrors.push(deleteFranchiseError.message);
    }

    const message = `Failed during ${failedStep}: ${describeError(error)}`;
    return jsonResponse(
      {
        error: cleanupErrors.length
          ? `${message} Cleanup also failed: ${cleanupErrors.join('; ')}`
          : message,
      },
      500,
    );
  }
});
