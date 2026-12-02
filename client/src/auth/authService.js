import { DEFAULT_SETTINGS, validateSettings } from '../dtuWorkflow.js';
import { hashPassword, passwordProblem, verifyPassword } from './passwords.js';

export const ROLES = { ADMIN: 'admin', TECHNICIAN: 'technician' };

// Seeded on first launch. Passwords are not changed after sign-in, so this stays the admin
// password. Only a salted PBKDF2 hash is shipped, so the password cannot be read out of the app.
export const DEFAULT_ADMIN = {
  username: 'admin',
  credentials: {
    passwordHash: 'MaNwjD9QDB12OYNGicl1ANPCUgAIBuCRYLbPQTBUgdQ=',
    passwordSalt: '40z7kqFHkrofttE3dxnsMw==',
    passwordIterations: 120000
  }
};

// Built-in technician account, created once on every device (only if no "user" account exists).
export const DEFAULT_TECHNICIAN = {
  username: 'user',
  credentials: {
    passwordHash: 'dxCDL8x7F3AFzM2R+QKj+z/BYLrzPGT7zrnB3Ho7rEs=',
    passwordSalt: 'c26AFlShumsz2uujxW9I2w==',
    passwordIterations: 120000
  }
};
const DEFAULT_TECHNICIAN_UPDATE = 'default-technician-2026-10-16';

// One-time update: put the "admin" account on the default password on every existing device,
// even if it was changed before (v2 also undoes passwords set by the removed forced change).
// Recorded per device so it never runs twice.
const ADMIN_PASSWORD_UPDATE = 'admin-default-password-2026-10-15-v2';

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 5 * 60 * 1000;
const USERNAME_PATTERN = /^[A-Za-z0-9._-]{3,32}$/;

const now = () => new Date().toISOString();

// What the UI may see about a user (never the password hash or salt).
const publicUser = (user) => user && ({
  id: user.id,
  username: user.username,
  role: user.role,
  active: user.active,
  mustChangePassword: user.mustChangePassword,
  createdAt: user.createdAt,
  lastLoginAt: user.lastLoginAt,
  lockedUntil: user.lockedUntil
});

class AuthError extends Error {}

export function createAuthService(store) {
  const requireAdmin = (actor) => {
    if (actor?.role !== ROLES.ADMIN) {
      throw new AuthError('Only an administrator can do this.');
    }
  };

  const credentials = async (password) => {
    const { hash, salt, iterations } = await hashPassword(password);
    return { passwordHash: hash, passwordSalt: salt, passwordIterations: iterations };
  };

  const activeAdminCount = async () =>
    (await store.listUsers()).filter((user) => user.role === ROLES.ADMIN && user.active).length;

  return {
    storeKind: store.kind,

    // First launch creates the built-in accounts. Each one-time update runs once per device:
    //  - "admin" is put back on the default password (active, admin role, not locked);
    //  - the "user" technician is added if no account with that name exists yet.
    // Other users are untouched.
    async initialize() {
      const firstLaunch = (await store.listUsers()).length === 0;
      const timestamp = now();

      if (!(await store.getMeta(ADMIN_PASSWORD_UPDATE))) {
        const defaultAdmin = {
          role: ROLES.ADMIN,
          ...DEFAULT_ADMIN.credentials,
          mustChangePassword: false,
          active: true,
          failedAttempts: 0,
          lockedUntil: null,
          updatedAt: timestamp
        };
        const existing = await store.findUserByUsername(DEFAULT_ADMIN.username);
        if (existing) {
          await store.updateUser(existing.id, defaultAdmin);
        } else {
          await store.insertUser({ username: DEFAULT_ADMIN.username, ...defaultAdmin, createdAt: timestamp });
        }
        await store.setMeta(ADMIN_PASSWORD_UPDATE, timestamp);
      }

      if (!(await store.getMeta(DEFAULT_TECHNICIAN_UPDATE))) {
        if (!(await store.findUserByUsername(DEFAULT_TECHNICIAN.username))) {
          await store.insertUser({
            username: DEFAULT_TECHNICIAN.username,
            role: ROLES.TECHNICIAN,
            ...DEFAULT_TECHNICIAN.credentials,
            mustChangePassword: false,
            active: true,
            createdAt: timestamp,
            updatedAt: timestamp
          });
        }
        await store.setMeta(DEFAULT_TECHNICIAN_UPDATE, timestamp);
      }

      return { seeded: firstLaunch };
    },

    async login(username, password) {
      const generic = 'Invalid username or password.';
      const user = await store.findUserByUsername(String(username || '').trim());
      if (!user) {
        throw new AuthError(generic);
      }
      if (user.lockedUntil && Date.parse(user.lockedUntil) > Date.now()) {
        throw new AuthError('Too many failed attempts. Try again in a few minutes.');
      }

      const valid = await verifyPassword(password, {
        hash: user.passwordHash, salt: user.passwordSalt, iterations: user.passwordIterations
      });
      if (!valid) {
        const failedAttempts = (user.failedAttempts || 0) + 1;
        const locked = failedAttempts >= MAX_FAILED_ATTEMPTS;
        await store.updateUser(user.id, {
          failedAttempts: locked ? 0 : failedAttempts,
          lockedUntil: locked ? new Date(Date.now() + LOCKOUT_MS).toISOString() : null
        });
        throw new AuthError(locked ? 'Too many failed attempts. Try again in a few minutes.' : generic);
      }
      if (!user.active) {
        throw new AuthError('This account is disabled. Contact an administrator.');
      }

      const lastLoginAt = now();
      await store.updateUser(user.id, { failedAttempts: 0, lockedUntil: null, lastLoginAt });
      return publicUser({ ...user, lastLoginAt });
    },

    async listUsers(actor) {
      requireAdmin(actor);
      return (await store.listUsers()).map(publicUser);
    },

    async createUser(actor, { username, password, role }) {
      requireAdmin(actor);
      const name = String(username || '').trim();
      if (!USERNAME_PATTERN.test(name)) {
        throw new AuthError('Username must be 3–32 characters: letters, numbers, dot, dash or underscore.');
      }
      if (!Object.values(ROLES).includes(role)) {
        throw new AuthError('Choose a role.');
      }
      const problem = passwordProblem(password, { username: name });
      if (problem) {
        throw new AuthError(problem);
      }
      if (await store.findUserByUsername(name)) {
        throw new AuthError(`The username "${name}" is already taken.`);
      }

      const timestamp = now();
      const id = await store.insertUser({
        username: name,
        role,
        ...(await credentials(password)),
        mustChangePassword: false,
        active: true,
        createdAt: timestamp,
        updatedAt: timestamp
      });
      return publicUser(await store.findUserById(id));
    },

    async updateUser(actor, id, { role, active }) {
      requireAdmin(actor);
      const user = await store.findUserById(id);
      if (!user) {
        throw new AuthError('User not found.');
      }

      const changes = { updatedAt: now() };
      if (role !== undefined) {
        if (!Object.values(ROLES).includes(role)) {
          throw new AuthError('Unknown role.');
        }
        changes.role = role;
      }
      if (active !== undefined) {
        changes.active = Boolean(active);
      }

      const losesAdmin = user.role === ROLES.ADMIN && user.active
        && ((changes.role && changes.role !== ROLES.ADMIN) || changes.active === false);
      if (losesAdmin && id === actor.id) {
        throw new AuthError('You cannot remove your own administrator access.');
      }
      if (losesAdmin && (await activeAdminCount()) <= 1) {
        throw new AuthError('At least one active administrator is required.');
      }

      await store.updateUser(id, changes);
      return publicUser(await store.findUserById(id));
    },

    async deleteUser(actor, id) {
      requireAdmin(actor);
      if (id === actor.id) {
        throw new AuthError('You cannot delete your own account.');
      }
      const user = await store.findUserById(id);
      if (!user) {
        throw new AuthError('User not found.');
      }
      if (user.role === ROLES.ADMIN && user.active && (await activeAdminCount()) <= 1) {
        throw new AuthError('At least one active administrator is required.');
      }
      await store.deleteUser(id);
    },

    // Every signed-in user needs the settings to run the workflow.
    async getSettings() {
      return { ...DEFAULT_SETTINGS, ...((await store.getSettings()) || {}) };
    },

    async saveSettings(actor, settings) {
      requireAdmin(actor);
      const merged = { ...DEFAULT_SETTINGS, ...settings };
      const errors = validateSettings(merged);
      if (errors.length) {
        throw new AuthError(errors.join(' '));
      }
      await store.saveSettings(merged, actor.username);
      return merged;
    }
  };
}
