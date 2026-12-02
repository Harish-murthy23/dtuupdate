import { useEffect, useRef, useState } from 'react';
import { APP_NAME } from '../appInfo.js';
import logoUrl from '../assets/abis-ib-logo.png';
import { appFetch, saveBase64File } from '../platform.js';
import { buildSheetRow, isSheetUrl, queueRow, readQueue, sendQueue, sheetUrl } from './googleSheet.js';
import { DEVICE_FIELDS, SIM_FIELDS, SITE_FIELDS, emptySiteDetails, reportFileName, reportProblems } from './installationReport.js';

// The technician's own details are remembered on this device; farm details start empty per DTU.
const TECHNICIAN_KEY = 'dtu.reportTechnician';

const readTechnician = () => {
  try {
    return JSON.parse(localStorage.getItem(TECHNICIAN_KEY)) || {};
  } catch (error) {
    return {};
  }
};

const rememberTechnician = (site) => {
  try {
    localStorage.setItem(TECHNICIAN_KEY, JSON.stringify({ technicianName: site.technicianName, technicianNumber: site.technicianNumber }));
  } catch (error) {
    // Remembering is a convenience only.
  }
};

const freshSite = () => ({ ...emptySiteDetails(), ...readTechnician() });

// Current GPS position. The Android app's WebView asks for location permission itself
// (Capacitor handles the prompt); browsers ask on HTTPS pages.
const getPosition = () => new Promise((resolve, reject) => {
  if (!navigator.geolocation) {
    reject(new Error('Location is not available on this device.'));
    return;
  }
  navigator.geolocation.getCurrentPosition(resolve, (error) => {
    reject(new Error(error.code === error.PERMISSION_DENIED
      ? 'Location permission was denied. Allow it in the phone or browser settings.'
      : 'The position could not be read (no GPS fix).'));
  }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
});

// Loads the bundled logo as a data URL plus its size, for the PDF header.
async function loadLogo() {
  const blob = await (await fetch(logoUrl)).blob();
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
  const { width, height } = await new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = reject;
    image.src = dataUrl;
  });
  return { dataUrl, width, height };
}

function ReportPanel({ imei, deviceId, csr, iccid, deviceSerial = '', server = '', serverStatus = '', firmwareBefore, firmwareAfter, onLog }) {
  const [site, setSite] = useState(freshSite);
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const [location, setLocation] = useState({ status: 'idle', message: '' });
  const [showProblems, setShowProblems] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState('');
  const [sending, setSending] = useState(false);
  const [sheetMessage, setSheetMessage] = useState({ status: '', text: '' });
  const [queued, setQueued] = useState(() => readQueue().length);
  const lastImeiRef = useRef('');

  // A different DTU means a different farm: clear the farm details, keep the technician's.
  useEffect(() => {
    if (imei && lastImeiRef.current && lastImeiRef.current !== imei) {
      setSite(freshSite());
      setShowProblems(false);
      setNotice('');
    }
    if (imei) {
      lastImeiRef.current = imei;
    }
  }, [imei]);

  const locate = async () => {
    setLocation({ status: 'locating', message: 'Getting the current position…' });
    try {
      const position = await getPosition();
      const { latitude: lat, longitude: lng, accuracy } = position.coords;
      setLatitude(lat.toFixed(6));
      setLongitude(lng.toFixed(6));
      setLocation({ status: 'done', message: `Position from GPS, accurate to about ${Math.round(accuracy)} m. You can edit it.` });
    } catch (error) {
      setLocation({
        status: 'error',
        message: `${error?.message || 'The position could not be read.'} Type the latitude and longitude instead.`
      });
    }
  };

  // Fill the location automatically when the form first appears.
  useEffect(() => {
    if (!latitude && !longitude) {
      locate();
    }
  }, []);

  const updateSite = (key, value) => {
    setSite((current) => ({ ...current, [key]: value }));
    setNotice('');
  };

  // Typed-in details plus the ones read from the DTU.
  // Device SN comes from the SN line of AT+DEVINFO; typed in only if this firmware doesn't print one.
  const reportSite = { ...site, simSerial: iccid || '', deviceSerial: deviceSerial || site.deviceSerial };
  const problems = reportProblems({ site: reportSite, imei, latitude, longitude });
  const problemFor = (key) => (showProblems ? problems.find((problem) => problem.key === key)?.message : null);
  const pending = [
    !deviceId && 'Device ID',
    !firmwareBefore && 'Firmware',
    !csr && 'Generated CSR'
  ].filter(Boolean);

  const exportPdf = async () => {
    setShowProblems(true);
    if (problems.length) {
      setNotice('');
      return;
    }

    setExporting(true);
    try {
      let logo = null;
      try {
        logo = await loadLogo();
      } catch (error) {
        // The report is still useful without the logo.
      }
      // The PDF library is loaded only when a report is exported.
      const { buildReportPdf } = await import('./reportPdf.js');
      const doc = buildReportPdf({
        site: reportSite,
        device: { deviceId, imei, server, serverStatus, firmwareBefore, firmwareAfter, csr },
        location: { latitude, longitude },
        appName: APP_NAME,
        logo
      });
      const fileName = reportFileName(imei);
      await saveBase64File(fileName, doc.output('datauristring').split(',')[1], 'application/pdf');
      rememberTechnician(site);
      setNotice(`Report exported as ${fileName}.`);
      onLog(`Installation report exported as ${fileName}.`);
    } catch (error) {
      setNotice('');
      onLog(`The installation report could not be exported: ${error?.message || error}`);
    } finally {
      setExporting(false);
    }
  };

  const sendToSheet = async () => {
    setShowProblems(true);
    if (problems.length) {
      setSheetMessage({ status: '', text: '' });
      return;
    }
    const url = sheetUrl();
    if (!isSheetUrl(url)) {
      setSheetMessage({ status: 'failed', text: 'Google Sheet is not set up in this app version. Ask your admin to set the sheet link and update the app.' });
      onLog('Google Sheet send skipped: GOOGLE_SHEET_URL is not set in src/config/googleSheet.config.js.');
      return;
    }

    setQueued(queueRow(buildSheetRow({
      site: reportSite,
      device: { deviceId, imei, server, serverStatus, firmwareBefore, firmwareAfter, csr },
      location: { latitude, longitude }
    })));
    setSending(true);
    setSheetMessage({ status: '', text: 'Sending to Google Sheet…' });
    try {
      const { sent, added, updated } = await sendQueue(url, { fetchImpl: appFetch });
      const text = `Sent to Google Sheet: ${[added && `${added} new row${added > 1 ? 's' : ''}`, updated && `${updated} row${updated > 1 ? 's' : ''} updated`].filter(Boolean).join(', ') || `${sent} row(s)`}.`;
      rememberTechnician(site);
      setSheetMessage({ status: 'done', text });
      onLog(text);
    } catch (error) {
      const reason = error?.name === 'TypeError' ? 'No internet connection or the link could not be reached.' : (error?.message || String(error));
      setSheetMessage({ status: 'failed', text: `Not sent: ${reason} The report is saved on this phone and goes out with the next send.` });
      onLog(`Google Sheet send failed: ${reason}`);
    } finally {
      setQueued(readQueue().length);
      setSending(false);
    }
  };

  // One field: read-only when it comes from the DTU, a dropdown when it has fixed options,
  // otherwise a text box.
  const inputField = (field) => (field.fromDtu ? (
    <div key={field.key}>
      {readOnly(field.label, reportSite[field.key])}
      {problemFor(field.key) && <p className="field-hint bad">{problemFor(field.key)}</p>}
    </div>
  ) : (
    <div key={field.key} className="report-field">
      <label className="field-label" htmlFor={`report-${field.key}`}>{field.label}</label>
      {field.options ? (
        <select
          id={`report-${field.key}`}
          value={site[field.key]}
          onChange={(event) => updateSite(field.key, event.target.value)}
          aria-invalid={Boolean(problemFor(field.key))}
        >
          <option value="">Select…</option>
          {field.options.map((option) => <option key={option} value={option}>{option}</option>)}
        </select>
      ) : (
        <input
          id={`report-${field.key}`}
          type="text"
          inputMode={field.phone ? 'tel' : undefined}
          autoComplete={field.phone ? 'tel' : 'off'}
          value={site[field.key]}
          onChange={(event) => updateSite(field.key, event.target.value)}
          aria-invalid={Boolean(problemFor(field.key))}
        />
      )}
      {problemFor(field.key) && <p className="field-hint bad">{problemFor(field.key)}</p>}
    </div>
  ));

  const readOnly = (label, value) => (
    <div className="report-field">
      <span className="field-label">{label} <span className="source-tag">from DTU</span></span>
      <span className={`report-value${value ? '' : ' empty'}`}>{value || 'Not available yet'}</span>
    </div>
  );

  return (
    <section className="card report-card" aria-label="Installation report">
      <div className="card-head">
        <div>
          <h2>Installation report</h2>
          <span className="muted">Farm details, device details and location. Exported as {reportFileName(imei)}.</span>
        </div>
      </div>

      <fieldset className="settings-group">
        <legend>Site details</legend>
        <div className="report-grid">{SITE_FIELDS.map(inputField)}</div>
      </fieldset>

      <fieldset className="settings-group">
        <legend>SIM details</legend>
        <div className="report-grid">{SIM_FIELDS.map(inputField)}</div>
      </fieldset>

      <fieldset className="settings-group">
        <legend>Device details</legend>
        <div className="report-grid">
          {readOnly('Device ID', deviceId)}
          {readOnly('Device IMEI', imei)}
          {deviceSerial ? readOnly('Device SN', deviceSerial) : DEVICE_FIELDS.map(inputField)}
          {readOnly('Server', server)}
          {readOnly('Server connection', serverStatus)}
          {readOnly('Firmware before update', firmwareBefore)}
          {readOnly('Firmware after update', firmwareAfter)}
        </div>
        {problemFor('imei') && <p className="field-hint bad">{problemFor('imei')}</p>}
      </fieldset>

      <fieldset className="settings-group">
        <legend>Current location</legend>
        <div className="report-grid">
          <div className="report-field">
            <label className="field-label" htmlFor="report-latitude">Latitude <span className="source-tag">GPS · editable</span></label>
            <input
              id="report-latitude"
              type="text"
              inputMode="decimal"
              value={latitude}
              onChange={(event) => setLatitude(event.target.value)}
              aria-invalid={Boolean(problemFor('latitude'))}
            />
            {problemFor('latitude') && <p className="field-hint bad">{problemFor('latitude')}</p>}
          </div>
          <div className="report-field">
            <label className="field-label" htmlFor="report-longitude">Longitude <span className="source-tag">GPS · editable</span></label>
            <input
              id="report-longitude"
              type="text"
              inputMode="decimal"
              value={longitude}
              onChange={(event) => setLongitude(event.target.value)}
              aria-invalid={Boolean(problemFor('longitude'))}
            />
            {problemFor('longitude') && <p className="field-hint bad">{problemFor('longitude')}</p>}
          </div>
        </div>
        <div className="step-actions">
          <button type="button" className="secondary" onClick={locate} disabled={location.status === 'locating'}>
            {location.status === 'locating' ? 'Locating…' : 'Refresh location'}
          </button>
        </div>
        {location.message && (
          <p className={location.status === 'error' ? 'field-hint bad' : 'field-hint'}>{location.message}</p>
        )}
      </fieldset>

      <fieldset className="settings-group">
        <legend>Generated CSR <span className="source-tag">from DTU</span></legend>
        {csr
          ? <textarea className="csr-box" readOnly rows={6} value={csr} aria-label="Generated CSR" />
          : <p className="field-hint">Not available yet. It appears here after step 8 (Generate CSR).</p>}
      </fieldset>

      {pending.length > 0 && (
        <p className="step-note">Not available yet: {pending.join(', ')}. You can still export; these print as "Not available".</p>
      )}
      {showProblems && problems.length > 0 && (
        <p className="step-message failed" role="alert">Complete the highlighted fields before exporting.</p>
      )}
      {notice && <p className="step-message done" role="status">{notice}</p>}
      {sheetMessage.text && (
        <p className={`step-message ${sheetMessage.status}`} role="status">{sheetMessage.text}</p>
      )}
      {queued > 0 && !sending && (
        <p className="step-note">{queued} report{queued > 1 ? 's are' : ' is'} waiting to be sent to Google Sheet.</p>
      )}

      <div className="step-actions">
        <button type="button" onClick={exportPdf} disabled={exporting}>
          {exporting ? 'Exporting…' : 'Export PDF'}
        </button>
        <button type="button" className="secondary" onClick={sendToSheet} disabled={sending}>
          {sending ? 'Sending…' : 'Send to Google Sheet'}
        </button>
      </div>

    </section>
  );
}

export default ReportPanel;
