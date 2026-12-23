import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { clearProfileCache } from '../lib/auth';

export default function Login() {
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleLogin = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    clearProfileCache();

    let signedIn = false;
    try {
      const loginName = username.trim();
      const email = loginName.includes('@')
        ? loginName
        : `${loginName}@chaikade.local`;
      const { data, error: signInError } = await supabase.auth.signInWithPassword({
        email,
        password,
      });
      if (signInError) throw signInError;
      if (!data.user) throw new Error('Sign-in returned no user.');
      signedIn = true;

      const { data: profile, error: profileError } = await supabase
        .from('cashiers')
        .select('role, active, must_change_password, branch_type')
        .eq('id', data.user.id)
        .maybeSingle();
      if (profileError) throw profileError;
      if (!profile) throw new Error('Admin profile not found. Contact your administrator.');
      if (profile.active === false) throw new Error('This account is inactive.');
      if (!['admin', 'franchise_admin'].includes(profile.role)) {
        throw new Error('This account does not have portal access.');
      }

      if (profile.role === 'franchise_admin') {
        const { data: branch, error: branchError } = await supabase
          .from('franchise_branches')
          .select('active')
          .eq('branch_key', profile.branch_type)
          .maybeSingle();
        if (branchError) throw branchError;
        if (!branch?.active) throw new Error('This franchise account is inactive.');
        navigate(profile.must_change_password ? '/set-password' : '/franchise-dashboard');
      } else {
        navigate('/dashboard');
      }
    } catch (err) {
      let message = err.message || 'Unable to sign in.';
      if (signedIn) {
        const { error: signOutError } = await supabase.auth.signOut();
        if (signOutError) message += ` Session cleanup failed: ${signOutError.message}`;
      }
      setError(message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-container login-container">
      <div className="auth-card">
        <h1 className="brand">ChaiKade</h1>
        <h2>Admin &amp; Franchise Portal</h2>

        <p className="admin-subtitle">Sign in to your portal account</p>

        <form className="auth-form" onSubmit={handleLogin}>
          <label htmlFor="admin-username">Username or email</label>
          <input
            id="admin-username"
            type="text"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="Admin email or franchise username"
            required
          />

          <label htmlFor="admin-password">Password</label>
          <input
            id="admin-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />

          {error && <p className="auth-error" role="alert">{error}</p>}

          <button className="admin-login-btn" type="submit" disabled={loading}>
            {loading ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>
    </div>
  );
}