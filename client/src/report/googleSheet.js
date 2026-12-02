import { GOOGLE_SHEET_URL } from '../config/googleSheet.config.js';
import { SIM_FIELDS, SITE_FIELDS } from './installationReport.js';

// Sends the installation report as one row to a Google Sheet, through a Google Apps Script web
// app attached to that sheet (see google-sheet/AppsScript.gs). The script keeps one row per IMEI,
// so sending the same DTU again updates its row instead of adding a duplicate.
//
// Rows that cannot be sent (no internet at the farm) wait in a queue on this device and go out
// with the next send.

const QUEUE_KEY = 'dtu.googleSheetQueue';

// Column order in the sheet. Change it here to match your Excel layout.
export function buildSheetRow({ site, device, location, sentAt = new Date() }) {
  const text = (value) => String(value ?? '').trim();
  return {
    'Sent At': sentAt.toLocaleString(),
    ...Object.fromEntries(SITE_FIELDS.map(({ key, label }) => [label, text(site[key])])),
    ...Object.fromEntries(SIM_FIELDS.map(({ key, label }) => [label, text(site[key])])),
    'Device SN': text(site.deviceSerial),
    'Device ID': text(device.deviceId),
    'Device IMEI': text(device.imei),
    Server: text(device.server),
    'Server Connection': text(device.serverStatus),
    'Firmware Before Update': text(device.firmwareBefore),
    'Firmware After Update': text(device.firmwareAfter),
    'Generated CSR': text(device.csr),
    Latitude: text(location.latitude),
    Longitude: text(location.longitude)
  };
}

// The link is set in src/config/googleSheet.config.js, not on the phone.
export const sheetUrl = () => GOOGLE_SHEET_URL.trim();

export const isSheetUrl = (url) => /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(String(url).trim());

export function readQueue(storage = globalThis.localStorage) {
  try {
    const queue = JSON.parse(storage.getItem(QUEUE_KEY));
    return Array.isArray(queue) ? queue : [];
  } catch (error) {
    return [];
  }
}

function writeQueue(queue, storage) {
  try {
    if (queue.length) {
      storage.setItem(QUEUE_KEY, JSON.stringify(queue));
    } else {
      storage.removeItem(QUEUE_KEY);
    }
  } catch (error) {
    // Losing the queue only means re-sending by hand.
  }
}

// Adds a row to the queue; a newer row for the same IMEI replaces the older one.
export function queueRow(row, storage = globalThis.localStorage) {
  const queue = readQueue(storage).filter((queued) => queued['Device IMEI'] !== row['Device IMEI']);
  writeQueue([...queue, row], storage);
  return queue.length + 1;
}

// One POST to the Apps Script. text/plain keeps it a "simple" request (no CORS preflight, which
// Apps Script does not answer).
async function postRows(url, rows, fetchImpl) {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ rows }),
    redirect: 'follow'
  });
  if (!response.ok) {
    throw new Error(`Google answered HTTP ${response.status}.`);
  }
  let result;
  try {
    result = await response.json();
  } catch (error) {
    throw new Error('Google did not answer as expected. Check the web app link and that access is set to "Anyone".');
  }
  if (!result?.ok) {
    throw new Error(result?.error || 'The Google Sheet script reported an error.');
  }
  return result;
}

// Sends every queued row. Returns { sent, added, updated }; on failure the rows stay queued and
// the error is thrown.
export async function sendQueue(url, { storage = globalThis.localStorage, fetchImpl = globalThis.fetch } = {}) {
  const rows = readQueue(storage);
  if (!rows.length) {
    return { sent: 0, added: 0, updated: 0 };
  }
  const result = await postRows(url, rows, fetchImpl);
  // Keep anything queued while the request was in flight.
  const sent = new Set(rows.map((row) => JSON.stringify(row)));
  writeQueue(readQueue(storage).filter((row) => !sent.has(JSON.stringify(row))), storage);
  return { sent: rows.length, added: result.added || 0, updated: result.updated || 0 };
}
