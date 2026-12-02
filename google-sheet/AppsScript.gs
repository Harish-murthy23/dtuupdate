/**
 * IB Controller -> Google Sheet
 *
 * Receives installation reports from the IB Controller app and writes them to this spreadsheet,
 * one row per DTU (matched by "Device IMEI"). Sending the same DTU again updates its row.
 *
 * Setup (once):
 *   1. Open the Google Sheet > Extensions > Apps Script. Paste this whole file, Save.
 *   2. Deploy > New deployment > type "Web app".
 *        Execute as: Me
 *        Who has access: Anyone
 *      Deploy, allow the permissions, and copy the Web app URL (ends in /exec).
 *   3. Paste the URL into GOOGLE_SHEET_URL in client/src/config/googleSheet.config.js and rebuild the APK.
 *
 * After editing this script, use Deploy > Manage deployments > Edit > Version: New version,
 * so the same URL keeps working.
 */

// Change this whenever the script changes; opening the /exec link shows it, so you can check
// which version is live.
const SCRIPT_VERSION = '3';
const SHEET_NAME = 'Installations';
const KEY_COLUMN = 'Device IMEI';

// Filled in by hand in the sheet (Yes = green, No = red). The app never sends it, so re-sending a
// DTU keeps what was chosen. New rows start as "No".
const CERT_COLUMN = 'Certificate Generated';
const CERT_AFTER = 'Generated CSR';
const CERT_OPTIONS = ['Yes', 'No'];

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const body = JSON.parse(e.postData.contents);
    const rows = Array.isArray(body.rows) ? body.rows : [];
    const sheet = getSheet_();
    let added = 0;
    let updated = 0;

    rows.forEach(function (row) {
      const headers = ensureCertificateColumn_(sheet, ensureHeaders_(sheet, Object.keys(row)));
      const keyIndex = headers.indexOf(KEY_COLUMN);
      const existing = findRow_(sheet, keyIndex + 1, row[KEY_COLUMN]);
      const target = existing || lastFilledRow_(sheet, headers.length) + 1;
      const range = sheet.getRange(target, 1, 1, headers.length);
      // Columns the app does not send (e.g. ones added by hand) keep what is already there.
      const current = existing
        ? range.getValues()[0]
        : headers.map(function (header) { return header === CERT_COLUMN ? 'No' : ''; });
      const values = headers.map(function (header, i) {
        return row[header] === undefined ? current[i] : String(row[header]);
      });
      // Plain text, so IMEI / ICCID / phone numbers keep every digit and leading "+" or "0".
      range.setNumberFormat('@');
      range.setValues([values]);
      if (!existing) {
        sheet.getRange(target, headers.indexOf(CERT_COLUMN) + 1).setDataValidation(certValidation_());
      }
      if (existing) { updated++; } else { added++; }
    });

    return json_({ ok: true, added: added, updated: updated });
  } catch (error) {
    return json_({ ok: false, error: String(error && error.message || error) });
  } finally {
    lock.releaseLock();
  }
}

// Opening the URL in a browser shows that the script is deployed.
function doGet() {
  return json_({ ok: true, version: SCRIPT_VERSION, message: 'IB Controller sheet link is working.' });
}

// Run this once from the Apps Script editor (select setupSheet > Run) to add the
// Certificate Generated column now, without waiting for the next report from the app.
function setupSheet() {
  const sheet = getSheet_();
  const lastColumn = sheet.getLastColumn();
  const headers = lastColumn ? sheet.getRange(1, 1, 1, lastColumn).getValues()[0].map(String) : [];
  ensureCertificateColumn_(sheet, headers);
}

// Adds the Certificate Generated column right after Generated CSR (or at the end if that column is
// missing), with a Yes/No dropdown and green/red colours. Returns the updated header row.
function ensureCertificateColumn_(sheet, headers) {
  if (headers.indexOf(CERT_COLUMN) !== -1) { return headers; }
  const after = headers.indexOf(CERT_AFTER);
  let column;
  if (after === -1) {
    column = headers.length + 1;
  } else {
    column = after + 2;
    sheet.insertColumnAfter(after + 1);
  }
  sheet.getRange(1, column).setValue(CERT_COLUMN).setFontWeight('bold');

  const rowCount = Math.max(sheet.getMaxRows() - 1, 1);
  const cells = sheet.getRange(2, column, rowCount, 1);
  cells.clearDataValidations().clearFormat();
  cells.setDataValidation(certValidation_());
  // Existing reports start as "No" so every row shows a colour.
  const filled = lastFilledRow_(sheet, headers.length + 1);
  if (filled >= 2) {
    const values = sheet.getRange(2, column, filled - 1, 1).getValues().map(function (r) {
      return [String(r[0]).trim() ? r[0] : 'No'];
    });
    sheet.getRange(2, column, filled - 1, 1).setValues(values);
  }

  const letter = sheet.getRange(1, column).getA1Notation().replace(/\d+/g, '');
  const whole = sheet.getRange(letter + '2:' + letter);
  const rules = sheet.getConditionalFormatRules();
  rules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenTextEqualTo('Yes').setBackground('#b7e1cd').setFontColor('#0b5d1e').setRanges([whole]).build());
  rules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenTextEqualTo('No').setBackground('#f4c7c3').setFontColor('#a50e0e').setRanges([whole]).build());
  sheet.setConditionalFormatRules(rules);

  const updated = headers.slice();
  updated.splice(column - 1, 0, CERT_COLUMN);
  return updated;
}

function certValidation_() {
  return SpreadsheetApp.newDataValidation().requireValueInList(CERT_OPTIONS, true).setAllowInvalid(false).build();
}

function getSheet_() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  return book.getSheetByName(SHEET_NAME) || book.insertSheet(SHEET_NAME);
}

// Header row in row 1. New columns sent by the app are added at the end; existing columns
// (and any you rearrange by hand) keep their place.
function ensureHeaders_(sheet, keys) {
  const lastColumn = sheet.getLastColumn();
  const headers = lastColumn ? sheet.getRange(1, 1, 1, lastColumn).getValues()[0].map(String) : [];
  const missing = keys.filter(function (key) { return headers.indexOf(key) === -1; });
  if (missing.length) {
    sheet.getRange(1, headers.length + 1, 1, missing.length).setValues([missing]).setFontWeight('bold');
    sheet.setFrozenRows(1);
    return headers.concat(missing);
  }
  return headers;
}

// Last row with real text in the report columns. Cells holding only spaces, or left behind after
// clearing data with the Delete key, don't count, so new rows follow straight on from the data.
function lastFilledRow_(sheet, columns) {
  const last = sheet.getLastRow();
  if (last < 2) { return 1; }
  const values = sheet.getRange(2, 1, last - 1, columns).getValues();
  for (let i = values.length - 1; i >= 0; i--) {
    if (values[i].some(function (value) { return String(value).trim() !== ''; })) { return i + 2; }
  }
  return 1;
}

function findRow_(sheet, column, key) {
  if (!key || sheet.getLastRow() < 2) { return null; }
  const values = sheet.getRange(2, column, sheet.getLastRow() - 1, 1).getValues();
  for (let i = 0; i < values.length; i++) {
    if (String(values[i][0]) === String(key)) { return i + 2; }
  }
  return null;
}

function json_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}
