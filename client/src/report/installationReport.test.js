import test from 'node:test';
import assert from 'node:assert/strict';

import { SIM_FIELDS, SITE_FIELDS, emptySiteDetails, reportFileName, reportProblems } from './installationReport.js';
import { buildReportPdf } from './reportPdf.js';

const site = {
  farmName: 'Green Farm',
  zone: 'North',
  region: 'Raipur',
  branchName: 'Raipur-1',
  lineType: 'Layer',
  controllerModel: 'X16',
  contactName: 'R. Sharma',
  contactNumber: '98765 43210',
  technicianName: 'Harish',
  technicianNumber: '+917987007015',
  simIsp: 'Airtel',
  simType: 'IOT',
  simSerial: '8991932310097419400F',
  deviceSerial: 'D541N2411000123'
};

test('the PDF is named after the device IMEI', () => {
  assert.equal(reportFileName('864618074138482'), '864618074138482.pdf');
  assert.equal(reportFileName(''), 'report.pdf');
});

test('every typed-in field and the IMEI are required; phone numbers and coordinates are checked', () => {
  const missing = reportProblems({ site: emptySiteDetails(), imei: '', latitude: '', longitude: '' });
  assert.equal(missing.length, SITE_FIELDS.length + SIM_FIELDS.length + 2); // + Device SN + IMEI

  assert.deepEqual(reportProblems({ site, imei: '864618074138482', latitude: '21.25', longitude: '81.63' }), []);
  assert.deepEqual(reportProblems({ site, imei: '864618074138482', latitude: '', longitude: '' }), [], 'location may be left empty');

  const bad = reportProblems({ site: { ...site, contactNumber: '12345' }, imei: '864618074138482', latitude: '95', longitude: 'abc' });
  assert.deepEqual(bad.map((problem) => problem.key), ['contactNumber', 'latitude', 'longitude']);
});

test('builds a PDF containing the site, device, location and CSR details', () => {
  const doc = buildReportPdf({
    site,
    device: {
      deviceId: 'IBBC12-2000',
      imei: '864618074138482',
      server: 'MQTT · ibcontroller.abispro.com:8884',
      serverStatus: 'Connected',
      firmwareBefore: 'MWG_V3.1.2.01',
      firmwareAfter: 'MWG_V3.1.4.02',
      csr: '-----BEGIN CERTIFICATE REQUEST-----\nMIICgTCCAWkCAQAwPDEc\n-----END CERTIFICATE REQUEST-----'
    },
    location: { latitude: '21.2514', longitude: '81.6296' },
    generatedAt: new Date('2026-10-26T10:00:00Z')
  });

  const pdf = doc.output();
  assert.match(pdf, /^%PDF-/);
  for (const text of ['Green Farm', 'Controller Model', 'X16', 'SIM details', 'Airtel', 'IOT', '8991932310097419400F', 'IBBC12-2000', '864618074138482', 'Device SN', 'D541N2411000123', 'Server connection', 'ibcontroller.abispro.com:8884', 'Connected', 'MWG_V3.1.2.01', 'MWG_V3.1.4.02', '21.2514', 'BEGIN CERTIFICATE REQUEST', 'maps.google.com']) {
    assert.ok(pdf.includes(text), `PDF contains ${text}`);
  }
});

test('missing device values print as "Not available" instead of blocking the report', () => {
  const pdf = buildReportPdf({ site, device: { imei: '864618074138482' }, location: {} }).output();
  assert.ok(pdf.includes('Not available'));
});

test('SIM ISP and SIM Type only accept the listed values; SIM S.No is read from the DTU', () => {
  assert.deepEqual(SIM_FIELDS.find((field) => field.key === 'simIsp').options, ['Airtel', 'JIO', 'VI']);
  assert.deepEqual(SIM_FIELDS.find((field) => field.key === 'simType').options, ['GSM', 'IOT']);
  assert.equal(SIM_FIELDS.find((field) => field.key === 'simSerial').fromDtu, true);

  const base = { imei: '864618074138482', latitude: '', longitude: '' };
  assert.deepEqual(reportProblems({ ...base, site: { ...site, simIsp: 'BSNL' } }).map((p) => p.key), ['simIsp']);
  assert.deepEqual(reportProblems({ ...base, site: { ...site, simType: '' } }).map((p) => p.key), ['simType']);
  assert.deepEqual(reportProblems({ ...base, site: { ...site, simSerial: '8991000923968106299F' } }), []);
  // Not read yet: the operator is told to run the network check, not to type it.
  assert.match(reportProblems({ ...base, site: { ...site, simSerial: '' } })[0].message, /AT\+ICCID/);
});
test('Controller Model is a required dropdown with X16 and X12', () => {
  assert.deepEqual(SITE_FIELDS.find((field) => field.key === 'controllerModel').options, ['X16', 'X12']);
  const base = { imei: '864618074138482', latitude: '', longitude: '' };
  assert.deepEqual(reportProblems({ ...base, site: { ...site, controllerModel: 'X12' } }), []);
  assert.deepEqual(reportProblems({ ...base, site: { ...site, controllerModel: '' } }).map((p) => p.key), ['controllerModel']);
  assert.deepEqual(reportProblems({ ...base, site: { ...site, controllerModel: 'X20' } }).map((p) => p.key), ['controllerModel']);
});
test('Device SN is a required typed-in field shown with the device details', () => {
  const base = { imei: '864618074138482', latitude: '', longitude: '' };
  assert.deepEqual(reportProblems({ ...base, site: { ...site, deviceSerial: '  ' } }).map((p) => p.key), ['deviceSerial']);
  assert.equal(emptySiteDetails().deviceSerial, '');
});
