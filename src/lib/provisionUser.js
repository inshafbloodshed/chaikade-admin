import { supabase } from './supabase';

/**
 * Creates a new auth user + cashiers profile row.
 * Used by franchise_admin (and admin) to create cashier accounts.
 *
 * Returns { ok: true, userId } or { ok: false, error }.
 */
export async function provisionUser({
  email,
  password,
  name,
  phone,
  location,
  branch_type,
  role = 'cashier',
  createdBy = null,
}) {
  try {
    if (!email || !email.trim()) throw new Error('Email is required');
    if (!password || password.length < 6) {
      throw new Error('Password must be at least 6 characters');
    }

    // 1) Create the auth user
    const { data: authData, error: authErr } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      options: {
        data: {
          name,
          role,
        },
      },
    });

    if (authErr) throw authErr;
    if (!authData?.user) throw new Error('Signup returned no user');

    // 2) Insert the profile row into `cashiers`
    const { error: profErr } = await supabase.from('cashiers').insert({
      id: authData.user.id,
      name: (name || '').trim(),
      email: email.trim(),
      phone: (phone || '').trim(),
      location: (location || '').trim(),
      branch_type,
      role,
      created_by: createdBy || null,
      active: true,
      must_change_password: false,
    });

    if (profErr) throw profErr;

    return { ok: true, userId: authData.user.id };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}