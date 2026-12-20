import { useEffect, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { clearProfileCache, getProfile } from '../lib/auth';

const adminItems = [
  { to: '/dashboard', label: '📊 Dashboard' },
  { to: '/branches', label: '🏪 Branches' },
  { to: '/franchise-royalties', label: '👑 Franchise Royalties' },
  { to: '/purchases', label: '🧾 Purchases / GRN' },
  { to: '/products', label: '📦 Products & Stock' },
  { to: '/expenses', label: '💸 Expenses' },
  { to: '/product-recipes', label: '🥣 Product Recipes' },
  { to: '/reports', label: '📈 Reports' },
  { to: '/petty-cash', label: '💰 Petty Cash' },
  { to: '/day-end', label: '🌙 Day End' },
  { label: '📋 Orders', disabled: true },
];

const franchiseItems = [
  { to: '/franchise-dashboard', label: '📊 Dashboard' },
  { to: '/franchise/royalties', label: '👑 Royalties & Dues' },
  { to: '/franchise/purchases', label: '🧾 Purchases / GRN' },
  { to: '/franchise/products', label: '📦 Products & Stock' },
  { to: '/franchise/product-recipes', label: '🥣 Product Recipes' },
  { to: '/franchise/expenses', label: '💸 Expenses' },
  { to: '/franchise/reports', label: '📈 Reports' },
  { to: '/franchise/petty-cash', label: '💰 Petty Cash' },
  { to: '/franchise/day-end', label: '🌙 Day End' },
  { to: '/franchise/cashiers', label: '👥 My Cashiers' },
];

export default function AdminSidebar() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [profile, setProfile] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const closeMenu = () => setOpen(false);

  useEffect(() => {
    let active = true;
    getProfile(true)
      .then((currentProfile) => {
        if (active) setProfile(currentProfile);
      })
      .catch((error) => {
        console.error('Unable to load sidebar profile:', error);
      })
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => { active = false; };
  }, []);

  const handleLogout = async () => {
    const { error } = await supabase.auth.signOut();
    if (error) {
      alert('Unable to sign out: ' + error.message);
      return;
    }
    clearProfileCache();
    navigate('/');
  };

  const role = profile?.role;
  const navigationItems =
    role === 'admin'
      ? adminItems
      : role === 'franchise_admin'
      ? franchiseItems
      : [];

  return (
    <>
      <button type="button" className="admin-menu-toggle" aria-label="Open menu"
        onClick={() => setOpen((o) => !o)}>
        <span className={`hamburger ${open ? 'open' : ''}`}>
          <span></span><span></span><span></span>
        </span>
      </button>

      {open && <div className="admin-sidebar-overlay" onClick={closeMenu} />}

      <aside className={`admin-sidebar ${open ? 'open' : ''}`}>
        <div className="admin-brand">
          <h1>Chai<span>Kade</span></h1>
          <span className="admin-tag">
            {role === 'franchise_admin' ? 'Franchise Portal' : 'Admin Portal'}
          </span>
          <button type="button" className="admin-sidebar-close" aria-label="Close menu" onClick={closeMenu}>✕</button>
        </div>

        <nav className="admin-nav" aria-label="Admin navigation">
          {!loaded && <div className="admin-nav-loading">Loading menu…</div>}
          {loaded && navigationItems.map((item) =>
            item.disabled ? (
              <button key={item.label} type="button" className="admin-nav-item" disabled>{item.label}</button>
            ) : (
              <NavLink key={item.to} to={item.to} end onClick={closeMenu}
                className={({ isActive }) => `admin-nav-item${isActive ? ' active' : ''}`}>
                {item.label}
              </NavLink>
            )
          )}
        </nav>

        <button
          type="button"
          className="admin-logout"
          onClick={() => {
            closeMenu();
            handleLogout();
          }}
        >
          Logout
        </button>
      </aside>
    </>
  );
}