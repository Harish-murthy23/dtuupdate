import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_ADMIN, ROLES, createAuthService } from './authService.js';
import { createKeyValueStore } from './storage.js';
import { hashPassword, passwordProblem, verifyPassword } from './passwords.js';
import { DEFAULT_SETTINGS, buildConfigCommands } from '../dtuWorkflow.js';

// The app only ships a hash of this; the plain text lives in this test file alone.
const DEFAULT_ADMIN_PASSWORD = 'Hm@7987007015';

const memoryStorage = () => {
  const data = new Map();
  return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)) };
};

async function signedInAdmin() {
  const service = createAuthService(createKeyValueStore(memoryStorage()));
  await service.initialize();
  const admin = await service.login(DEFAULT_ADMIN.username, DEFAULT_ADMIN_PASSWORD);
  return { service, admin };
}
test('hashes passwords with a salt and verifies them', async () => {
  const record = await hashPassword('Secret123');
  const again = await hashPassword('Secret123');

  assert.notEqual(record.hash, again.hash, 'random salt gives different hashes');
  assert.equal(await verifyPassword('Secret123', record), true);
  assert.equal(await verifyPassword('secret123', record), false);
  assert.equal(passwordProblem('short1'), 'Password must be at least 8 characters.');
  assert.match(passwordProblem('onlyletters'), /letters and numbers/);
  assert.match(passwordProblem('tech12345', { username: 'tech' }), /username/);
});

test('seeds one default admin on first launch; nobody is asked to change a password', async () => {
  const storage = memoryStorage();
  const service = createAuthService(createKeyValueStore(storage));

  assert.deepEqual(await service.initialize(), { seeded: true });
  assert.deepEqual(await service.initialize(), { seeded: false });

  const user = await service.login('ADMIN', DEFAULT_ADMIN_PASSWORD);
  assert.equal(user.role, ROLES.ADMIN);
  assert.equal(user.mustChangePassword, false);
  assert.equal('passwordHash' in user, false, 'hash is never exposed to the UI');
  assert.doesNotMatch(storage.getItem('dtu.localdb'), /Hm@7987007015/, 'plain password is not stored');
  assert.equal('changeOwnPassword' in service, false, 'passwords cannot be changed after sign-in');
  assert.equal((await service.login('admin', DEFAULT_ADMIN_PASSWORD)).role, ROLES.ADMIN, 'signs in again with the same password');
});
test('the shipped app code never contains the default password in plain text', async () => {
  const { readFile } = await import('node:fs/promises');
  for (const file of ['./authService.js', './LoginScreen.jsx', './storage.js']) {
    const source = await readFile(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /Hm@7987007015/, file);
    assert.doesNotMatch(source, /Admin@123/, file);
  }
});

// A device set up before the update: admin changed its password, then got locked and disabled.
async function deviceFromBeforeTheUpdate() {
  const storage = memoryStorage();
  const store = createKeyValueStore(storage);
  const timestamp = new Date().toISOString();
  const chosen = await hashPassword('MyOwnPass2026');
  await store.insertUser({
    username: 'admin', role: ROLES.ADMIN, passwordHash: chosen.hash, passwordSalt: chosen.salt,
    passwordIterations: chosen.iterations, mustChangePassword: false, active: false,
    failedAttempts: 4, lockedUntil: new Date(Date.now() + 60000).toISOString(), createdAt: timestamp, updatedAt: timestamp
  });
  const tech = await hashPassword('Field2026x');
  await store.insertUser({
    username: 'tech01', role: ROLES.TECHNICIAN, passwordHash: tech.hash, passwordSalt: tech.salt,
    passwordIterations: tech.iterations, mustChangePassword: false, active: true, createdAt: timestamp, updatedAt: timestamp
  });
  return store;
}

test('one-time update lets admin sign in with the default password on an existing device', async () => {
  const service = createAuthService(await deviceFromBeforeTheUpdate());
  await service.initialize();

  const admin = await service.login('admin', DEFAULT_ADMIN_PASSWORD);
  assert.equal(admin.role, ROLES.ADMIN);
  assert.equal(admin.active, true);
  assert.equal(admin.mustChangePassword, false);
  await assert.rejects(service.login('admin', 'MyOwnPass2026'), /Invalid username or password/);
  assert.equal((await service.login('tech01', 'Field2026x')).role, ROLES.TECHNICIAN, 'other users are untouched');
});

test('one-time update runs only once per device', async () => {
  const store = await deviceFromBeforeTheUpdate();
  const service = createAuthService(store);
  await service.initialize();

  // Anything changed afterwards (e.g. by a later version) is not overwritten on the next start.
  const changed = await hashPassword('Changed2026x');
  const admin = await store.findUserByUsername('admin');
  await store.updateUser(admin.id, { passwordHash: changed.hash, passwordSalt: changed.salt, passwordIterations: changed.iterations });

  await service.initialize();
  assert.equal((await service.login('admin', 'Changed2026x')).role, ROLES.ADMIN);
  await assert.rejects(service.login('admin', DEFAULT_ADMIN_PASSWORD), /Invalid username or password/);
});
test('one-time update re-creates a deleted admin account', async () => {
  const store = await deviceFromBeforeTheUpdate();
  await store.deleteUser((await store.findUserByUsername('admin')).id);

  const service = createAuthService(store);
  await service.initialize();
  assert.equal((await service.login('admin', DEFAULT_ADMIN_PASSWORD)).role, ROLES.ADMIN);
});
test('locks an account after repeated wrong passwords', async () => {
  const { service } = await signedInAdmin();

  for (let attempt = 1; attempt < 5; attempt += 1) {
    await assert.rejects(service.login('admin', 'wrong-pass1'), /Invalid username or password/);
  }
  await assert.rejects(service.login('admin', 'wrong-pass1'), /Too many failed attempts/);
  await assert.rejects(service.login('admin', DEFAULT_ADMIN_PASSWORD), /Too many failed attempts/, 'even the right password waits out the lock');
});

test('admins manage technicians; technicians cannot manage anything', async () => {
  const { service, admin } = await signedInAdmin();

  const tech = await service.createUser(admin, { username: 'tech01', password: 'Field2026x', role: ROLES.TECHNICIAN });
  assert.equal(tech.mustChangePassword, false);
  await assert.rejects(service.createUser(admin, { username: 'TECH01', password: 'Field2026x', role: ROLES.TECHNICIAN }), /already taken/);

  const techSession = await service.login('tech01', 'Field2026x');
  await assert.rejects(service.listUsers(techSession), /Only an administrator/);
  await assert.rejects(service.createUser(techSession, { username: 'x123', password: 'Field2026x', role: ROLES.ADMIN }), /Only an administrator/);
  await assert.rejects(service.saveSettings(techSession, { targetFirmware: 'X' }), /Only an administrator/);

  await service.updateUser(admin, tech.id, { active: false });
  await assert.rejects(service.login('tech01', 'Field2026x'), /disabled/);

  await service.updateUser(admin, tech.id, { active: true });
  assert.equal((await service.login('tech01', 'Field2026x')).mustChangePassword, false, 'technician keeps the password the admin set');
  assert.equal('resetPassword' in service, false, 'admins cannot reset other users\' passwords');

  await service.deleteUser(admin, tech.id);
  assert.deepEqual((await service.listUsers(admin)).map((user) => user.username), ['admin', 'user']);
});

test('always keeps at least one active administrator', async () => {
  const { service, admin } = await signedInAdmin();

  await assert.rejects(service.deleteUser(admin, admin.id), /your own account/);
  await assert.rejects(service.updateUser(admin, admin.id, { role: ROLES.TECHNICIAN }), /your own administrator access/);

  const second = await service.createUser(admin, { username: 'admin2', password: 'Second2026', role: ROLES.ADMIN });
  await service.updateUser(admin, second.id, { active: false });
  await service.deleteUser(admin, second.id);
  assert.deepEqual((await service.listUsers(admin)).map((user) => user.username), ['admin', 'user']);
});

test('saved settings drive the workflow commands for every user', async () => {
  const { service, admin } = await signedInAdmin();

  assert.deepEqual(await service.getSettings(), DEFAULT_SETTINGS);
  await assert.rejects(service.saveSettings(admin, { caCertUrl: 'not-a-url' }), /CA certificate URL/);
  await assert.rejects(service.saveSettings(admin, { configCommands: 'AT+VER\nREBOOT' }), /must start with "AT"/);

  const saved = await service.saveSettings(admin, {
    mqttPassword: 'NewPass99',
    configCommands: '# comment\nAT+MQAUTH1={DEVICE_ID}/up,mqtt,{MQTT_PASSWORD}\nAT+HJREG=SAVE'
  });
  assert.equal((await service.getSettings()).mqttPassword, 'NewPass99');

  const commands = buildConfigCommands('IBBC12-2000', saved);
  assert.deepEqual(commands.map(({ command }) => command), ['AT+MQAUTH1=IBBC12-2000/up,mqtt,NewPass99', 'AT+HJREG=SAVE']);
  assert.equal(commands[0].display, 'AT+MQAUTH1=IBBC12-2000/up,mqtt,********');
});

const DEFAULT_TECHNICIAN_PASSWORD = 'Admin@123';

test('fresh install has the built-in technician "user", who signs in without admin rights', async () => {
  const { service } = await signedInAdmin();
  const tech = await service.login('user', DEFAULT_TECHNICIAN_PASSWORD);

  assert.equal(tech.role, ROLES.TECHNICIAN);
  assert.equal(tech.mustChangePassword, false);
  await assert.rejects(service.listUsers(tech), /Only an administrator/);
});

test('existing devices get the "user" technician once; an existing "user" account is left alone', async () => {
  const store = await deviceFromBeforeTheUpdate();
  const service = createAuthService(store);
  await service.initialize();
  assert.equal((await service.login('user', DEFAULT_TECHNICIAN_PASSWORD)).role, ROLES.TECHNICIAN);

  // Deleted afterwards: not re-created on the next start.
  const admin = await service.login('admin', DEFAULT_ADMIN_PASSWORD);
  await service.deleteUser(admin, (await store.findUserByUsername('user')).id);
  await service.initialize();
  assert.equal(await store.findUserByUsername('user'), null);

  // A device that already had its own "user" account keeps it unchanged.
  const other = await deviceFromBeforeTheUpdate();
  const own = await hashPassword('OwnUser2026');
  const timestamp = new Date().toISOString();
  await other.insertUser({
    username: 'user', role: ROLES.ADMIN, passwordHash: own.hash, passwordSalt: own.salt,
    passwordIterations: own.iterations, mustChangePassword: false, active: true, createdAt: timestamp, updatedAt: timestamp
  });
  const otherService = createAuthService(other);
  await otherService.initialize();
  assert.equal((await otherService.login('user', 'OwnUser2026')).role, ROLES.ADMIN);
  await assert.rejects(otherService.login('user', DEFAULT_TECHNICIAN_PASSWORD), /Invalid username or password/);
});