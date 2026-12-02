import { useEffect, useRef, useState } from 'react';
import { closeSerialPort, openSerialPort, runDtuStartupCommands, selectSerialPort } from './serial.js';
import WorkflowPanel from './WorkflowPanel.jsx';
import { APP_VERSION } from './appInfo.js';
import ReportPanel from './report/ReportPanel.jsx';
import ConsolePanel, { parseLogEntry } from './ConsolePanel.jsx';
import { availableModes, getPreferredMode, getSerialBackend, isAndroid, savePreferredMode, unsupportedReason } from './serialBackend.js';
import { commandTiming, dtuCommands, parseServerConfig, parseSocketLinks, timingForCommand } from './dtuWorkflow.js';
import { isNativeApp } from './nativeSerialPort.js';
import { ROLES } from './auth/authService.js';
import SettingsPanel from './auth/SettingsPanel.jsx';
import UsersPanel from './auth/UsersPanel.jsx';

const emptyDeviceInfo = { module: '', version: '', imei: '', sn: '' };

const toHex = (value) => Number(value).toString(16).toUpperCase().padStart(4, '0');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function describeSerialError(error) {
  // In the Android app the native plugin's own message is already specific to USB.
  const nativeMessage = isNativeApp() ? error?.message : null;

  switch (error?.name) {
    case 'NotFoundError':
      return { status: 'No port selected', message: nativeMessage || 'No serial port was selected in the browser picker.' };
    case 'SecurityError':
      return { status: 'Permission blocked', message: nativeMessage || 'The browser blocked access to the serial port.' };
    case 'InvalidStateError':
      return { status: 'Port already open', message: error.message || 'The serial port is already open.' };
    case 'NetworkError':
      return { status: 'Port unavailable', message: 'The port could not be opened. It may be in use by another program or the DTU was unplugged.' };
    default:
      return { status: 'Connection failed', message: error?.message || 'Serial connection failed.' };
  }
}

function App({ user, service, settings, onSettingsSaved, onLogout }) {
  const isAdmin = user.role === ROLES.ADMIN;
  // Admins get Users and Settings; technicians only provision devices and see logs.
  const views = isAdmin
    ? [['provisioning', 'Provisioning'], ['users', 'Users'], ['settings', 'Settings']]
    : [['provisioning', 'Provisioning']];
  const [view, setView] = useState('provisioning');
  const [serialConsole, setSerialConsole] = useState([]);
  const [serialStatus, setSerialStatus] = useState('Console not connected');
  const [serialConnection, setSerialConnection] = useState(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [selectedPort, setSelectedPort] = useState(null);
  const [availablePorts, setAvailablePorts] = useState([]);
  const [deviceInfo, setDeviceInfo] = useState(emptyDeviceInfo);
  // For the installation report: firmware first seen on this DTU vs the latest reading,
  // and the device ID / CSR from the workflow.
  const [firmwareHistory, setFirmwareHistory] = useState({ imei: '', before: '', after: '' });
  const [reportData, setReportData] = useState({ deviceId: '', csr: '', iccid: '' });
  // MQTT server from AT+SOCK1A and whether socket 1A is linked (AT+SOCKLK).
  const [server, setServer] = useState({ status: 'idle', protocol: '', host: '', port: '', connected: null });
  // Bumped by "Clear page": remounts the workflow and report so they start empty.
  const [pageKey, setPageKey] = useState(0);
  // 'serial' = Web Serial (PC, newer Android); 'usb' = FTDI over WebUSB (other Android phones).
  const [connectionMode, setConnectionMode] = useState(() => getPreferredMode());
  const modes = availableModes();
  const backend = getSerialBackend(connectionMode);

  const isConnected = Boolean(serialConnection);
  const selectedPortIndex = availablePorts.indexOf(selectedPort);
  const detectedPort = selectedPort || availablePorts[0] || null;

  // Serial event listeners are registered once, so they read the latest state through this ref.
  const latest = useRef({});
  latest.current = { selectedPort, serialConnection, availablePorts };
  const lastPortRef = useRef(null);
  // Bumped on Close so any in-progress wait-for-restart loop stops instead of reopening the port.
  const waitTokenRef = useRef(0);

  // Web Serial never exposes COM names, so label ports by position and USB vendor/product IDs.
  const formatPortLabel = (port, ports = availablePorts) => {
    if (!port) {
      return 'No port detected';
    }

    const index = ports.indexOf(port);
    const name = index >= 0 ? `Port ${index + 1}` : 'Serial port';
    const info = typeof port.getInfo === 'function' ? port.getInfo() : {};

    if (info.usbVendorId !== undefined) {
      return `${name} (USB ${toHex(info.usbVendorId)}:${toHex(info.usbProductId ?? 0)})`;
    }

    return name;
  };

  const appendLog = (message) => {
    // Oldest first, like a terminal; keep the last 500 lines.
    setSerialConsole((current) => [...current, parseLogEntry(message)].slice(-500));
  };

  const refreshAvailablePorts = async () => {
    if (!backend) {
      setAvailablePorts([]);
      return [];
    }

    try {
      const ports = await backend.getPorts();
      setAvailablePorts(ports);
      latest.current.availablePorts = ports;
      return ports;
    } catch (error) {
      setAvailablePorts([]);
      return [];
    }
  };

  const handlePortSelect = (event) => {
    const { value } = event.target;
    const port = value === '' ? null : availablePorts[Number(value)] || null;
    setSelectedPort(port);

    if (port) {
      setSerialStatus('Port selected');
      appendLog(`User selected port: ${formatPortLabel(port)}`);
    } else {
      setSerialStatus('No port selected');
    }
  };

  const reportUnsupported = () => {
    setSerialStatus('USB serial unsupported');
    appendLog(unsupportedReason());
  };

  const changeConnectionMode = (mode) => {
    if (mode === connectionMode || serialConnection) {
      return;
    }
    savePreferredMode(mode);
    setConnectionMode(mode);
    setSelectedPort(null);
    setAvailablePorts([]);
    setSerialStatus('Console not connected');
    appendLog(`Connection mode: ${getSerialBackend(mode)?.label || mode}.`);
  };

  const chooseSerialPort = async () => {
    if (!backend) {
      reportUnsupported();
      return;
    }

    try {
      const port = await backend.requestPort();
      const knownPorts = await refreshAvailablePorts();
      const nextPorts = knownPorts.includes(port) ? knownPorts : [...knownPorts, port];
      setAvailablePorts(nextPorts);
      setSelectedPort(port);
      setSerialStatus('Port selected');
      appendLog(`User selected port: ${formatPortLabel(port, nextPorts)}`);
    } catch (error) {
      const { status, message } = describeSerialError(error);
      setSerialStatus(status);
      appendLog(message);
    }
  };

  const logout = async () => {
    if (serialConnection) {
      await closeConnection();
    }
    onLogout();
  };

  const closeConnection = async () => {
    waitTokenRef.current += 1;
    try {
      await closeSerialPort(serialConnection);
      appendLog('DTU serial connection closed.');
    } catch (error) {
      appendLog(error.message || 'Unable to close the DTU serial connection.');
    } finally {
      setSerialConnection(null);
      setDeviceInfo(emptyDeviceInfo);
      setServer({ status: 'idle', protocol: '', host: '', port: '', connected: null });
      setSerialStatus('Console not connected');
    }
  };

  // Use the selected port, else an already-granted port, else ask the browser for one.
  const resolvePortToConnect = async () => {
    if (selectedPort) {
      return selectedPort;
    }

    const knownPorts = await refreshAvailablePorts();
    const autoPort = selectSerialPort(knownPorts);
    if (autoPort) {
      setSelectedPort(autoPort);
      appendLog(`Auto-detected ${formatPortLabel(autoPort, knownPorts)}`);
      return autoPort;
    }

    appendLog('No authorized COM port found. Pick the DTU port in the browser dialog.');
    const requestedPort = await backend.requestPort();
    const nextPorts = knownPorts.includes(requestedPort) ? knownPorts : [...knownPorts, requestedPort];
    setAvailablePorts(nextPorts);
    setSelectedPort(requestedPort);
    return requestedPort;
  };

  const connectSerialPort = async () => {
    if (!backend) {
      reportUnsupported();
      return;
    }

    if (serialConnection || isConnecting) {
      return;
    }

    setIsConnecting(true);
    setSerialStatus('Connecting...');
    let portBundle = null;

    try {
      const port = await resolvePortToConnect();
      portBundle = await openSerialPort({ autoSelect: false, requestUserPort: false, port });
      if (!portBundle) {
        setSerialStatus('No device detected');
        appendLog('Unable to open the selected DTU port.');
        return;
      }

      appendLog(`DTU port opened on ${formatPortLabel(portBundle.port)}`);

      const startupResult = await runDtuStartupCommands(portBundle.port, portBundle.reader, appendLog, {
        channel: portBundle.channel,
        handshake: true
      });

      if (startupResult?.success) {
        setDeviceInfo(startupResult.info || emptyDeviceInfo);
        lastPortRef.current = port;
        setSerialConnection(portBundle);
        setSerialStatus('Connected');
        appendLog('DTU startup commands completed.');
        checkServer(portBundle);
        return;
      }

      // Close the port so the next Open COM attempt starts from a clean state.
      await portBundle.close();
      setDeviceInfo(emptyDeviceInfo);
      setServer({ status: 'idle', protocol: '', host: '', port: '', connected: null });
      setSerialStatus('Command format error');
      appendLog(startupResult?.error || 'DTU rejected the command format. Check the AT command format and device state.');
    } catch (error) {
      if (portBundle) {
        await portBundle.close();
      }

      const { status, message } = describeSerialError(error);
      setDeviceInfo(emptyDeviceInfo);
      setServer({ status: 'idle', protocol: '', host: '', port: '', connected: null });
      setSerialStatus(status);
      appendLog(message);
    } finally {
      setIsConnecting(false);
    }
  };

  // Lets the operator try a raw AT command and see the DTU's exact reply in the console.
  const sendManualCommand = async (command) => {
    if (!serialConnection) {
      return;
    }

    // "+++" is the command-mode escape, so run the full +++ / a / +ok handshake for it.
    const result = command === '+++'
      ? await serialConnection.channel.enterCommandMode({ onMessage: appendLog })
      : await serialConnection.channel.send(command, { liveOutput: true, ...timingForCommand(command), onMessage: appendLog });
    if (!result.ok && result.error) {
      appendLog(result.error);
    }
  };

  // Server details and link state, shown in the connection card. Read on connect and on "Check".
  const checkServer = async (connection = latest.current.serialConnection) => {
    if (!connection) {
      return;
    }
    setServer((current) => ({ ...current, status: 'checking' }));
    const options = { ...commandTiming.quick, onMessage: appendLog };
    const config = await connection.channel.send(dtuCommands.serverConfig, options);
    const links = await connection.channel.send(dtuCommands.mqttsStatus, options);
    const parsed = config.ok ? parseServerConfig(config.response) : null;
    const linkState = links.ok ? parseSocketLinks(links.response)['1A'] : undefined;
    setServer({
      status: parsed || linkState !== undefined ? 'done' : 'error',
      protocol: parsed?.protocol || '',
      host: parsed?.host || '',
      port: parsed?.port || '',
      connected: linkState === undefined ? null : linkState
    });
  };

  const readDeviceInfo = async () => {
    const connection = latest.current.serialConnection;
    if (!connection) {
      return null;
    }

    const result = await runDtuStartupCommands(connection.port, connection.reader, appendLog, {
      channel: connection.channel,
      handshake: true
    });
    if (!result.success) {
      return null;
    }

    setDeviceInfo(result.info);
    return result.info;
  };

  const dropDeadConnection = async () => {
    const connection = latest.current.serialConnection;
    if (connection?.channel?.closed) {
      await connection.close();
      latest.current.serialConnection = null;
      setSerialConnection(null);
    }
  };

  const reopenLastPort = async () => {
    const ports = await refreshAvailablePorts();
    const port = selectSerialPort(ports, lastPortRef.current);
    if (!port) {
      return null;
    }

    try {
      const bundle = await openSerialPort({ port });
      lastPortRef.current = port;
      latest.current.serialConnection = bundle;
      setSerialConnection(bundle);
      setSelectedPort(port);
      setSerialStatus('Connected');
      appendLog(`Reconnected to ${formatPortLabel(port, ports)}`);
      return bundle;
    } catch (error) {
      return null;
    }
  };

  // Polls the DTU with AT+DEVINFO, reopening the COM port if it dropped during a reboot,
  // until isReady(info) passes or the timeout expires.
  // initialDelayMs keeps the line quiet first (e.g. while the DTU downloads firmware), only
  // listening to what it prints, before polling starts.
  const waitForDevice = async ({ timeoutMs, intervalMs = 5000, isReady = () => true, initialDelayMs = 0 }) => {
    const token = waitTokenRef.current;
    const deadline = Date.now() + timeoutMs;

    if (initialDelayMs > 0) {
      await sleep(initialDelayMs);
    }
    let lastInfo = null;

    while (Date.now() < deadline) {
      if (token !== waitTokenRef.current) {
        return { info: lastInfo, ready: false, cancelled: true };
      }

      await dropDeadConnection();
      if (!latest.current.serialConnection) {
        await reopenLastPort();
      }

      const info = await readDeviceInfo();
      if (info) {
        lastInfo = info;
        if (isReady(info)) {
          return { info, ready: true };
        }
      }

      await sleep(intervalMs);
    }

    return { info: lastInfo, ready: false };
  };

  // Firmware before/after for the report. A reconnect to the same DTU (e.g. after the firmware
  // reboot) keeps the "before" value; a different IMEI starts over.
  useEffect(() => {
    const { imei, version } = deviceInfo;
    if (!imei || !version) {
      return;
    }
    setFirmwareHistory((current) => {
      if (current.imei !== imei) {
        return { imei, before: version, after: version };
      }
      return current.after === version ? current : { ...current, after: version };
    });
  }, [deviceInfo.imei, deviceInfo.version]);
  // Show what the DTU prints between commands (download progress, reboot banner) as it happens.
  useEffect(() => {
    if (!serialConnection?.channel?.startIdleMonitor) {
      return undefined;
    }
    return serialConnection.channel.startIdleMonitor(appendLog);
  }, [serialConnection]);

  useEffect(() => {
    if (!backend) {
      return undefined;
    }

    // Pick up ports granted in an earlier session without a reload.
    refreshAvailablePorts().then((ports) => {
      appendLog(
        `Connection mode: ${backend.label} · ${ports.length} authorized adapter(s) found`
          + (ports.length ? '' : ' · tap Open COM to allow the DTU adapter')
      );
      const autoPort = selectSerialPort(ports);
      if (autoPort && !latest.current.selectedPort) {
        setSelectedPort(autoPort);
        setSerialStatus('COM port detected');
      }
    });

    // Plug/unplug events are unreliable on some phones, so also poll the authorized ports
    // every 2 s while disconnected and treat any change like a connect/disconnect event.
    const pollTimer = setInterval(async () => {
      if (latest.current.serialConnection || document.hidden) {
        return;
      }

      const ports = await backend.getPorts();
      const known = latest.current.availablePorts;
      const added = ports.filter((port) => !known.includes(port));
      const removed = known.filter((port) => !ports.includes(port));
      if (!added.length && !removed.length) {
        return;
      }

      setAvailablePorts(ports);
      latest.current.availablePorts = ports;

      if (added.length) {
        appendLog(`COM port plugged in: ${formatPortLabel(added[0], ports)}`);
        if (!latest.current.selectedPort) {
          setSelectedPort(added[0]);
          setSerialStatus('COM port detected');
        }
      }

      if (removed.includes(latest.current.selectedPort)) {
        appendLog('COM port unplugged.');
        setSelectedPort(null);
        setSerialStatus('Waiting for DTU');
      }
    }, 2000);

    // The browser fires these for ports this site already has permission to use.
    const handlePortConnected = async (port) => {
      const ports = await refreshAvailablePorts();
      appendLog(`COM port plugged in: ${formatPortLabel(port, ports)}`);

      if (!latest.current.serialConnection && !latest.current.selectedPort) {
        setSelectedPort(port);
        setSerialStatus('COM port detected');
      }
    };

    const handlePortDisconnected = async (port) => {
      const { selectedPort: currentPort, serialConnection: connection } = latest.current;
      await refreshAvailablePorts();
      appendLog('COM port unplugged.');

      if (connection?.port === port) {
        await connection.close();
        setSerialConnection(null);
        setDeviceInfo(emptyDeviceInfo);
        setServer({ status: 'idle', protocol: '', host: '', port: '', connected: null });
        setSerialStatus('DTU unplugged');
      }

      if (currentPort === port) {
        setSelectedPort(null);
        if (connection?.port !== port) {
          setSerialStatus('Waiting for DTU');
        }
      }
    };

    const stopWatching = backend.watch(handlePortConnected, handlePortDisconnected);
    return () => {
      clearInterval(pollTimer);
      stopWatching();
    };
  }, [connectionMode]);

  const statusTone = isConnected
    ? 'ok'
    : isConnecting
      ? 'pending'
      : /blocked|error|failed|unavailable|unplugged|unsupported|already/i.test(serialStatus)
        ? 'error'
        : 'idle';

  const connectedPortLabel = serialConnection ? formatPortLabel(serialConnection.port) : '';

  const clearPage = () => {
    const ok = typeof window === 'undefined' || typeof window.confirm !== 'function'
      || window.confirm('Clear the page? All step results, the installation report (except the technician details) and the console are cleared. The DTU stays connected. Do not clear while a step is running.');
    if (!ok) {
      return;
    }
    setPageKey((key) => key + 1);
    setReportData({ deviceId: '', csr: '', iccid: '' });
    setFirmwareHistory({ imei: deviceInfo.imei, before: deviceInfo.version, after: deviceInfo.version });
    setSerialConsole([]);
    window.scrollTo?.({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">DTU</span>
          <div>
            <strong>DTU Configuration</strong>
            <span className="brand-sub">{isAdmin ? 'Admin dashboard' : 'Technician dashboard'} · v{APP_VERSION}</span>
          </div>
        </div>
        {views.length > 1 && (<nav className="view-tabs" aria-label="Sections">
          {views.map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={view === id ? 'active' : ''}
              aria-current={view === id ? 'page' : undefined}
              onClick={() => setView(id)}
            >
              {label}
            </button>
          ))}
        </nav>)}
        <div className="topbar-right">
          <div className={`status-pill ${statusTone}`} role="status" aria-live="polite">
            <span className="status-dot" />
            {serialStatus}
          </div>
          <span className="user-chip" title={`Signed in as ${user.username}`}>
            {user.username} · {isAdmin ? 'Admin' : 'Technician'}
          </span>
          {view === 'provisioning' && (
            <button type="button" className="ghost small" onClick={clearPage} title="Clear the steps, report and console for the next DTU">
              Clear page
            </button>
          )}
          <button type="button" className="ghost small" onClick={logout}>Log out</button>
        </div>
      </header>

      {view === 'users' && isAdmin && (
        <main className="single-view"><UsersPanel service={service} currentUser={user} /></main>
      )}
      {view === 'settings' && isAdmin && (
        <main className="single-view">
          <SettingsPanel service={service} currentUser={user} settings={settings} onSaved={onSettingsSaved} />
        </main>
      )}
      <main className="layout" hidden={view !== 'provisioning'}>
        <div className="main-col">
          <section className="card connection-card" aria-label="DTU connection">
            {isConnected ? (
              <div className="connected-summary">
                <dl className="device-facts">
                  <div><dt>Module</dt><dd>{deviceInfo.module || '—'}</dd></div>
                  <div><dt>Firmware</dt><dd>{deviceInfo.version || '—'}</dd></div>
                  <div><dt>IMEI</dt><dd className="mono">{deviceInfo.imei || '—'}</dd></div>
                  <div><dt>SN</dt><dd className="mono">{deviceInfo.sn || '—'}</dd></div>
                  <div><dt>Port</dt><dd>{connectedPortLabel}</dd></div>
                </dl>
                <div className="server-status">
                  <span className="server-label">Server</span>
                  <span className="mono server-address">
                    {server.host ? `${server.protocol} · ${server.host}:${server.port}` : server.status === 'checking' ? 'Reading…' : 'Unknown'}
                  </span>
                  <span
                    className={`status-pill ${server.status === 'checking' ? 'pending' : server.connected ? 'ok' : server.connected === false ? 'error' : 'idle'}`}
                    role="status"
                  >
                    <span className="status-dot" />
                    {server.status === 'checking'
                      ? 'Checking…'
                      : server.connected ? 'Connected' : server.connected === false ? 'Not connected' : 'Status unknown'}
                  </span>
                  <button type="button" className="ghost small" onClick={() => checkServer()} disabled={server.status === 'checking'}>
                    Check
                  </button>
                </div>
                <button type="button" className="ghost" onClick={closeConnection}>Disconnect</button>
              </div>
            ) : (
              <>
                <div className="card-head">
                  <div>
                    <h2>Connect the DTU</h2>
                    <span className="muted">
                      {isAndroid()
                        ? 'Plug the DTU into the phone with a USB OTG adapter, then tap Open COM.'
                        : 'Plug in the USB cable, then open the COM port.'}
                    </span>
                  </div>
                  {modes.length > 1 && (
                    <div className="segmented" role="radiogroup" aria-label="Connection mode">
                      {modes.map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          role="radio"
                          aria-checked={connectionMode === mode}
                          className={connectionMode === mode ? 'active' : ''}
                          onClick={() => changeConnectionMode(mode)}
                          disabled={isConnecting}
                        >
                          {getSerialBackend(mode).label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {!backend && <p className="step-warning">{unsupportedReason()}</p>}

                <div className={`detect-row ${detectedPort ? 'found' : 'waiting'}`} role="status" aria-live="polite">
                  <span className="detect-dot" />
                  <span>
                    {detectedPort
                      ? `Port detected: ${formatPortLabel(detectedPort)}`
                      : isAndroid()
                        ? 'No allowed USB adapter yet – plug in the DTU, then tap Open COM'
                        : 'Waiting for the DTU… plug in the USB cable'}
                  </span>
                </div>

                <div className="connect-row">
                  <label className="sr-only" htmlFor="port-select">COM port</label>
                  <select
                    id="port-select"
                    value={selectedPortIndex >= 0 ? String(selectedPortIndex) : ''}
                    onChange={handlePortSelect}
                    disabled={isConnecting}
                  >
                    <option value="">{availablePorts.length ? 'Auto-select port' : 'No authorized port yet'}</option>
                    {availablePorts.map((port, index) => (
                      <option key={index} value={String(index)}>
                        {formatPortLabel(port)}
                      </option>
                    ))}
                  </select>
                  <button type="button" className="ghost" onClick={chooseSerialPort} disabled={isConnecting || !backend}>
                    Choose port…
                  </button>
                  <button type="button" onClick={connectSerialPort} disabled={isConnecting || !backend}>
                    {isConnecting ? 'Connecting…' : 'Open COM'}
                  </button>
                </div>

                {backend && !detectedPort && (
                  <p className="hint">
                    First time on this device? Tap <strong>Open COM</strong> and allow the DTU's USB adapter once. After that it is
                    detected automatically whenever it is plugged in.
                    {modes.length > 1 && ' If the adapter is not listed, switch the connection mode above.'}
                  </p>
                )}
              </>
            )}
          </section>

          <WorkflowPanel
            key={`workflow-${pageKey}`}
            connection={serialConnection}
            settings={settings}
            deviceInfo={deviceInfo}
            onLog={appendLog}
            readDeviceInfo={readDeviceInfo}
            waitForDevice={waitForDevice}
            onReportDataChange={setReportData}
          />

          <ReportPanel
            key={`report-${pageKey}`}
            imei={firmwareHistory.imei || deviceInfo.imei}
            deviceId={reportData.deviceId}
            csr={reportData.csr}
            iccid={reportData.iccid}
            deviceSerial={deviceInfo.sn}
            server={server.host ? `${server.protocol} · ${server.host}:${server.port}` : ''}
            serverStatus={server.connected === true ? 'Connected' : server.connected === false ? 'Not connected' : ''}
            firmwareBefore={firmwareHistory.before}
            firmwareAfter={firmwareHistory.after}
            onLog={appendLog}
          />
        </div>

        <ConsolePanel
          entries={serialConsole}
          onClear={() => setSerialConsole([])}
          canSend={isConnected}
          allowManualCommands={isAdmin}
          onSend={sendManualCommand}
        />
      </main>
    </div>
  );
}

export default App;
