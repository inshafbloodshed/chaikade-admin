import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import AdminSidebar from '../components/AdminSidebar';

const emptyForm = () => ({
  id: null,
  branch_key: '',
  display_name: '',
  location: '',
  owner_name: '',
  owner_phone: '',
  royalty_rate: 5,
  active: true,
});

export default function Branches() {
  const navigate = useNavigate();

  const [branches, setBranches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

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
      branch_key: b.branch_key,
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

    const key = form.branch_key.trim().toLowerCase().replace(/\s+/g, '-');
    if (!key) return setError('Branch key is required');
    if (!/^[a-z0-9-]+$/.test(key))
      return setError('Branch key must be lowercase, alphanumeric, or dash only');
    if (!form.display_name.trim()) return setError('Display name is required');

    const rate = Number(form.royalty_rate);
    if (isNaN(rate) || rate < 0 || rate > 100)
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
        const { error: insErr } = await supabase
          .from('franchise_branches')
          .insert({
            branch_key: key,
            display_name: form.display_name.trim(),
            location: form.location.trim(),
            owner_name: form.owner_name.trim(),
            owner_phone: form.owner_phone.trim(),
            royalty_rate: rate,
            active: form.active,
          });
        if (insErr) throw insErr;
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
              Add a franchise branch with a unique key
            </p>
            <form className="modal-form" onSubmit={handleSave}>
              <div className="grn-field">
                <label>Branch Key (unique)</label>
                <input
                  value={form.branch_key}
                  onChange={(e) =>
                    setForm({ ...form, branch_key: e.target.value })
                  }
                  placeholder="franchise-colombo"
                  disabled={!!form.id}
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
                />
              </div>
              <div className="grn-field">
                <label>Owner Name</label>
                <input
                  value={form.owner_name}
                  onChange={(e) =>
                    setForm({ ...form, owner_name: e.target.value })
                  }
                  placeholder="Mr. Perera"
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
                  onChange={(e) =>
                    setForm({ ...form, royalty_rate: e.target.value })
                  }
                />
              </div>
              <div className="grn-field">
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={form.active}
                    onChange={(e) =>
                      setForm({ ...form, active: e.target.checked })
                    }
                  />
                  &nbsp;Active
                </label>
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
    </div>
  );
}