import { supabase } from './supabase';

let cached = null;

/**
 * Loads the current logged-in user's profile from `cashiers`.
 * Returns the current user's role, branch, account state, and identity.
 * Cached in module scope for the session.
 */
export async function getProfile(force = false) {
  if (cached && !force) return cached;

  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  if (!user) {
    cached = null;
    return null;
  }

  const { data: profile, error: profileError } = await supabase
    .from('cashiers')
    .select(
      'name, email, phone, location, branch_type, role, active, must_change_password, temp_username'
    )
    .eq('id', user.id)
    .maybeSingle();
  if (profileError) throw profileError;
  if (!profile) {
    cached = null;
    return null;
  }

  cached = {
    user,
    branch: profile.branch_type || 'main',
    role: profile.role || 'cashier',
    name: profile.name || '',
    email: profile.email || user.email,
    active: profile.active !== false,
    mustChangePassword: profile.must_change_password === true,
    tempUsername: profile.temp_username || '',
  };
  return cached;
}

export function clearProfileCache() {
  cached = null;
}

/** Is this user allowed to see all branches? */
export function canSeeAllBranches(profile) {
  return profile?.role === 'admin';
}

/** Which dashboard should this user be routed to after login? */
export function getLandingRoute(profile) {
  if (!profile) return '/login';
  if (profile.role === 'franchise_admin') {
    return profile.mustChangePassword ? '/set-password' : '/franchise-dashboard';
  }
  if (profile.role === 'admin') return '/dashboard';
  return '/';
}