import { useState, useEffect, useCallback, useMemo } from 'react';
import { supabase } from '../lib/supabase';
import AdminSidebar from '../components/AdminSidebar';
import { createFranchiseWithOwner } from '../lib/provisionFranchise';
import './Branches.css';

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
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  const loadBranches = useCallback(async () => {
    setLoading(true);
    setError('');
    const { data, error: err } = await supabase
      .from('franchise_branches')
      .select('*')
      .order('created_at', { ascending: true });
    if (err) {
      setError(`Unable to load franchise branches: ${err.message}`);
    } else {
      setBranches(data || []);
    }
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
    setError('');
    try {
      const { error: deleteError } = await supabase
        .from('franchise_branches')
        .delete()
        .eq('id', b.id);
      if (deleteError) throw deleteError;
      await loadBranches();
    } catch (deleteError) {
      setError(`Delete failed: ${deleteError.message}`);
    }
  };

  const branchCounts = useMemo(() => ({
    total: branches.length,
    active: branches.filter((branch) => branch.active).length,
    inactive: branches.filter((branch) => !branch.active).length,
  }), [branches]);
  const visibleBranches = useMemo(() => {
    const query = search.trim().toLowerCase();
    return branches.filter((branch) => {
      const matchesStatus = statusFilter === 'all'
        || (statusFilter === 'active' ? branch.active : !branch.active);
      const searchableText = [
        branch.display_name,
        branch.location,
        branch.owner_name,
        branch.owner_phone,
        branch.branch_key,
      ].join(' ').toLowerCase();
      return matchesStatus && (!query || searchableText.includes(query));
    });
  }, [branches, search, statusFilter]);

  return (
    <div className="admin-root branches-page">
      <AdminSidebar />

      <main className="admin-main">
        <header className="admin-header branches-page-header">
          <div>
            <span className="branches-eyebrow">NETWORK MANAGEMENT</span>
            <h2>Franchise Branches</h2>
            <p>Manage branch profiles, ownership, account status, and royalty rates.</p>
          </div>
          <button type="button" className="branches-add-button" onClick={openAdd}>
            <span aria-hidden="true">+</span>
            Add franchise
          </button>
        </header>

        <section className="admin-content branches-page-content">
          <div className="branches-stat-grid" aria-label="Branch totals">
            <article className="branches-stat-card">
              <span className="branches-stat-icon total" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m3.5 10 8.5-7 8.5 7v10a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1V10Z" />
                  <path d="M9 21v-7h6v7" />
                </svg>
              </span>
              <div><span>Total branches</span><strong>{branchCounts.total}</strong></div>
            </article>
            <article className="branches-stat-card">
              <span className="branches-stat-icon active" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m5 12.5 4.5 4L19 7" />
                </svg>
              </span>
              <div><span>Active</span><strong>{branchCounts.active}</strong></div>
            </article>
            <article className="branches-stat-card">
              <span className="branches-stat-icon inactive" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M9 9v6M15 9v6" />
                </svg>
              </span>
              <div><span>Inactive</span><strong>{branchCounts.inactive}</strong></div>
            </article>
          </div>

          <div className="branches-tools">
            <div className="branches-search">
              <span aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                  <circle cx="10.8" cy="10.8" r="6.8" />
                  <path d="m16 16 4.5 4.5" />
                </svg>
              </span>
              <input
                type="search"
                aria-label="Search franchises"
                placeholder="Search branch, owner, location, or phone"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            <label className="branches-filter">
              <span>Status</span>
              <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                <option value="all">All branches</option>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </label>
            <span className="branches-result-count">
              Showing {visibleBranches.length} of {branches.length}
            </span>
          </div>

          {error && <div className="branches-alert" role="alert">{error}</div>}
          {loading ? (
            <div className="branches-empty">
              <span className="branches-loader" aria-hidden="true" />
              Loading franchise branches…
            </div>
          ) : branches.length === 0 ? (
            <div className="branches-empty">
              <span className="branches-empty-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m3.5 10 8.5-7 8.5 7v10a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1V10Z" />
                  <path d="M9 21v-7h6v7" />
                </svg>
              </span>
              <h3>No franchises yet</h3>
              <p>Create your first branch to begin managing franchise operations.</p>
              <button type="button" className="branches-add-button" onClick={openAdd}>
                <span aria-hidden="true">+</span>
                Add first franchise
              </button>
            </div>
          ) : visibleBranches.length === 0 ? (
            <div className="branches-empty compact">
              <h3>No branches match your search</h3>
              <p>Try another name, location, phone number, or status.</p>
              <button type="button" className="branches-reset-button" onClick={() => {
                setSearch('');
                setStatusFilter('all');
              }}>
                Clear filters
              </button>
            </div>
          ) : (
            <div className="branches-grid">
              {visibleBranches.map((b) => (
                <article key={b.id} className={`branch-admin-card ${b.active ? '' : 'is-inactive'}`}>
                  <div className="branch-card-topline" />
                  <div className="branch-admin-header">
                    <div className="branch-identity">
                      <span className="branch-card-icon" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M3.5 10 12 3l8.5 7v10a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1V10Z" />
                          <path d="M9 21v-7h6v7M8 10h.01M16 10h.01" />
                        </svg>
                      </span>
                      <div className="branch-identity-copy">
                        <h3>{b.display_name}</h3>
                        <code className="branch-admin-key">{b.branch_key}</code>
                      </div>
                    </div>
                    <span
                      className={`branch-admin-status ${
                        b.active ? 'active' : 'inactive'
                      }`}
                    >
                      <span aria-hidden="true" />
                      {b.active ? 'Active' : 'Inactive'}
                    </span>
                  </div>

                  <div className="branch-card-details">
                    <div className="branch-detail">
                      <span className="branch-detail-icon" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0Z" />
                          <circle cx="12" cy="10" r="2.2" />
                        </svg>
                      </span>
                      <div><span>Location</span><strong>{b.location || 'Not set'}</strong></div>
                    </div>
                    <div className="branch-detail">
                      <span className="branch-detail-icon" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                          <circle cx="12" cy="8" r="3.5" />
                          <path d="M5 21a7 7 0 0 1 14 0" />
                        </svg>
                      </span>
                      <div><span>Branch owner</span><strong>{b.owner_name || 'Not set'}</strong></div>
                    </div>
                    <div className="branch-detail">
                      <span className="branch-detail-icon" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M7 3H4a1 1 0 0 0-1 1c0 9.4 7.6 17 17 17a1 1 0 0 0 1-1v-3l-5-2-2 2a14 14 0 0 1-8-8l2-2-1-4Z" />
                        </svg>
                      </span>
                      <div><span>Contact number</span><strong>{b.owner_phone || 'Not set'}</strong></div>
                    </div>
                  </div>

                  <div className="branch-royalty-summary">
                    <div>
                      <span>Royalty rate</span>
                      <small>Applied to branch sales</small>
                    </div>
                    <strong>{Number(b.royalty_rate ?? 5)}<span>%</span></strong>
                  </div>
                  <div className="branch-admin-actions">
                    <button
                      type="button"
                      className="prod-edit-btn"
                      onClick={() => openEdit(b)}
                    >
                      <span aria-hidden="true">✎</span>
                      Edit branch
                    </button>
                    <button
                      type="button"
                      className="prod-delete-btn"
                      onClick={() => handleDelete(b)}
                      aria-label={`Delete ${b.display_name}`}
                      title="Delete branch"
                    >
                      <span aria-hidden="true">×</span>
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </main>

      {/* Add / Edit modal */}
      {showForm && (
        <div className="modal-backdrop branches-modal-backdrop" onClick={() => !saving && setShowForm(false)}>
          <div
            className="modal-card glass branches-modal-card"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="branches-form-title"
          >
            <div className="branches-modal-heading">
              <span className="branches-modal-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m3.5 10 8.5-7 8.5 7v10a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1V10Z" />
                  <path d="M9 21v-7h6v7" />
                </svg>
              </span>
              <div>
                <span className="branches-eyebrow">{form.id ? 'BRANCH SETTINGS' : 'NEW LOCATION'}</span>
                <h3 id="branches-form-title">{form.id ? 'Edit franchise branch' : 'Create a franchise branch'}</h3>
                <p>{form.id ? 'Update the branch profile and royalty settings.' : 'Add branch and owner details to create a portal account.'}</p>
              </div>
              <button type="button" className="branches-modal-close" onClick={() => setShowForm(false)} disabled={saving} aria-label="Close form">
                ×
              </button>
            </div>
            <form className="modal-form" onSubmit={handleSave}>
              <div className="branches-form-grid">
                <div className="grn-field">
                  <label htmlFor="branch-display-name">Branch name</label>
                  <input
                    id="branch-display-name"
                    value={form.display_name}
                    onChange={(e) => setForm({ ...form, display_name: e.target.value })}
                    placeholder="e.g. Colombo Fort"
                    required
                  />
                </div>
                <div className="grn-field">
                  <label htmlFor="branch-location">Location</label>
                  <input
                    id="branch-location"
                    value={form.location}
                    onChange={(e) => setForm({ ...form, location: e.target.value })}
                    placeholder="e.g. Colombo"
                    required
                  />
                </div>
                <div className="grn-field">
                  <label htmlFor="branch-owner-name">Owner name</label>
                  <input
                    id="branch-owner-name"
                    value={form.owner_name}
                    onChange={(e) => setForm({ ...form, owner_name: e.target.value })}
                    placeholder="Full name"
                    autoComplete="name"
                    required
                  />
                </div>
                <div className="grn-field">
                  <label htmlFor="branch-owner-phone">Owner phone</label>
                  <input
                    id="branch-owner-phone"
                    type="tel"
                    value={form.owner_phone}
                    onChange={(e) => setForm({ ...form, owner_phone: e.target.value })}
                    placeholder="+94 77 123 4567"
                    autoComplete="tel"
                    required
                  />
                </div>
                <div className="grn-field">
                  <label htmlFor="branch-royalty-rate">Royalty rate</label>
                  <div className="branches-rate-input">
                    <input
                      id="branch-royalty-rate"
                      type="number"
                      min="0"
                      max="100"
                      step="0.1"
                      value={form.royalty_rate}
                      required
                      onChange={(e) => setForm({ ...form, royalty_rate: e.target.value })}
                    />
                    <span>%</span>
                  </div>
                </div>
                <div className="grn-field">
                  <label htmlFor="branch-status">Branch status</label>
                  <select
                    id="branch-status"
                    value={form.active ? 'active' : 'inactive'}
                    onChange={(e) => setForm({ ...form, active: e.target.value === 'active' })}
                  >
                    <option value="active">Active</option>
                    <option value="inactive">Inactive</option>
                  </select>
                </div>
              </div>

              {!form.id && (
                <p className="branches-form-hint">
                  The owner’s sign-in credentials will be created after saving and shown once.
                </p>
              )}
              {error && <p className="error" role="alert">{error}</p>}

              <div className="grn-form-actions branches-modal-actions">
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
                  {saving ? 'Saving…' : form.id ? 'Save changes' : 'Create franchise'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {createdCredentials && (
        <div
          className="modal-backdrop branches-modal-backdrop"
          onClick={() => setCreatedCredentials(null)}
        >
          <div
            className="modal-card glass branches-modal-card branches-credentials-card"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="branch-created-title"
          >
            <span className="branches-success-icon" aria-hidden="true">✓</span>
            <span className="branches-eyebrow">ACCOUNT READY</span>
            <h3 id="branch-created-title">Franchise created</h3>
            <p className="branches-credentials-copy">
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