import { useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';

const navigationItems = [
  { to: '/dashboard', label: '📊 Dashboard' },
  { to: '/branches', label: '🏪 Branches' },
  { to: '/purchases', label: '🧾 Purchases / GRN' },
  { to: '/products', label: '📦 Products & Stock' },
  { to: '/reports', label: '📈 Reports' },
  { to: '/petty-cash', label: '💰 Petty Cash' },
  { to: '/day-end', label: '🌙 Day End' },
  { label: '📋 Orders', disabled: true },
];

export default function AdminSidebar() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const closeMenu = () => setOpen(false);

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
          <span className="admin-tag">Admin Portal</span>
          <button type="button" className="admin-sidebar-close" aria-label="Close menu" onClick={closeMenu}>✕</button>
        </div>

        <nav className="admin-nav" aria-label="Admin navigation">
          {navigationItems.map((item) =>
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

        <button type="button" className="admin-logout" onClick={() => { closeMenu(); navigate('/'); }}>Logout</button>
      </aside>
    </>
  );
}