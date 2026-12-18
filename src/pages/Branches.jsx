import { useState, useEffect, useCallback } from 'react';
import { supabase } from '../lib/supabase';
import AdminSidebar from '../components/AdminSidebar';
import { createFranchiseWithOwner } from '../lib/provisionFranchise';

const emptyForm = () => ({
  id: null,
  display_name: '',
  location: '',
  owner_name: '',
  owner_phone: '',
  royalty_rate: 5,
  active: true,
});

export default function Branches() {
  const [branches, setBranches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [createdCredentials, setCreatedCredentials] = useState(null);

  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(emptyForm());

  const loadBranches = useCallback(async () => {
    setLoading(true);
    const { data, error: err } = await supabase
      .from('franchise_branches')
      .select('*')
      .order('created_at', { ascending: true });
    if (err) console.error(err.message);
    setBranches(data || []);
    setLoading(false);
  }, []);

  useEffect(() => {
    loadBranches();
  }, [loadBranches]);

  const openAdd = () => {
    setForm(emptyForm());
    setError('');
    setShowForm(true);
  };

  const openEdit = (b) => {
    setForm({
      id: b.id,
      display_name: b.display_name,
      location: b.location || '',
      owner_name: b.owner_name || '',
      owner_phone: b.owner_phone || '',
      royalty_rate: b.royalty_rate ?? 5,
      active: b.active ?? true,
    });
    setError('');
    setShowForm(true);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setError('');

    if (!form.display_name.trim()) return setError('Display name is required');
    if (!form.location.trim()) return setError('Location is required');
    if (!form.owner_name.trim()) return setError('Owner name is required');
    if (!form.owner_phone.trim()) return setError('Owner phone is required');

    const rate = Number(form.royalty_rate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100)
      return setError('Royalty rate must be 0–100');

    setSaving(true);
    try {
      if (form.id) {
        const { error: updErr } = await supabase
          .from('franchise_branches')
          .update({
            display_name: form.display_name.trim(),
            location: form.location.trim(),
            owner_name: form.owner_name.trim(),
            owner_phone: form.owner_phone.trim(),
            royalty_rate: rate,
            active: form.active,
            updated_at: new Date().toISOString(),
          })
          .eq('id', form.id);
        if (updErr) throw updErr;
      } else {
        const result = await createFranchiseWithOwner({
          display_name: form.display_name.trim(),
          location: form.location.trim(),
          owner_name: form.owner_name.trim(),
          owner_phone: form.owner_phone.trim(),
          royalty_rate: rate,
          active: form.active,
        });
        setCreatedCredentials(result.credentials);
      }

      setShowForm(false);
      await loadBranches();
    } catch (err) {
      console.error(err);
      setError('Failed to save: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (b) => {
    if (!confirm(`Delete franchise "${b.display_name}"?`)) return;
    const { error: err } = await supabase
      .from('franchise_branches')
      .delete()
      .eq('id', b.id);
    if (err) return alert('Delete failed: ' + err.message);
    await loadBranches();
  };

  return (
    <div className="admin-root">
      <AdminSidebar />

      <main className="admin-main">
        <header className="admin-header">
          <div>
            <h2>Franchise Branches</h2>
            <p>Manage franchise branches, royalty rates, and owners</p>
          </div>
        </header>

        <section className="admin-content">
          <div className="branches-toolbar">
            <button className="admin-refresh-btn" onClick={openAdd}>
              ➕ Add Franchise
            </button>
          </div>

          {loading ? (
            <div className="empty-small">Loading…</div>
          ) : branches.length === 0 ? (
            <div className="empty-small">
              No franchises yet — click <strong>➕ Add Franchise</strong>
            </div>
          ) : (
            <div className="branches-grid">
              {branches.map((b) => (
                <div key={b.id} className="branch-admin-card glass-light">
                  <div className="branch-admin-header">
                    <div>
                      <h4>{b.display_name}</h4>
                      <code className="branch-admin-key">{b.branch_key}</code>
                    </div>
                    <span
                      className={`branch-admin-status ${
                        b.active ? 'active' : 'inactive'
                      }`}
                    >
                      {b.active ? 'Active' : 'Inactive'}
                    </span>
                  </div>
                  <div className="branch-admin-row">
                    <span>Location</span>
                    <strong>{b.location || '—'}</strong>
                  </div>
                  <div className="branch-admin-row">
                    <span>Owner</span>
                    <strong>{b.owner_name || '—'}</strong>
                  </div>
                  <div className="branch-admin-row">
                    <span>Phone</span>
                    <strong>{b.owner_phone || '—'}</strong>
                  </div>
                  <div className="branch-admin-row royalty">
                    <span>Royalty Rate</span>
                    <strong>{b.royalty_rate}%</strong>
                  </div>
                  <div className="branch-admin-actions">
                    <button
                      className="prod-edit-btn"
                      onClick={() => openEdit(b)}
                    >
                      ✏️ Edit
                    </button>
                    <button
                      className="prod-delete-btn"
                      onClick={() => handleDelete(b)}
                    >
                      🗑
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>

      {/* Add / Edit modal */}
      {showForm && (
        <div className="modal-backdrop" onClick={() => setShowForm(false)}>
          <div
            className="modal-card glass"
            onClick={(e) => e.stopPropagation()}
          >
            <h3>{form.id ? 'Edit Franchise' : 'New Franchise'}</h3>
            <p className="modal-sub">
              {form.id
                ? 'Update franchise owner and branch details'
                : 'Create a branch and its franchise owner account'}
            </p>
            <form className="modal-form" onSubmit={handleSave}>
              <div className="grn-field">
                <label>Owner Name</label>
                <input
                  value={form.owner_name}
                  onChange={(e) =>
                    setForm({ ...form, owner_name: e.target.value })
                  }
                  placeholder="Mr. Perera"
                  required
                />
              </div>
              <div className="grn-field">
                <label>Owner Phone</label>
                <input
                  value={form.owner_phone}
                  onChange={(e) =>
                    setForm({ ...form, owner_phone: e.target.value })
                  }
                  placeholder="+94 77 ..."
                  required
                />
              </div>
              <div className="grn-field">
                <label>Display Name</label>
                <input
                  value={form.display_name}
                  onChange={(e) =>
                    setForm({ ...form, display_name: e.target.value })
                  }
                  placeholder="Colombo Fort"
                  required
                />
              </div>
              <div className="grn-field">
                <label>Location</label>
                <input
                  value={form.location}
                  onChange={(e) =>
                    setForm({ ...form, location: e.target.value })
                  }
                  placeholder="Colombo"
                  required
                />
              </div>
              <div className="grn-field">
                <label>Royalty Rate (%)</label>
                <input
                  type="number"
                  min="0"
                  max="100"
                  step="0.1"
                  value={form.royalty_rate}
                  required
                  onChange={(e) =>
                    setForm({ ...form, royalty_rate: e.target.value })
                  }
                />
              </div>
              <div className="grn-field">
                <label>Status</label>
                <select
                  value={form.active ? 'active' : 'inactive'}
                  onChange={(e) =>
                    setForm({ ...form, active: e.target.value === 'active' })
                  }
                >
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                </select>
              </div>

              {error && <p className="error">{error}</p>}

              <div className="grn-form-actions">
                <button
                  type="button"
                  className="filter-reset"
                  onClick={() => setShowForm(false)}
                  disabled={saving}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="admin-refresh-btn"
                  disabled={saving}
                >
                  {saving
                    ? 'Saving…'
                    : form.id
                    ? '💾 Update'
                    : '💾 Save'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {createdCredentials && (
        <div
          className="modal-backdrop"
          onClick={() => setCreatedCredentials(null)}
        >
          <div
            className="modal-card glass"
            onClick={(e) => e.stopPropagation()}
          >
            <h3>Franchise created</h3>
            <p className="modal-sub">
              Share these sign-in details with the owner now. The temporary
              password will not be shown again.
            </p>
            <div className="franchise-credentials">
              <div>
                <span>Username</span>
                <code>{createdCredentials.username}</code>
              </div>
              <div>
                <span>Temporary password</span>
                <code>{createdCredentials.password}</code>
              </div>
            </div>
            <div className="grn-form-actions">
              <button
                type="button"
                className="admin-refresh-btn"
                onClick={() => setCreatedCredentials(null)}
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