import { useEffect, useState } from 'react';
import { ROLES } from './authService.js';
import { passwordProblem } from './passwords.js';

const roleLabel = (role) => (role === ROLES.ADMIN ? 'Admin' : 'Technician');
const formatDate = (value) => (value ? new Date(value).toLocaleString() : 'never');

function UsersPanel({ service, currentUser }) {
  const [users, setUsers] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [form, setForm] = useState({ username: '', password: '', role: ROLES.TECHNICIAN });

  const [confirmDelete, setConfirmDelete] = useState(null);
  const [busy, setBusy] = useState(false);

  const reload = async () => setUsers(await service.listUsers(currentUser));

  useEffect(() => {
    reload().catch((loadError) => setError(loadError.message));
  }, []);

  // Runs an admin action, then refreshes the list and shows the outcome.
  const act = async (task, success) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await task();
      await reload();
      setNotice(success);
      return true;
    } catch (actionError) {
      setError(actionError.message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const createUser = async (event) => {
    event.preventDefault();
    const created = await act(
      () => service.createUser(currentUser, form),
      `User ${form.username.trim()} created. Give them the password you set; it cannot be changed later.`
    );
    if (created) {
      setForm({ username: '', password: '', role: ROLES.TECHNICIAN });
    }
  };

  const createProblem = form.password ? passwordProblem(form.password, { username: form.username.trim() }) : null;

  return (
    <section className="card" aria-label="User management">
      <div className="card-head">
        <div>
          <h2>Users</h2>
          <span className="muted">{users.length} account(s) stored on this device</span>
        </div>
      </div>

      {error && <p className="step-message failed" role="alert">{error}</p>}
      {notice && <p className="step-message done" role="status">{notice}</p>}

      <ul className="user-list">
        {users.map((user) => {
          const isSelf = user.id === currentUser.id;
          const locked = user.lockedUntil && Date.parse(user.lockedUntil) > Date.now();
          return (
            <li key={user.id} className={`user-row${user.active ? '' : ' inactive'}`}>
              <div className="user-main">
                <strong>{user.username}{isSelf && ' (you)'}</strong>
                <span className={`badge ${user.role === ROLES.ADMIN ? 'accent' : 'neutral'}`}>{roleLabel(user.role)}</span>
                {!user.active && <span className="badge danger">Disabled</span>}
                {locked && <span className="badge warn">Locked</span>}
                <span className="muted user-meta">Last sign-in: {formatDate(user.lastLoginAt)}</span>
              </div>

              <div className="step-actions">
                <select
                  aria-label={`Role for ${user.username}`}
                  value={user.role}
                  disabled={busy || isSelf}
                  onChange={(event) => act(() => service.updateUser(currentUser, user.id, { role: event.target.value }), `${user.username} is now ${roleLabel(event.target.value)}.`)}
                >
                  <option value={ROLES.TECHNICIAN}>Technician</option>
                  <option value={ROLES.ADMIN}>Admin</option>
                </select>
                <button
                  type="button"
                  className="ghost small"
                  disabled={busy || isSelf}
                  onClick={() => act(() => service.updateUser(currentUser, user.id, { active: !user.active }), `${user.username} ${user.active ? 'disabled' : 'enabled'}.`)}
                >
                  {user.active ? 'Disable' : 'Enable'}
                </button>

                <button type="button" className="ghost small danger-text" disabled={busy || isSelf} onClick={() => setConfirmDelete(user.id)}>
                  Delete
                </button>
              </div>

              {confirmDelete === user.id && (
                <div className="inline-form confirm">
                  <span>Delete {user.username} permanently?</span>
                  <button type="button" className="danger small" disabled={busy} onClick={async () => { if (await act(() => service.deleteUser(currentUser, user.id), `${user.username} deleted.`)) setConfirmDelete(null); }}>
                    Delete
                  </button>
                  <button type="button" className="ghost small" onClick={() => setConfirmDelete(null)}>Cancel</button>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      <h3 className="section-title">Add user</h3>
      <form className="form-grid two-col" onSubmit={createUser}>
        <div>
          <label className="field-label" htmlFor="new-username">Username</label>
          <input
            id="new-username"
            type="text"
            value={form.username}
            onChange={(event) => setForm((current) => ({ ...current, username: event.target.value }))}
            autoCapitalize="none"
            spellCheck={false}
            autoComplete="off"
            required
          />
        </div>
        <div>
          <label className="field-label" htmlFor="new-role">Role</label>
          <select id="new-role" value={form.role} onChange={(event) => setForm((current) => ({ ...current, role: event.target.value }))}>
            <option value={ROLES.TECHNICIAN}>Technician – run the workflow only</option>
            <option value={ROLES.ADMIN}>Admin – full control</option>
          </select>
        </div>
        <div>
          <label className="field-label" htmlFor="new-password">Password</label>
          <input
            id="new-password"
            type="text"
            value={form.password}
            onChange={(event) => setForm((current) => ({ ...current, password: event.target.value }))}
            autoComplete="off"
            required
          />
          <p className={`field-hint${createProblem ? ' bad' : ''}`}>{createProblem || 'Users cannot change it later. To change it, delete and re-create the user.'}</p>
        </div>
        <div className="form-actions">
          <button type="submit" disabled={busy || !form.username.trim() || !form.password || Boolean(createProblem)}>Create user</button>
        </div>
      </form>
    </section>
  );
}

export default UsersPanel;
