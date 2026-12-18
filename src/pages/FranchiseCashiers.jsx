import { useCallback, useEffect, useState } from 'react';
import AdminSidebar from '../components/AdminSidebar';
import { getProfile } from '../lib/auth';
import { supabase } from '../lib/supabase';

const emptyCashier = { name: '', phone: '', location: '' };

export default function FranchiseCashiers() {
  const [profile, setProfile] = useState(null);
  const [cashiers, setCashiers] = useState([]);
  const [form, setForm] = useState(emptyCashier);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [credentials, setCredentials] = useState(null);
  const [error, setError] = useState('');

  const loadCashiers = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const currentProfile = await getProfile(true);
      if (!currentProfile || currentProfile.role !== 'franchise_admin') {
        throw new Error('A franchise admin account is required.');
      }
      const { data, error: queryError } = await supabase
        .from('cashiers')
        .select('id, name, phone, location, active, created_at, temp_username')
        .eq('branch_type', currentProfile.branch)
        .eq('role', 'cashier')
        .order('created_at', { ascending: false });
      if (queryError) throw queryError;

      setProfile(currentProfile);
      setCashiers(data || []);
    } catch (loadError) {
      setError(loadError.message || 'Unable to load your cashiers.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCashiers();
  }, [loadCashiers]);

  const handleCreate = async (event) => {
    event.preventDefault();
    setError('');
    setSaving(true);
    try {
      const { data, error: invokeError } = await supabase.functions.invoke(
        'create-franchise-cashier',
        {
          body: {
            name: form.name.trim(),
            phone: form.phone.trim(),
            location: form.location.trim(),
          },
        }
      );
      if (invokeError) {
        let message = invokeError.message;
        if (invokeError.context instanceof Response) {
          const payload = await invokeError.context.clone().json().catch(() => null);
          if (payload?.error) message = payload.error;
        }
        throw new Error(message);
      }
      if (!data?.cashier || !data?.credentials) {
        throw new Error('Cashier creation returned incomplete account details.');
      }

      setCredentials(data.credentials);
      setForm(emptyCashier);
      setShowForm(false);
      await loadCashiers();
    } catch (saveError) {
      setError('Failed to create cashier: ' + saveError.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="admin-root">
      <AdminSidebar />
      <main className="admin-main">
        <header className="admin-header">
          <div>
            <h2>My Cashiers</h2>
            <p>Create and manage cashier accounts for your franchise only</p>
          </div>
          <button
            type="button"
            className="admin-refresh-btn"
            onClick={() => {
              setError('');
              setShowForm((open) => !open);
            }}
          >
            {showForm ? 'Cancel' : '➕ Add Cashier'}
          </button>
        </header>

        <section className="admin-content">
          {profile && (
            <div className="empty-small">
              Branch: <strong>{profile.branch}</strong>
            </div>
          )}

          {showForm && (
            <form className="prod-form-card glass-light" onSubmit={handleCreate}>
              <h3>New Cashier</h3>
              <div className="prod-form-grid">
                <div className="grn-field">
                  <label htmlFor="cashier-name">Full name</label>
                  <input
                    id="cashier-name"
                    value={form.name}
                    onChange={(event) =>
                      setForm({ ...form, name: event.target.value })
                    }
                    autoComplete="name"
                    required
                  />
                </div>
                <div className="grn-field">
                  <label htmlFor="cashier-phone">Phone number</label>
                  <input
                    id="cashier-phone"
                    type="tel"
                    value={form.phone}
                    onChange={(event) =>
                      setForm({ ...form, phone: event.target.value })
                    }
                    autoComplete="tel"
                    required
                  />
                </div>
                <div className="grn-field">
                  <label htmlFor="cashier-location">Location (optional)</label>
                  <input
                    id="cashier-location"
                    value={form.location}
                    onChange={(event) =>
                      setForm({ ...form, location: event.target.value })
                    }
                    placeholder="Defaults to franchise location"
                  />
                </div>
              </div>
              {error && <p className="error">{error}</p>}
              <div className="grn-form-actions">
                <button
                  type="button"
                  className="filter-reset"
                  disabled={saving}
                  onClick={() => setShowForm(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="admin-refresh-btn"
                  disabled={saving}
                >
                  {saving ? 'Creating…' : 'Create cashier account'}
                </button>
              </div>
            </form>
          )}

          {error && !showForm && <p className="error">{error}</p>}
          {loading ? (
            <div className="empty-small">Loading cashiers…</div>
          ) : cashiers.length === 0 ? (
            <div className="empty-small">
              No cashiers for this branch yet.
            </div>
          ) : (
            <div className="branches-grid">
              {cashiers.map((cashier) => (
                <article key={cashier.id} className="branch-admin-card glass-light">
                  <div className="branch-admin-header">
                    <h4>{cashier.name}</h4>
                    <span
                      className={`branch-admin-status ${
                        cashier.active ? 'active' : 'inactive'
                      }`}
                    >
                      {cashier.active ? 'Active' : 'Inactive'}
                    </span>
                  </div>
                  <div className="branch-admin-row">
                    <span>Username</span>
                    <strong>{cashier.temp_username || '—'}</strong>
                  </div>
                  <div className="branch-admin-row">
                    <span>Phone</span>
                    <strong>{cashier.phone || '—'}</strong>
                  </div>
                  <div className="branch-admin-row">
                    <span>Location</span>
                    <strong>{cashier.location || '—'}</strong>
                  </div>
                  <div className="branch-admin-row">
                    <span>Created</span>
                    <strong>
                      {new Date(cashier.created_at).toLocaleDateString()}
                    </strong>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </main>

      {credentials && (
        <div className="modal-backdrop" onClick={() => setCredentials(null)}>
          <div
            className="modal-card glass"
            onClick={(event) => event.stopPropagation()}
          >
            <h3>Cashier account created</h3>
            <p className="modal-sub">
              Share these details securely. The temporary password is shown
              only once.
            </p>
            <div className="franchise-credentials">
              <div>
                <span>Username</span>
                <code>{credentials.username}</code>
              </div>
              <div>
                <span>Temporary password</span>
                <code>{credentials.password}</code>
              </div>
            </div>
            <div className="grn-form-actions">
              <button
                type="button"
                className="admin-refresh-btn"
                onClick={() => setCredentials(null)}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
