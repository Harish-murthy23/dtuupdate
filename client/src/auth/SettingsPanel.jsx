import { useState } from 'react';
import { DEFAULT_SETTINGS, configCommandLines, validateSettings } from '../dtuWorkflow.js';

const fieldGroups = [
  {
    title: 'Firmware',
    fields: [
      { key: 'targetFirmware', label: 'Target firmware version', hint: 'Default: step 3 passes when AT+DEVINFO reports this version.' },
      { key: 'firmwareUpdateCommand', label: 'Firmware update command', hint: 'Default command sent by Update Firmware in step 3.', mono: true },
      {
        key: 'firmwareUpgrades',
        label: 'Version-specific upgrades',
        hint: 'One per line: <current version> <new version> <AT command>. A DTU on the current version gets that command instead of the default; a DTU on the new version counts as up to date. A * matches anything: MWG_V4.2.4* matches any build starting with MWG_V4.2.4, *4.2.5* any version containing 4.2.5. For a multi-step update, join the commands with | (no spaces): each runs after the DTU reboots from the previous one. Lines starting with # are ignored.',
        mono: true,
        multiline: true
      }
    ]
  },
  {
    title: 'Certificates',
    fields: [
      { key: 'caCertUrl', label: 'CA certificate URL', hint: 'Downloaded by the DTU in step 6.', mono: true },
      { key: 'deviceCertUrlTemplate', label: 'Signed certificate URL', hint: '{IMEI} is replaced with the device IMEI (step 9).', mono: true },
      { key: 'itSigningEmail', label: 'IT signing email', hint: 'Pre-filled recipient for "Email CSR via Gmail". Separate several with commas.' }
    ]
  },

  {
    title: 'Network check (step 2)',
    fields: [
      { key: 'pingHost', label: 'Ping host', hint: 'The DTU runs AT+PING to this host to confirm internet access.', mono: true },
      { key: 'minSignalCsq', label: 'Minimum signal (AT+CSQ, 1–31)', hint: '10 ≈ -93 dBm. Lower accepts weaker signal; 99 always means no signal.' }
    ]
  },
  {
    title: 'Provisioning commands',
    fields: [
      { key: 'clearCaCommand', label: 'Clear CA', mono: true },
      { key: 'clearCrtCommand', label: 'Clear CRT', mono: true },
      { key: 'clearKeyCommand', label: 'Clear KEY', mono: true },
      { key: 'mqttModeCommand', label: 'Set MQTT mode', mono: true },
      { key: 'generateKeyCommand', label: 'Generate key', mono: true },
      { key: 'generateCsrCommand', label: 'Generate CSR', mono: true },
      { key: 'restartCommand', label: 'Restart', hint: 'Leave empty to restart the DTU by hand.', mono: true }
    ]
  }
];

function SettingsPanel({ service, currentUser, settings, onSaved }) {
  const [draft, setDraft] = useState(settings);
  const [showMqttPassword, setShowMqttPassword] = useState(false);
  const [errors, setErrors] = useState([]);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const dirty = JSON.stringify(draft) !== JSON.stringify(settings);
  const configCount = configCommandLines(draft.configCommands).length;
  const update = (key, value) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setNotice('');
  };

  const save = async (event) => {
    event.preventDefault();
    const problems = validateSettings(draft);
    setErrors(problems);
    if (problems.length) {
      return;
    }

    setBusy(true);
    try {
      const saved = await service.saveSettings(currentUser, draft);
      onSaved(saved);
      setDraft(saved);
      setNotice('Settings saved. They apply to every user on this device from the next step they run.');
    } catch (saveError) {
      setErrors([saveError.message]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card" onSubmit={save} aria-label="System settings">
      <div className="card-head">
        <div>
          <h2>Settings</h2>
          <span className="muted">System configuration and commands used by the provisioning workflow.</span>
        </div>
        <div className="step-actions">
          <button type="button" className="ghost small" onClick={() => { setDraft({ ...DEFAULT_SETTINGS }); setErrors([]); setNotice(''); }}>
            Restore defaults
          </button>
          <button type="button" className="ghost small" disabled={!dirty} onClick={() => { setDraft(settings); setErrors([]); }}>
            Discard changes
          </button>
          <button type="submit" className="small" disabled={busy || !dirty}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </div>

      {errors.length > 0 && (
        <ul className="step-message failed error-list" role="alert">
          {errors.map((message) => <li key={message}>{message}</li>)}
        </ul>
      )}
      {notice && <p className="step-message done" role="status">{notice}</p>}

      {fieldGroups.map((group) => (
        <fieldset key={group.title} className="settings-group">
          <legend>{group.title}</legend>
          {group.fields.map((field) => (
            <div key={field.key} className="settings-field">
              <label className="field-label" htmlFor={`setting-${field.key}`}>{field.label}</label>
              {field.multiline ? (
                <textarea
                  id={`setting-${field.key}`}
                  className={field.mono ? 'mono config-editor' : 'config-editor'}
                  rows={3}
                  value={draft[field.key]}
                  onChange={(event) => update(field.key, event.target.value)}
                  spellCheck={false}
                />
              ) : (
                <input
                  id={`setting-${field.key}`}
                  type="text"
                  className={field.mono ? 'mono' : ''}
                  value={draft[field.key]}
                  onChange={(event) => update(field.key, event.target.value)}
                  spellCheck={false}
                  autoCapitalize="none"
                />
              )}
              {field.hint && <p className="field-hint">{field.hint}</p>}
            </div>
          ))}
        </fieldset>
      ))}

      <fieldset className="settings-group">
        <legend>Device configuration (step 1)</legend>
        <div className="settings-field">
          <label className="field-label" htmlFor="setting-mqttPassword">MQTT password</label>
          <div className="password-field">
            <input
              id="setting-mqttPassword"
              type={showMqttPassword ? 'text' : 'password'}
              className="mono"
              value={draft.mqttPassword}
              onChange={(event) => update('mqttPassword', event.target.value)}
              autoComplete="off"
            />
            <button type="button" className="ghost small" onClick={() => setShowMqttPassword((current) => !current)}>
              {showMqttPassword ? 'Hide' : 'Show'}
            </button>
          </div>
          <p className="field-hint">Inserted where a command contains {'{MQTT_PASSWORD}'}; always shown as ******** in the console.</p>
        </div>

        <div className="settings-field">
          <label className="field-label" htmlFor="setting-configCommands">Configuration commands ({configCount})</label>
          <textarea
            id="setting-configCommands"
            className="mono config-editor"
            rows={14}
            value={draft.configCommands}
            onChange={(event) => update('configCommands', event.target.value)}
            spellCheck={false}
          />
          <p className="field-hint">
            One AT command per line, sent in order. {'{DEVICE_ID}'} is replaced with the device ID entered in step 1,
            {' {MQTT_PASSWORD}'} with the password above. Lines starting with # are ignored.
          </p>
        </div>
      </fieldset>
    </form>
  );
}

export default SettingsPanel;
