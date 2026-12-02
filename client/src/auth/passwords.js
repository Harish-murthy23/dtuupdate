// Password hashing for locally stored accounts: PBKDF2-SHA256 with a random 16-byte salt.
// Only the hash, salt and iteration count are stored; plain passwords never are.

const ITERATIONS = 120000;
const encoder = new TextEncoder();

const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (value) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

async function derive(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derive(password, salt, ITERATIONS);
  return { hash: toBase64(hash), salt: toBase64(salt), iterations: ITERATIONS };
}

export async function verifyPassword(password, record) {
  if (!record?.hash || !record?.salt) {
    return false;
  }

  const expected = fromBase64(record.hash);
  const actual = await derive(password, fromBase64(record.salt), record.iterations || ITERATIONS);
  if (actual.length !== expected.length) {
    return false;
  }

  // Compare every byte so the time taken does not reveal where a mismatch is.
  let difference = 0;
  for (let index = 0; index < actual.length; index += 1) {
    difference |= actual[index] ^ expected[index];
  }
  return difference === 0;
}

// Returns a message describing what is wrong with a new password, or null if it is acceptable.
export function passwordProblem(password, { username = '' } = {}) {
  const value = String(password || '');
  if (value.length < 8) {
    return 'Password must be at least 8 characters.';
  }
  if (!/[A-Za-z]/.test(value) || !/\d/.test(value)) {
    return 'Password must contain both letters and numbers.';
  }
  if (username && value.toLowerCase().includes(username.toLowerCase())) {
    return 'Password must not contain the username.';
  }
  return null;
}
