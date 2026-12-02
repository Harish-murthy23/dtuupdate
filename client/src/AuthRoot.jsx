import { useEffect, useState } from 'react';
import App from './App.jsx';
import LoginScreen from './auth/LoginScreen.jsx';
import { createAuthService } from './auth/authService.js';
import { openLocalStore } from './auth/storage.js';

// Open the database and seed the default admin once, even if React mounts twice in development.
let servicePromise = null;
const getService = () => {
  servicePromise ??= (async () => {
    const service = createAuthService(await openLocalStore());
    await service.initialize();
    return service;
  })();
  return servicePromise;
};

function AuthRoot() {
  const [service, setService] = useState(null);
  const [startupError, setStartupError] = useState('');
  const [session, setSession] = useState(null);
  const [settings, setSettings] = useState(null);

  useEffect(() => {
    // Never leave the user on "Loading…": report a stalled start instead.
    const timer = setTimeout(() => {
      setStartupError('Startup is taking too long. Reload the page; if it keeps happening, restart the device.');
    }, 15000);

    getService()
      .then((loaded) => {
        clearTimeout(timer);
        setStartupError('');
        setService(loaded);
      })
      .catch((error) => {
        clearTimeout(timer);
        setStartupError(error?.message || 'The local database could not be opened.');
      });

    return () => clearTimeout(timer);
  }, []);

  const handleLogin = async (user) => {
    setSettings(await service.getSettings());
    setSession(user);
  };

  const logout = () => setSession(null);

  if (startupError) {
    return (
      <div className="auth-screen">
        <div className="card auth-card">
          <h2>Cannot start</h2>
          <p className="step-message failed">{startupError}</p>
        </div>
      </div>
    );
  }

  if (!service) {
    return <div className="auth-screen"><p className="muted">Loading…</p></div>;
  }

  if (!session) {
    return <LoginScreen service={service} onLogin={handleLogin} />;
  }

  return (
    <App
      user={session}
      service={service}
      settings={settings}
      onSettingsSaved={setSettings}
      onLogout={logout}
    />
  );
}

export default AuthRoot;
