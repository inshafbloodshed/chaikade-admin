import { useNavigate } from 'react-router-dom';

export default function Login() {
  const navigate = useNavigate();

  const handleLogin = () => {
    navigate('/dashboard');
  };

  return (
    <div className="auth-container">
      <div className="auth-card">
        <h1 className="brand">ChaiKade</h1>
        <h2>Admin Portal</h2>

        <p className="admin-subtitle">
          Click below to enter the Admin Dashboard
        </p>

        <button className="admin-login-btn" onClick={handleLogin}>
          Login as Admin
        </button>
      </div>
    </div>
  );
}