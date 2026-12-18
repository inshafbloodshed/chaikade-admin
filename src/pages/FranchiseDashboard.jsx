import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { clearProfileCache, getProfile } from '../lib/auth';

export default function FranchiseDashboard() {
  const navigate = useNavigate();
  const [branch, setBranch] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    const loadBranch = async () => {
      try {
        const profile = await getProfile(true);
        if (!profile) {
          navigate('/');
          return;
        }

        const { data, error: branchError } = await supabase
          .from('franchise_branches')
          .select('display_name, location, owner_name, royalty_rate')
          .eq('branch_key', profile.branch)
          .maybeSingle();
        if (branchError) throw branchError;
        if (!data) throw new Error('Your franchise branch could not be found.');
        if (active) setBranch(data);
      } catch (err) {
        if (active) setError(err.message || 'Unable to load your franchise.');
      }
    };

    loadBranch();
    return () => { active = false; };
  }, [navigate]);

  const handleLogout = async () => {
    const { error: signOutError } = await supabase.auth.signOut();
    if (signOutError) {
      setError('Unable to sign out: ' + signOutError.message);
      return;
    }
    clearProfileCache();
    navigate('/');
  };

  return (
    <main className="franchise-dashboard">
      <header>
        <div>
          <h1>ChaiKade Franchise</h1>
          <p>Franchise owner portal</p>
        </div>
        <button className="admin-refresh-btn" onClick={handleLogout}>
          Sign out
        </button>
      </header>

      {error ? (
        <p className="error">{error}</p>
      ) : branch ? (
        <section className="franchise-home-card glass-light">
          <h2>{branch.display_name}</h2>
          <p>{branch.location}</p>
          <div className="branch-admin-row">
            <span>Owner</span>
            <strong>{branch.owner_name}</strong>
          </div>
          <div className="branch-admin-row royalty">
            <span>Royalty rate</span>
            <strong>{branch.royalty_rate}%</strong>
          </div>
        </section>
      ) : (
        <p>Loading your franchise…</p>
      )}
    </main>
  );
}
