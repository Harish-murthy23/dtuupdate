import { isNativeApp } from '../nativeSerialPort.js';

// Users and system settings storage. The Android app keeps them in a local SQLite database on the
// device; a desktop browser keeps the same records in localStorage. Both stores expose:
//   listUsers, findUserByUsername, findUserById, insertUser, updateUser, deleteUser,
//   getSettings, saveSettings, getMeta, setMeta (one-time markers such as applied updates)

const DB_NAME = 'dtuportal';
const BROWSER_KEY = 'dtu.localdb';

const USER_COLUMNS = {
  username: 'username',
  role: 'role',
  passwordHash: 'password_hash',
  passwordSalt: 'password_salt',
  passwordIterations: 'password_iterations',
  mustChangePassword: 'must_change_password',
  active: 'active',
  failedAttempts: 'failed_attempts',
  lockedUntil: 'locked_until',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  lastLoginAt: 'last_login_at'
};
const BOOLEAN_FIELDS = new Set(['mustChangePassword', 'active']);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'technician')),
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_iterations INTEGER NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
`;

function rowToUser(row) {
  if (!row) {
    return null;
  }
  const user = { id: row.id };
  for (const [field, column] of Object.entries(USER_COLUMNS)) {
    const value = row[column] ?? null;
    user[field] = BOOLEAN_FIELDS.has(field) ? Boolean(value) : value;
  }
  return user;
}

const toColumnValue = (field, value) => (BOOLEAN_FIELDS.has(field) ? (value ? 1 : 0) : value ?? null);

// Local SQLite database on the Android device (@capacitor-community/sqlite).
export async function openSqliteStore() {
  const { CapacitorSQLite, SQLiteConnection } = await import('@capacitor-community/sqlite');
  const sqlite = new SQLiteConnection(CapacitorSQLite);

  // After an app reload the native side may still hold the connection from the previous page.
  const consistent = (await sqlite.checkConnectionsConsistency()).result;
  const existing = (await sqlite.isConnection(DB_NAME, false)).result;
  const db = consistent && existing
    ? await sqlite.retrieveConnection(DB_NAME, false)
    : await sqlite.createConnection(DB_NAME, false, 'no-encryption', 1, false);
  await db.open();
  await db.execute(SCHEMA);

  const query = async (statement, values = []) => (await db.query(statement, values)).values || [];
  const run = (statement, values = []) => db.run(statement, values);

  return {
    kind: 'sqlite',
    async listUsers() {
      return (await query('SELECT * FROM users ORDER BY username COLLATE NOCASE')).map(rowToUser);
    },
    async findUserByUsername(username) {
      return rowToUser((await query('SELECT * FROM users WHERE username = ? COLLATE NOCASE', [username]))[0]);
    },
    async findUserById(id) {
      return rowToUser((await query('SELECT * FROM users WHERE id = ?', [id]))[0]);
    },
    async insertUser(user) {
      const fields = Object.keys(USER_COLUMNS).filter((field) => user[field] !== undefined);
      const columns = fields.map((field) => USER_COLUMNS[field]);
      const result = await run(
        `INSERT INTO users (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
        fields.map((field) => toColumnValue(field, user[field]))
      );
      return result.changes?.lastId;
    },
    async updateUser(id, changes) {
      const fields = Object.keys(changes).filter((field) => USER_COLUMNS[field]);
      if (!fields.length) {
        return;
      }
      await run(
        `UPDATE users SET ${fields.map((field) => `${USER_COLUMNS[field]} = ?`).join(', ')} WHERE id = ?`,
        [...fields.map((field) => toColumnValue(field, changes[field])), id]
      );
    },
    async deleteUser(id) {
      await run('DELETE FROM users WHERE id = ?', [id]);
    },
    async getSettings() {
      const row = (await query("SELECT value FROM settings WHERE key = 'system'"))[0];
      return row ? JSON.parse(row.value) : null;
    },
    async saveSettings(settings, updatedBy) {
      await run(
        "INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('system', ?, ?, ?) "
          + 'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by',
        [JSON.stringify(settings), new Date().toISOString(), updatedBy || null]
      );
    },
    async getMeta(key) {
      const row = (await query('SELECT value FROM settings WHERE key = ?', [`meta:${key}`]))[0];
      return row ? row.value : null;
    },
    async setMeta(key, value) {
      await run(
        'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) '
          + 'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
        [`meta:${key}`, String(value), new Date().toISOString()]
      );
    }
  };
}

// Same records in a localStorage-like object (desktop browser, and tests with an in-memory object).
export function createKeyValueStore(storage = globalThis.localStorage) {
  const load = () => {
    try {
      return JSON.parse(storage.getItem(BROWSER_KEY)) || { nextId: 1, users: [], settings: null };
    } catch (error) {
      return { nextId: 1, users: [], settings: null };
    }
  };
  const save = (data) => storage.setItem(BROWSER_KEY, JSON.stringify(data));
  const sameName = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

  return {
    kind: 'browser',
    async listUsers() {
      return load().users.slice().sort((a, b) => a.username.localeCompare(b.username, undefined, { sensitivity: 'base' }));
    },
    async findUserByUsername(username) {
      return load().users.find((user) => sameName(user.username, username)) || null;
    },
    async findUserById(id) {
      return load().users.find((user) => user.id === id) || null;
    },
    async insertUser(user) {
      const data = load();
      if (data.users.some((existing) => sameName(existing.username, user.username))) {
        throw new Error('UNIQUE constraint failed: users.username');
      }
      const id = data.nextId;
      data.nextId += 1;
      data.users.push({ failedAttempts: 0, lockedUntil: null, lastLoginAt: null, ...user, id });
      save(data);
      return id;
    },
    async updateUser(id, changes) {
      const data = load();
      const user = data.users.find((candidate) => candidate.id === id);
      if (user) {
        Object.assign(user, changes);
        save(data);
      }
    },
    async deleteUser(id) {
      const data = load();
      data.users = data.users.filter((user) => user.id !== id);
      save(data);
    },
    async getSettings() {
      return load().settings;
    },
    async saveSettings(settings) {
      const data = load();
      data.settings = settings;
      save(data);
    },
    async getMeta(key) {
      return load().meta?.[key] ?? null;
    },
    async setMeta(key, value) {
      const data = load();
      data.meta = { ...(data.meta || {}), [key]: String(value) };
      save(data);
    }
  };
}

export async function openLocalStore() {
  return isNativeApp() ? openSqliteStore() : createKeyValueStore();
}
