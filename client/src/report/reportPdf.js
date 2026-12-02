import { jsPDF } from 'jspdf';
import { SIM_FIELDS, SITE_FIELDS, isValidLatitude, isValidLongitude } from './installationReport.js';

// PDF layout of the installation report. Kept separate so the PDF library only loads on export.
const NOT_AVAILABLE = 'Not available';
const show = (value) => (String(value ?? '').trim() ? String(value).trim() : NOT_AVAILABLE);

const PAGE = { width: 210, height: 297, margin: 15 };
const LABEL_WIDTH = 62;

// Builds the PDF document. `logo` is an optional { dataUrl, width, height } image for the header.
export function buildReportPdf({ site, device, location, generatedAt = new Date(), appName = 'IB Controller', logo = null }) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const contentWidth = PAGE.width - PAGE.margin * 2;
  let y = PAGE.margin;

  const ensureSpace = (height) => {
    if (y + height > PAGE.height - PAGE.margin) {
      doc.addPage();
      y = PAGE.margin;
    }
  };

  // Header: logo, title, generation time.
  if (logo?.dataUrl) {
    const logoWidth = 48;
    const logoHeight = logoWidth * (logo.height / logo.width);
    doc.addImage(logo.dataUrl, 'PNG', PAGE.margin, y, logoWidth, logoHeight);
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(15, 23, 42);
  doc.text('DTU Installation Report', PAGE.width - PAGE.margin, y + 6, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text(appName, PAGE.width - PAGE.margin, y + 11, { align: 'right' });
  doc.text(`Generated ${generatedAt.toLocaleString()}`, PAGE.width - PAGE.margin, y + 15.5, { align: 'right' });
  y += 22;
  doc.setDrawColor(203, 213, 225);
  doc.line(PAGE.margin, y, PAGE.width - PAGE.margin, y);
  y += 6;

  const section = (title) => {
    ensureSpace(14);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(29, 78, 216);
    doc.text(title, PAGE.margin, y);
    y += 3;
  };

  // Two-column table; long values wrap and the row grows.
  const table = (rows) => {
    doc.setFontSize(9.5);
    for (const [label, value] of rows) {
      doc.setFont('helvetica', 'normal');
      const lines = doc.splitTextToSize(value, contentWidth - LABEL_WIDTH - 4);
      const height = Math.max(7.5, lines.length * 4.6 + 3);
      ensureSpace(height);

      doc.setFillColor(241, 245, 249);
      doc.rect(PAGE.margin, y, LABEL_WIDTH, height, 'F');
      doc.setDrawColor(226, 232, 240);
      doc.rect(PAGE.margin, y, contentWidth, height);
      doc.line(PAGE.margin + LABEL_WIDTH, y, PAGE.margin + LABEL_WIDTH, y + height);

      doc.setFont('helvetica', 'bold');
      doc.setTextColor(71, 85, 105);
      doc.text(label, PAGE.margin + 2.5, y + 5);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(value === NOT_AVAILABLE ? 148 : 15, value === NOT_AVAILABLE ? 163 : 23, value === NOT_AVAILABLE ? 184 : 42);
      doc.text(lines, PAGE.margin + LABEL_WIDTH + 2.5, y + 5);
      y += height;
    }
    y += 7;
  };

  section('Site details');
  table(SITE_FIELDS.map(({ key, label }) => [label, show(site[key])]));

  section('SIM details');
  table(SIM_FIELDS.map(({ key, label }) => [label, show(site[key])]));

  section('Device details');
  table([
    ['Device ID', show(device.deviceId)],
    ['Device IMEI', show(device.imei)],
    ['Device SN', show(site.deviceSerial)],
    ['Server', show(device.server)],
    ['Server connection', show(device.serverStatus)],
    ['Firmware before update', show(device.firmwareBefore)],
    ['Firmware after update', show(device.firmwareAfter)]
  ]);

  section('Location');
  const hasLocation = isValidLatitude(location.latitude) && isValidLongitude(location.longitude);
  table([
    ['Latitude', show(location.latitude)],
    ['Longitude', show(location.longitude)],
    ['Map', hasLocation ? `https://maps.google.com/?q=${Number(location.latitude)},${Number(location.longitude)}` : NOT_AVAILABLE]
  ]);

  section('Generated CSR');
  if (String(device.csr || '').trim()) {
    doc.setFont('courier', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(15, 23, 42);
    for (const line of doc.splitTextToSize(device.csr.trim(), contentWidth)) {
      ensureSpace(4);
      y += 3.4;
      doc.text(line, PAGE.margin, y);
    }
  } else {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(148, 163, 184);
    y += 4;
    doc.text(NOT_AVAILABLE, PAGE.margin, y);
  }

  // Footer with page numbers on every page.
  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page += 1) {
    doc.setPage(page);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(148, 163, 184);
    doc.text(`IMEI ${show(device.imei)} · Page ${page} of ${pages}`, PAGE.width / 2, PAGE.height - 8, { align: 'center' });
  }

  return doc;
}
