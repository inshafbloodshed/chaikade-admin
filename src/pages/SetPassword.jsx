import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { getProfile, clearProfileCache } from '../lib/auth';

export default function SetPassword() {
  const navigate = useNavigate();
  const [profile, setProfile] = useState(null);
  const [checking, setChecking] = useState(true);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    const loadProfile = async () => {
      try {
        const currentProfile = await getProfile(true);
        if (!currentProfile) return navigate('/');
        if (currentProfile.role !== 'franchise_admin') return navigate('/');
        if (!currentProfile.mustChangePassword) {
          return navigate('/franchise-dashboard');
        }
        if (active) setProfile(currentProfile);
      } catch (err) {
        if (active) setError('Unable to load your account: ' + err.message);
      } finally {
        if (active) setChecking(false);
      }
    };
    loadProfile();
    return () => { active = false; };
  }, [navigate]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (password.length < 8)
      return setError('Password must be at least 8 characters');
    if (password !== confirm) return setError('Passwords do not match');

    setSaving(true);
    try {
      const { error: changeError } = await supabase.functions.invoke(
        'change-franchise-password',
        { body: { password } }
      );
      if (changeError) {
        let message = changeError.message;
        if (changeError.context instanceof Response) {
          const payload = await changeError.context.clone().json().catch(() => null);
          if (payload?.error) message = payload.error;
        }
        throw new Error(message);
      }

      clearProfileCache();
      navigate('/franchise-dashboard');
    } catch (err) {
      setError('Failed: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  if (checking) return <div className="auth-container">Loading account…</div>;
  if (!profile) {
    return (
      <div className="auth-container">
        <div className="auth-card">
          <p className="auth-error" role="alert">{error}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-container">
      <div className="auth-card">
        <h1 className="brand">ChaiKade</h1>
        <h2>Set Your Password</h2>
        <p className="admin-subtitle">
          Welcome, <strong>{profile.name || profile.email}</strong>. Please
          choose a new password to continue.
        </p>

        <form className="auth-form" onSubmit={handleSubmit}>
          <label htmlFor="new-password">New password</label>
          <input
            id="new-password"
            type="password"
            placeholder="At least 8 characters"
            autoComplete="new-password"
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          <label htmlFor="confirm-password">Confirm password</label>
          <input
            id="confirm-password"
            type="password"
            autoComplete="new-password"
            minLength={8}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            required
          />

          {error && <p className="error">{error}</p>}

          <button type="submit" disabled={saving}>
            {saving ? 'Saving…' : 'Set Password'}
          </button>
        </form>
      </div>
    </div>
  );
}