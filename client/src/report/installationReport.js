// Installation report: site details typed in by the operator, device details read from the DTU,
// and the phone's GPS position. Exported as "<IMEI>.pdf".

export const SITE_FIELDS = [
  { key: 'farmName', label: 'Farm Name' },
  { key: 'zone', label: 'Zone' },
  { key: 'region', label: 'Region' },
  { key: 'branchName', label: 'Branch Name' },
  { key: 'lineType', label: 'Line Type' },
  { key: 'controllerModel', label: 'Controller Model', options: ['X16', 'X12'] },
  { key: 'contactName', label: 'Contact Person Name' },
  { key: 'contactNumber', label: 'Contact Number', phone: true },
  { key: 'technicianName', label: 'Technician Name' },
  { key: 'technicianNumber', label: 'Technician Number', phone: true }
];

// SIM card in the DTU. Fields with `options` are dropdowns; `fromDtu` fields are read from the DTU
// (SIM S.No is the ICCID from AT+ICCID in the network check), not typed in.
export const SIM_FIELDS = [
  { key: 'simIsp', label: 'SIM ISP', options: ['Airtel', 'JIO', 'VI'] },
  { key: 'simType', label: 'SIM Type', options: ['GSM', 'IOT'] },
  { key: 'simSerial', label: 'SIM S.No', fromDtu: true }
];

// Device SN: read from the SN line of AT+DEVINFO when the DTU prints one, otherwise typed in
// from the DTU's label.
export const DEVICE_FIELDS = [
  { key: 'deviceSerial', label: 'Device SN' }
];

// Everything the operator fills in (site + SIM + device SN); all are required for the export.
const INPUT_FIELDS = [...SITE_FIELDS, ...SIM_FIELDS, ...DEVICE_FIELDS];

export const emptySiteDetails = () => Object.fromEntries(INPUT_FIELDS.map(({ key }) => [key, '']));

const isPhoneNumber = (value) => /^\+?\d{10,13}$/.test(String(value || '').replace(/[\s-]/g, ''));

export function isValidLatitude(value) {
  const number = Number(value);
  return String(value).trim() !== '' && Number.isFinite(number) && number >= -90 && number <= 90;
}

export function isValidLongitude(value) {
  const number = Number(value);
  return String(value).trim() !== '' && Number.isFinite(number) && number >= -180 && number <= 180;
}

// Problems that block the export, as { key, message }. Device values that are not available yet
// (e.g. the CSR before step 8) do not block it; they print as "Not available".
export function reportProblems({ site, imei, latitude, longitude }) {
  const problems = [];
  for (const field of INPUT_FIELDS) {
    const value = String(site[field.key] || '').trim();
    if (!value && field.fromDtu) {
      problems.push({ key: field.key, message: `${field.label} is read from the DTU (AT+ICCID). Connect the DTU and run Check Network.` });
    } else if (!value) {
      problems.push({ key: field.key, message: `${field.label} is required.` });
    } else if (field.options && !field.options.includes(value)) {
      problems.push({ key: field.key, message: `Choose a ${field.label} from the list.` });
    } else if (field.phone && !isPhoneNumber(value)) {
      problems.push({ key: field.key, message: `${field.label} must be a 10–13 digit phone number.` });
    }
  }
  if (!imei) {
    problems.push({ key: 'imei', message: 'Connect the DTU so its IMEI can be read.' });
  }
  if (String(latitude).trim() && !isValidLatitude(latitude)) {
    problems.push({ key: 'latitude', message: 'Latitude must be a number between -90 and 90.' });
  }
  if (String(longitude).trim() && !isValidLongitude(longitude)) {
    problems.push({ key: 'longitude', message: 'Longitude must be a number between -180 and 180.' });
  }
  return problems;
}

export const reportFileName = (imei) => `${String(imei || 'report').replace(/[^0-9A-Za-z_-]/g, '')}.pdf`;
