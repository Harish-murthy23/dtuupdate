import test from 'node:test';
import assert from 'node:assert/strict';

import { buildSheetRow, isSheetUrl, queueRow, readQueue, sendQueue } from './googleSheet.js';

const memoryStorage = () => {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key)
  };
};

const row = (imei, farm = 'Green Farm') => buildSheetRow({
  site: { farmName: farm, simSerial: '8991000000000000001', deviceSerial: 'SN1', contactNumber: '+919876543210' },
  device: { imei, deviceId: 'D1', csr: '-----BEGIN', firmwareBefore: '1.0', firmwareAfter: '1.1' },
  location: { latitude: '21.1', longitude: '81.6' },
  sentAt: new Date(2026, 0, 1)
});

test('builds a row with readable column names and keeps numbers as text', () => {
  const sheetRow = row('861234567890123');
  assert.equal(sheetRow['Farm Name'], 'Green Farm');
  assert.equal(sheetRow['Device IMEI'], '861234567890123');
  assert.equal(sheetRow['SIM S.No'], '8991000000000000001');
  assert.equal(sheetRow['Contact Number'], '+919876543210');
  assert.equal(sheetRow['Generated CSR'], '-----BEGIN');
  assert.equal(sheetRow.Zone, '');
  assert.equal(Object.keys(sheetRow)[0], 'Sent At');
});

test('recognises Apps Script web app links only', () => {
  assert.ok(isSheetUrl('https://script.google.com/macros/s/AKfycb_x-1/exec'));
  assert.ok(!isSheetUrl('https://docs.google.com/spreadsheets/d/abc/edit'));
  assert.ok(!isSheetUrl('https://script.google.com/macros/s/AKfycb/dev'));
});

test('a newer report for the same IMEI replaces the queued one', () => {
  const storage = memoryStorage();
  queueRow(row('1', 'Old'), storage);
  queueRow(row('2'), storage);
  assert.equal(queueRow(row('1', 'New'), storage), 2);
  assert.deepEqual(readQueue(storage).map((r) => r['Farm Name']), ['Green Farm', 'New']);
});

test('sends the queue and clears it on success', async () => {
  const storage = memoryStorage();
  queueRow(row('1'), storage);
  let body;
  const fetchImpl = async (url, options) => {
    body = JSON.parse(options.body);
    assert.equal(options.headers['Content-Type'], 'text/plain;charset=utf-8');
    return { ok: true, json: async () => ({ ok: true, added: 1, updated: 0 }) };
  };
  const result = await sendQueue('https://script.google.com/macros/s/x/exec', { storage, fetchImpl });
  assert.deepEqual(result, { sent: 1, added: 1, updated: 0 });
  assert.equal(body.rows.length, 1);
  assert.equal(readQueue(storage).length, 0);
});

test('keeps the queue when sending fails', async () => {
  const storage = memoryStorage();
  queueRow(row('1'), storage);
  const offline = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(sendQueue('u', { storage, fetchImpl: offline }), TypeError);
  const scriptError = async () => ({ ok: true, json: async () => ({ ok: false, error: 'boom' }) });
  await assert.rejects(sendQueue('u', { storage, fetchImpl: scriptError }), /boom/);
  const notJson = async () => ({ ok: true, json: async () => { throw new SyntaxError('html'); } });
  await assert.rejects(sendQueue('u', { storage, fetchImpl: notJson }), /Anyone/);
  assert.equal(readQueue(storage).length, 1);
});
