import { useEffect, useState } from 'react';
import {
  BrowserRouter,
  Routes,
  Route,
  Navigate,
  Outlet,
  useLocation,
} from 'react-router-dom';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Products from './pages/Products';
import ProductRecipes from './pages/ProductRecipes';
import Purchases from './pages/Purchases';
import PettyCash from './pages/PettyCash';
import DayEndAdmin from './pages/DayEndAdmin';
import Reports from './pages/Reports';
import Branches from './pages/Branches';
import FranchiseCashiers from './pages/FranchiseCashiers';
import FranchiseRoyalties from './pages/FranchiseRoyalties';
import Expenses from './pages/Expenses';
import SetPassword from './pages/SetPassword';
import { getProfile } from './lib/auth';
import { supabase } from './lib/supabase';

function RequireRole({ role }) {
  const location = useLocation();
  const [access, setAccess] = useState({ path: null, status: 'loading' });

  useEffect(() => {
    let active = true;
    const setResult = (status) => {
      if (active) setAccess({ path: location.pathname, status });
    };
    const verify = async () => {
      try {
        const profile = await getProfile(true);
        if (!profile || profile.role !== role || profile.active === false) {
          setResult('denied');
          return;
        }

        if (role === 'franchise_admin') {
          const { data: branch, error } = await supabase
            .from('franchise_branches')
            .select('active')
            .eq('branch_key', profile.branch)
            .maybeSingle();
          if (error) throw error;
          if (!branch?.active) {
            setResult('denied');
            return;
          }

          if (profile.mustChangePassword && location.pathname !== '/set-password') {
            setResult('change-password');
            return;
          }
          if (!profile.mustChangePassword && location.pathname === '/set-password') {
            setResult('franchise-home');
            return;
          }
        }

        setResult('authorized');
      } catch (error) {
        console.error('Unable to verify portal access:', error);
        setResult('denied');
      }
    };

    verify();
    return () => { active = false; };
  }, [location.pathname, role]);

  const status = access.path === location.pathname ? access.status : 'loading';
  if (status === 'loading') {
    return <div className="empty-small">Checking account…</div>;
  }
  if (status === 'denied') return <Navigate to="/" replace />;
  if (status === 'change-password') return <Navigate to="/set-password" replace />;
  if (status === 'franchise-home') {
    return <Navigate to="/franchise-dashboard" replace />;
  }
  return <Outlet />;
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Login />} />
        <Route element={<RequireRole role="admin" />}>
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/branches" element={<Branches />} />
          <Route path="/franchise-royalties" element={<FranchiseRoyalties />} />
          <Route path="/products" element={<Products />} />
          <Route path="/expenses" element={<Expenses />} />
          <Route path="/product-recipes" element={<ProductRecipes />} />
          <Route path="/purchases" element={<Purchases />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/petty-cash" element={<PettyCash />} />
          <Route path="/day-end" element={<DayEndAdmin />} />
        </Route>
        <Route element={<RequireRole role="franchise_admin" />}>
          <Route path="/franchise-dashboard" element={<Dashboard />} />
          <Route path="/franchise/purchases" element={<Purchases />} />
          <Route path="/franchise/products" element={<Products />} />
          <Route path="/franchise/product-recipes" element={<ProductRecipes />} />
          <Route path="/franchise/expenses" element={<Expenses />} />
          <Route path="/franchise/reports" element={<Reports />} />
          <Route path="/franchise/petty-cash" element={<PettyCash />} />
          <Route path="/franchise/day-end" element={<DayEndAdmin />} />
          <Route path="/franchise/cashiers" element={<FranchiseCashiers />} />
          <Route path="/franchise/royalties" element={<FranchiseRoyalties />} />
          <Route path="/set-password" element={<SetPassword />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}