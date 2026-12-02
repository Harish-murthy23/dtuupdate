import { useEffect, useRef, useState } from 'react';
import { APP_NAME, APP_VERSION, SUPPORT_CONTACT } from '../appInfo.js';
import logo from '../assets/abis-ib-logo.png';

const REMEMBER_KEY = 'dtu.rememberedUsername';

const readRemembered = () => {
  try {
    return localStorage.getItem(REMEMBER_KEY) || '';
  } catch (error) {
    return '';
  }
};

const writeRemembered = (username) => {
  try {
    if (username) {
      localStorage.setItem(REMEMBER_KEY, username);
    } else {
      localStorage.removeItem(REMEMBER_KEY);
    }
  } catch (error) {
    // Remembering the username is a convenience only.
  }
};

const eyeIcon = 'M12 5C6.5 5 2.7 9.4 1.5 12c1.2 2.6 5 7 10.5 7s9.3-4.4 10.5-7C21.3 9.4 17.5 5 12 5Zm0 11a4 4 0 1 1 0-8 4 4 0 0 1 0 8Z';
const eyeOffIcon = 'M2.3 3.7 3.7 2.3l18 18-1.4 1.4-3.2-3.2A11.5 11.5 0 0 1 12 19c-5.5 0-9.3-4.4-10.5-7a17 17 0 0 1 4.2-5.4L2.3 3.7ZM12 5c5.5 0 9.3 4.4 10.5 7a16.6 16.6 0 0 1-3 4.2L16 12.7A4 4 0 0 0 11.3 8L8.9 5.6C9.9 5.2 10.9 5 12 5Z';
function LoginScreen({ service, onLogin }) {
  const [username, setUsername] = useState(readRemembered);
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(() => Boolean(readRemembered()));
  const [showPassword, setShowPassword] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const passwordRef = useRef(null);
  const usernameRef = useRef(null);

  useEffect(() => {
    // A remembered username only needs the password.
    (readRemembered() ? passwordRef : usernameRef).current?.focus();
  }, [service]);

  const trackCapsLock = (event) => setCapsLock(Boolean(event.getModifierState?.('CapsLock')));

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const user = await service.login(username, password);
      writeRemembered(remember ? user.username : '');
      onLogin(user, password);
    } catch (loginError) {
      setError(loginError.message || 'Sign-in failed.');
      setPassword('');
      passwordRef.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-page">
      <main className="login-card">
        <img className="login-logo" src={logo} alt="ABIS and IB Group" width="250" height="88" />
        <h1 className="login-title">{APP_NAME}</h1>

        <form className="login-form" onSubmit={submit} aria-label="Sign in" noValidate>
          <div className="login-field">
            <label htmlFor="login-username">Username</label>
            <input
              id="login-username"
              ref={usernameRef}
              type="text"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={Boolean(error)}
              required
            />
          </div>

          <div className="login-field">
            <label htmlFor="login-password">Password</label>
            <div className="password-input">
              <input
                id="login-password"
                ref={passwordRef}
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                onKeyDown={trackCapsLock}
                onKeyUp={trackCapsLock}
                onBlur={() => setCapsLock(false)}
                autoComplete="current-password"
                aria-invalid={Boolean(error)}
                aria-describedby={capsLock ? 'login-capslock' : undefined}
                required
              />
              <button
                type="button"
                className="icon-button"
                onClick={() => setShowPassword((current) => !current)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                aria-pressed={showPassword}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                  <path d={showPassword ? eyeOffIcon : eyeIcon} />
                </svg>
              </button>
            </div>
            {capsLock && <p id="login-capslock" className="field-hint warn-text">Caps Lock is on.</p>}
          </div>

          <label className="step-check">
            <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
            Remember my username
          </label>

          {error && <p className="login-error" role="alert">{error}</p>}

          <button type="submit" className="login-submit" disabled={busy || !username.trim() || !password}>
            {busy && <span className="spinner" aria-hidden="true" />}
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>

        <p className="login-support">
          For application-related support, contact {SUPPORT_CONTACT.name}
          <br />
          Mobile: <a href={`tel:+91${SUPPORT_CONTACT.phone}`}>{SUPPORT_CONTACT.phone}</a>
        </p>

        <p className="login-footer">v{APP_VERSION}</p>
      </main>
    </div>
  );
}
export default LoginScreen;
