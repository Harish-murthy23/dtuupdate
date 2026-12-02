import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { openExternal, saveTextFile } from './platform.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// AT+DOWNLOAD is sent again if the DTU gives no OK within 15 s, up to this many times in total.
const FIRMWARE_ATTEMPTS = 3;
import {
  DEFAULT_SETTINGS,
  buildCertificateUrl,
  buildDtuCommands,
  buildConfigCommands,
  buildCsrClipboardText,
  buildCsrEmail,
  buildGmailComposeUrl,
  isValidDeviceId,
  isValidEmailList,
  parseDeviceIdFromTopic,
  parsePublishTopic,
  commandTiming,
  buildNetworkChecks,
  csrImeiFromResponse,
  firmwareDownloadOutcome,
  evaluateNetworkReply,
  hasNetworkAnswer,
  dtuResultProblem,
  parseServerConfig,
  parseSocketLinks,
  extractCsr,
  firmwareOptions,
  firmwareSteps,
  timingForCommand,
  firmwarePlan,
  isFirmwareUpToDate,
  isTargetFirmware,
  isValidImei
} from './dtuWorkflow.js';

// Workflow step (0-based) each action belongs to. Re-running an action invalidates every later step.
const actionStep = {
  applyConfig: 0,
  network: 1,
  firmware: 2,
  clearCa: 3,
  clearCrt: 3,
  clearKey: 3,
  mqttMode: 4,
  downloadCa: 5,
  generateKey: 6,
  generateCsr: 7,
  downloadCrt: 8,
  restart: 9,
  verify: 9
};

const initialWorkflow = {
  results: {},
  reprovisionConfirmed: false,
  csr: '',
  csrImei: '',
  csrSubmittedAt: null,
  deviceId: '',
  mqttsStatusResponse: '',
  // Step 10 server check: { name: 'MQTT · host:port', connected: true|false } or null.
  serverCheck: null,
  mqttsConfirmed: false
};


const statusLabels = {
  locked: 'Locked',
  ready: 'Ready',
  running: 'Running',
  done: 'Done',
  failed: 'Failed'
};

const StepUi = createContext({ isOpen: () => true, toggle: () => {} });

function StepCard({ number, title, status, summary, children }) {
  const { isOpen, toggle } = useContext(StepUi);
  const open = isOpen(number - 1);
  const bodyId = `step-body-${number}`;

  return (
    <li className={`workflow-step ${status}${open ? ' open' : ''}`}>
      <button type="button" className="step-header" onClick={() => toggle(number - 1)} aria-expanded={open} aria-controls={bodyId}>
        <span className="step-number">{status === 'done' ? '✓' : number}</span>
        <span className="step-title">
          <span className="step-name">{title}</span>
          {!open && summary && <span className="step-summary">{summary}</span>}
        </span>
        <span className={`step-status ${status}`}>
          {status === 'running' && <span className="spinner" aria-hidden="true" />}
          {statusLabels[status]}
        </span>
        <span className="chevron" aria-hidden="true" />
      </button>
      {open && <div className="step-body" id={bodyId}>{children}</div>}
    </li>
  );
}

const stepActions = [
  ['applyConfig'],
  ['reread', 'network'],
  ['firmware'],
  ['clearCa', 'clearCrt', 'clearKey'],
  ['mqttMode'],
  ['downloadCa'],
  ['generateKey'],
  ['generateCsr'],
  ['downloadCrt'],
  ['restart', 'verify']
];

function ResultMessage({ result }) {
  if (!result?.message) {
    return null;
  }

  return <p className={`step-message ${result.status}`}>{result.message}</p>;
}

// settings is the admin-saved system configuration (firmware, URLs, commands).
function WorkflowPanel({ connection, settings = DEFAULT_SETTINGS, deviceInfo, onLog, readDeviceInfo, waitForDevice, onReportDataChange }) {
  const commands = buildDtuCommands(settings);
  const clearActions = [
    ['clearCa', commands.clearCa, 'Clear CA', 'CA certificate'],
    ['clearCrt', commands.clearCrt, 'Clear CRT', 'Device certificate'],
    ['clearKey', commands.clearKey, 'Clear KEY', 'Device key']
  ];
  const [workflow, setWorkflow] = useState(initialWorkflow);
  const [busyAction, setBusyAction] = useState(null);
  const [autoRun, setAutoRun] = useState(null);
  const autoStopRef = useRef(false);
  const [confirmingAutoRun, setConfirmingAutoRun] = useState(false);
  // Steps the operator expanded/collapsed by hand; reset whenever the active step moves.
  const [stepOverrides, setStepOverrides] = useState({});
  const isBusy = Boolean(busyAction) || Boolean(autoRun);
  const [progressNote, setProgressNote] = useState('');
  // Device ID currently configured on the DTU: idle | reading | found | missing.
  const [currentDeviceId, setCurrentDeviceId] = useState({ status: 'idle', value: '' });
  // Step 1 network check: idle | running | done, with one entry per check (SIM, signal, ...).
  const [network, setNetwork] = useState({ status: 'idle', checks: [] });
  const [iccid, setIccid] = useState('');
  // Firmware picked in step 3 (its update command), or '' for automatic.
  const [firmwareChoice, setFirmwareChoice] = useState('');
  const [itEmail, setItEmail] = useState(() => {
    try {
      return localStorage.getItem('dtu.itSigningEmail') || settings.itSigningEmail;
    } catch (error) {
      return settings.itSigningEmail;
    }
  });
  const workflowImeiRef = useRef('');
  // The port can be reopened while an action is waiting on a reboot, so always send on the latest connection.
  const connectionRef = useRef(connection);
  connectionRef.current = connection;

  const { results } = workflow;
  const imei = deviceInfo.imei;
  const isDone = (actionId) => results[actionId]?.status === 'done';

  // A different DTU on the port means none of the previous results apply.
  useEffect(() => {
    if (!imei) {
      return;
    }

    if (workflowImeiRef.current && workflowImeiRef.current !== imei) {
      setWorkflow(initialWorkflow);
      setCurrentDeviceId({ status: 'idle', value: '' });
      setNetwork({ status: 'idle', checks: [] });
      setIccid('');
      setFirmwareChoice('');
      onLog(`Different DTU detected (IMEI ${imei}). Configuration workflow reset.`);
    }
    workflowImeiRef.current = imei;
  }, [imei]);

  // As soon as the DTU is identified: read the device ID it has (step 1), then check its network (step 2).
  useEffect(() => {
    if (connection && isValidImei(imei) && !isBusy) {
      (async () => {
        if (currentDeviceId.status === 'idle') {
          await readCurrentDeviceId();
        }
        if (network.status === 'idle') {
          await checkNetwork();
        }
      })();
    }
  }, [imei, connection]);

  // SIM number (ICCID) read by the network check's AT+ICCID, for the installation report. Kept
  // while the network is re-checked; cleared only when a different DTU is connected.
  const readIccid = network.checks.find((check) => check.id === 'sim')?.value || '';
  useEffect(() => {
    if (readIccid) {
      setIccid(readIccid);
    }
  }, [readIccid]);

  // The installation report shows the device ID, the SIM number and the generated CSR.
  useEffect(() => {
    onReportDataChange?.({ deviceId: workflow.deviceId.trim(), csr: workflow.csr, iccid });
  }, [workflow.deviceId, workflow.csr, iccid]);
  const identityOk = Boolean(connection) && isValidImei(imei);
  const networkOk = network.status === 'done' && network.checks.length > 0 && network.checks.every((check) => check.ok);
  // Target and update command depend on the version the DTU reports (see Settings > Firmware upgrades).
  // The operator can pick any firmware from the dropdown; '' means automatic (by current version).
  const firmwareChoices = firmwareOptions(settings);
  const chosenFirmware = firmwareChoices.find((option) => option.command === firmwareChoice) || null;
  const firmware = chosenFirmware || firmwarePlan(deviceInfo.version, settings);
  const firmwareOk = chosenFirmware
    ? isTargetFirmware(deviceInfo.version, chosenFirmware.target)
    : isFirmwareUpToDate(deviceInfo.version, settings);
  const stepDone = [
    isDone('applyConfig'),
    identityOk && networkOk,
    firmwareOk,
    isDone('clearCa') && isDone('clearCrt') && isDone('clearKey'),
    isDone('mqttMode'),
    isDone('downloadCa'),
    isDone('generateKey'),
    Boolean(workflow.csr) && Boolean(workflow.csrSubmittedAt),
    isDone('downloadCrt'),
    isDone('verify') && workflow.mqttsConfirmed
  ];
  const isComplete = stepDone.every(Boolean);

  // Steps are not locked behind earlier ones: any step can run once the DTU is connected.
  const canRun = () => Boolean(connection) && !isBusy;

  const stepStatus = (stepIndex, actionIds = []) => {
    if (actionIds.includes(busyAction)) {
      return 'running';
    }
    if (stepDone[stepIndex]) {
      return 'done';
    }
    if (actionIds.some((actionId) => results[actionId]?.status === 'failed')) {
      return 'failed';
    }
    return 'ready';
  };

  const setResult = (actionId, status, message) => {
    setWorkflow((current) => ({ ...current, results: { ...current.results, [actionId]: { status, message } } }));
  };

  const invalidateFrom = (actionId) => {
    const step = actionStep[actionId];
    setWorkflow((current) => {
      const keptResults = {};
      for (const [key, value] of Object.entries(current.results)) {
        const sameStepLaterAction = actionStep[key] === step && key === 'verify' && actionId === 'restart';
        if (actionStep[key] < step || (actionStep[key] === step && key !== actionId && !sameStepLaterAction)) {
          keptResults[key] = value;
        }
      }

      const next = { ...current, results: keptResults };
      if (step <= actionStep.generateCsr) {
        Object.assign(next, { csr: '', csrImei: '', csrSubmittedAt: null });
      }
      if (step <= actionStep.verify) {
        Object.assign(next, { mqttsStatusResponse: '', serverCheck: null, mqttsConfirmed: false });
      }
      return next;
    });
  };

  const runAction = async (actionId, task) => {
    if (busyAction) {
      return;
    }

    setBusyAction(actionId);
    invalidateFrom(actionId);

    try {
      const outcome = await task();
      const { ok } = outcome;
      // CMD_UNKNOWN: the firmware on the DTU does not have this command at all (seen 2026-11-23 for
      // every AT+MQS_ command), so retrying cannot help.
      const message = !ok && /CMD_UNKNOWN/i.test(outcome.message)
        ? `${outcome.message} The firmware on this DTU (${deviceInfo.version || 'unknown version'}) does not support this command. Check step 3: it needs firmware with MQTTS (AT+MQS_) support.`
        : outcome.message;
      setResult(actionId, ok ? 'done' : 'failed', message);
      onLog(`${ok ? 'Step OK' : 'Step FAILED'}: ${message}`);
      return ok;
    } catch (error) {
      const message = error?.message || 'Unexpected error while talking to the DTU.';
      setResult(actionId, 'failed', message);
      onLog(`Step FAILED: ${message}`);
      return false;
    } finally {
      setBusyAction(null);
      setProgressNote('');
    }
  };

  const send = (command, timing = commandTiming.quick) => {
    const activeConnection = connectionRef.current;
    if (!activeConnection?.channel) {
      throw new Error('The DTU is not connected. Open the COM port first.');
    }
    // Callers may pass their own onMessage (e.g. a silent one) to keep traffic out of the console.
    return activeConnection.channel.send(command, { onMessage: onLog, ...timing });
  };

  const runCommandAction = (actionId, command, timing, successMessage) => runAction(actionId, async () => {
    const result = await send(command, timing);
    if (!result.ok) {
      return { ok: false, message: result.error };
    }
    const problem = dtuResultProblem(result.response);
    if (problem) {
      return { ok: false, message: problem };
    }
    const reply = result.response.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(-2).join(' | ');
    return { ok: true, message: `${successMessage} DTU replied: ${reply}` };
  });

  // Runs every network check (so the operator sees all results at once); true when all pass.
  // Steps are not locked on it, but the firmware update and downloads need a working network.
  const checkNetwork = async () => {
    const channel = connectionRef.current?.channel;
    if (!channel) {
      return false;
    }

    setBusyAction('network');
    setNetwork({ status: 'running', checks: [] });
    const checks = [];
    try {
      for (const check of buildNetworkChecks(settings)) {
        const attempts = check.attempts || 1;
        let outcome = null;
        for (let attempt = 1; attempt <= attempts; attempt += 1) {
          if (attempt > 1) {
            onLog(`${check.label} failed (${outcome.detail}); retrying in ${check.retryDelayMs / 1000} s (attempt ${attempt} of ${attempts}).`);
            await sleep(check.retryDelayMs);
          }
          const result = await channel.send(check.command, {
            ...commandTiming.quick,
            timeoutMs: check.timeoutMs || commandTiming.quick.timeoutMs,
            onMessage: onLog
          });
          // Judge the DTU's own answer (e.g. "+PING:Timeout") even if a stray error line such as
          // "+ERROR:CMD_LENGTH" followed it.
          outcome = result.ok || hasNetworkAnswer(check.id, result.response)
            ? evaluateNetworkReply(check.id, result.response, settings)
            : { ok: false, detail: result.error };
          if (outcome.ok) {
            break;
          }
        }
        checks.push({ ...check, ...outcome });
        setNetwork({ status: 'running', checks: [...checks] });
      }
    } finally {
      setBusyAction(null);
    }

    const failed = checks.filter((check) => !check.ok);
    setNetwork({ status: 'done', checks });
    if (failed.length) {
      const message = `Network not ready: ${failed.map((check) => `${check.label} – ${check.detail}`).join(' ')}`;
      setResult('network', 'failed', message);
      onLog(message);
      return false;
    }
    setResult('network', 'done', 'Network OK.');
    onLog('Network check passed: SIM, signal, registration, IP and internet are OK.');
    return true;
  };

  const rereadDeviceInfo = async () => {
    if (busyAction) {
      return;
    }

    setBusyAction('reread');
    try {
      const info = await readDeviceInfo();
      if (!info) {
        onLog('Could not read device info. Check the DTU is powered and connected.');
      }
    } finally {
      setBusyAction(null);
    }
  };

  // Firmware update, as on the vendor tool: send AT+DOWNLOAD and expect OK within 15 s (resend if
  // not, up to FIRMWARE_ATTEMPTS times); after OK wait for "Start"; 3 s after Start check the
  // version, repeating until the DTU reports the target version.
  // Sends the firmware picked in the dropdown; on automatic, `version` (what the DTU reports
  // before the update) selects the target and command. `only` (a step index) runs just that step
  // by hand, even when the firmware is already up to date.
  const updateFirmware = (version = deviceInfo.version, { only = null } = {}) => runAction('firmware', async () => {
    const plan = chosenFirmware || firmwarePlan(version, settings);
    const steps = firmwareSteps(plan.command);
    const first = only ?? 0;
    const last = only ?? steps.length - 1;
    onLog(only === null
      ? `Firmware ${version || 'unknown'} → ${plan.target}: ${steps.join('  then  ')}`
      : `Manual firmware step ${only + 1} of ${steps.length} on ${version || 'unknown'}: ${steps[only]}`);
    let currentVersion = version;

    for (let index = first; index <= last; index += 1) {
      const label = steps.length > 1 ? `Step ${index + 1} of ${steps.length}: ` : '';
      const step = steps[index];
      const started = step.toUpperCase().startsWith('AT+DOWNLOAD=')
        ? await sendDownloadStep(step, label)
        : await sendOtherFirmwareStep(step, label);
      if (!started.ok) {
        return started;
      }
      if (index === steps.length - 1) {
        break;
      }

      // Not the last step: once "Start" arrives, reboot the DTU (as on the vendor tool), wait for
      // it to answer again, then send the next step.
      const resume = `pick "${plan.target} (from step ${index + 2})" in the Firmware list and press Update Firmware`;
      if (commands.restart) {
        setProgressNote(`${label}"Start" received. Rebooting the DTU (${commands.restart})…`);
        const reboot = await send(commands.restart);
        // The DTU may reboot before it finishes answering, so only an explicit ERROR counts as failure.
        if (!reboot.ok && !reboot.timedOut) {
          onLog(`Reboot after step ${index + 1} failed: ${reboot.error}`);
        }
      }
      connectionRef.current?.channel.markCommandModeLost();
      setProgressNote(`${label}waiting for the DTU to come back after the reboot (up to 5 min); do not unplug it.`);
      const expectedImei = imei;
      const rebooted = await waitForDevice({
        timeoutMs: 5 * 60 * 1000,
        initialDelayMs: commands.restart ? 10000 : 30000,
        intervalMs: 5000,
        isReady: (info) => !expectedImei || info.imei === expectedImei
      });
      if (rebooted.cancelled) {
        return { ok: false, message: `Firmware update cancelled after step ${index + 1} because the connection was closed. Reconnect, then ${resume}.` };
      }
      if (!rebooted.ready) {
        return { ok: false, message: `The DTU did not answer within 5 minutes of the reboot after step ${index + 1}. Check power and USB, then ${resume}.` };
      }
      currentVersion = rebooted.info.version;
      if (only !== null) {
        return { ok: true, message: `Step ${index + 1} done: the update started, the DTU rebooted and reports ${currentVersion}. Run step ${index + 2} next.` };
      }
      onLog(`DTU rebooted after step ${index + 1}; it now reports ${currentVersion}. Sending step ${index + 2}.`);
    }

    setProgressNote('Update started. Checking the firmware version until it is installed (up to 12 min); do not unplug the DTU.');
    const waited = await waitForDevice({
      timeoutMs: 12 * 60 * 1000,
      initialDelayMs: 3000,
      intervalMs: 15000,
      isReady: (info) => isTargetFirmware(info.version, plan.target)
    });

    if (waited.cancelled) {
      return { ok: false, message: 'Firmware verification cancelled because the connection was closed. Reconnect and use Re-check Version.' };
    }

    if (!waited.ready) {
      return {
        ok: false,
        message: `Version is still ${waited.info?.version || 'unknown'} after 12 minutes. Do not continue: check the DTU's network/OTA access and power, then retry Update Firmware or Re-check Version.`
      };
    }

    return { ok: true, message: `Firmware updated and verified: ${waited.info.version}.` };
  });

  // AT+DOWNLOAD, as on the vendor tool: expect OK within 15 s (resend if not, up to
  // FIRMWARE_ATTEMPTS times), then "Start" when the download begins.
  const sendDownloadStep = async (command, label) => {
    let result = null;
    for (let attempt = 1; attempt <= FIRMWARE_ATTEMPTS; attempt += 1) {
      setProgressNote(
        attempt === 1
          ? `${label}sending the firmware update command; waiting up to 15 s for OK…`
          : `${label}no OK within 15 s. Sending the firmware update command again (attempt ${attempt} of ${FIRMWARE_ATTEMPTS})…`
      );
      result = await send(command, commandTiming.firmwareUpdate);
      // Stop resending once the DTU answered OK or reported an explicit error.
      if (result.ok || !result.timedOut) {
        break;
      }
      onLog(`No OK from the DTU within 15 s for the firmware update (attempt ${attempt} of ${FIRMWARE_ATTEMPTS}).`);
    }
    // The DTU reboots after installing, which drops it back to transparent mode.
    connectionRef.current?.channel.markCommandModeLost();

    // "OK" then "Start" means the update began; an error line in between is only a warning.
    const outcome = firmwareDownloadOutcome(result);
    if (outcome.started && outcome.warning) {
      onLog(`The DTU printed "${outcome.warning}" after OK, but the update started ("Start"), so continuing.`);
    }
    if (!outcome.started && !result.ok) {
      return {
        ok: false,
        message: result.timedOut
          ? `${label}the DTU did not answer OK to the firmware update after ${FIRMWARE_ATTEMPTS} attempts. Check the connection and the DTU's network, then retry.`
          : `${label}${result.error} The download did not start. Check the DTU's mobile data connection (signal and APN), then retry.`
      };
    }
    if (!outcome.started) {
      return {
        ok: false,
        message: `${label}the DTU answered OK but did not report "Start" within 60 s, so the update did not begin. Retry Update Firmware, or use Re-check Version if it is already installing.`
      };
    }
    return { ok: true };
  };

  // Any other firmware command (e.g. AT+MINIFOTA, which answers only "Start" after ~96 s).
  const sendOtherFirmwareStep = async (command, label) => {
    const name = command.split('=')[0];
    const timing = timingForCommand(command);
    setProgressNote(`${label}sending ${name}; waiting up to ${Math.round(timing.timeoutMs / 60000)} min for "Start" (about 1.5 min is normal)…`);
    const result = await send(command, timing);
    connectionRef.current?.channel.markCommandModeLost();
    if (!result.ok) {
      return { ok: false, message: `${label}${result.error || 'the DTU did not accept the command.'} The update did not start; retry Update Firmware.` };
    }
    if (timing.untilLine && !result.reachedLine) {
      return { ok: false, message: `${label}the DTU answered OK to ${name} but did not report "Start", so the update did not begin. Retry Update Firmware.` };
    }
    return { ok: true };
  };

  const generateCsr = (csrImei = imei) => runAction('generateCsr', async () => {
    const result = await send(commands.generateCsr, commandTiming.generateCsr);
    if (!result.ok) {
      return { ok: false, message: result.error };
    }

    const csr = extractCsr(result.response);
    if (!csr) {
      return {
        ok: false,
        message: 'The DTU answered OK but no PEM CSR block (BEGIN CERTIFICATE REQUEST) was found in the response. Check the console output.'
      };
    }

    const reportedImei = csrImeiFromResponse(result.response);
    if (reportedImei && reportedImei !== csrImei) {
      return {
        ok: false,
        message: `The DTU generated the CSR for IMEI ${reportedImei}, but the connected device reports ${csrImei}. Re-read the device info and generate the CSR again.`
      };
    }

    setWorkflow((current) => ({ ...current, csr, csrImei, csrSubmittedAt: null }));
    return { ok: true, message: `CSR generated for IMEI ${csrImei}.` };
  });

  const downloadSignedCertificate = () => runAction('downloadCrt', async () => {
    if (!isValidImei(imei)) {
      return { ok: false, message: 'The connected DTU did not report a valid IMEI, so the certificate URL cannot be built.' };
    }

    // No dependency on step 8 in this session (user's request, 2026-11-26): the CSR may have been
    // generated and signed earlier, so only the IMEI is needed to build the certificate URL.
    const result = await send(commands.downloadCrt(imei), commandTiming.download);
    const problem = result.ok ? dtuResultProblem(result.response) : null;
    if (!result.ok || problem) {
      return { ok: false, message: `${problem || result.error} Confirm IT has published ibg-${imei}.cer for this CSR.` };
    }
    return { ok: true, message: `Signed certificate ibg-${imei}.cer downloaded and accepted by the DTU.` };
  });

  const readCurrentDeviceId = async () => {
    const channel = connectionRef.current?.channel;
    if (!channel) {
      return null;
    }

    setCurrentDeviceId({ status: 'reading', value: '' });
    for (const command of commands.readPublishTopic) {
      // A wrong query form is expected on some firmwares, so do not re-handshake on CMD_FORMAT.
      const result = await channel.send(command, { ...commandTiming.quick, retryOnFormatError: false, onMessage: onLog });
      if (!result.ok && !result.timedOut) {
        continue;
      }

      const topic = parsePublishTopic(result.response);
      const deviceId = parseDeviceIdFromTopic(result.response);
      if (deviceId) {
        setCurrentDeviceId({ status: 'found', value: deviceId });
        // Pre-fill only if the operator has not typed an ID yet.
        setWorkflow((current) => (current.deviceId ? current : { ...current, deviceId }));
        onLog(`Current device ID on the DTU: ${deviceId}`);
        return deviceId;
      }
      if (topic) {
        // The DTU answered, but its topic is not "<device ID>/up" (e.g. factory default "pub_topic").
        setCurrentDeviceId({ status: 'unset', value: '', topic });
        onLog(`This DTU has no device ID configured yet (MQTT topic: ${topic}). Enter the device ID in step 1.`);
        return null;
      }
    }

    setCurrentDeviceId({ status: 'missing', value: '' });
    onLog('The DTU did not report its MQTT topic, so the current device ID is unknown. Enter the device ID in step 1.');
    return null;
  };

  const applyConfiguration = (deviceIdOverride) => runAction('applyConfig', async () => {
    const deviceId = String(deviceIdOverride ?? workflow.deviceId).trim();
    // The configuration changes network settings (APN, sockets), so step 2 must be checked again.
    setNetwork({ status: 'idle', checks: [] });
    const configCommands = buildConfigCommands(deviceId, settings);
    onLog(`Applying device configuration for ${deviceId} (${configCommands.length} commands, hidden from the console)…`);

    for (const [index, { command, display }] of configCommands.entries()) {
      setProgressNote(`Applying configuration ${index + 1}/${configCommands.length}: ${display}`);

      // The DTU sometimes misses a command while busy; resend on silence like the vendor tool does.
      // Traffic is kept out of the console; a failure is still reported with the DTU's reply.
      let result = null;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        result = await send(command, { ...commandTiming.quick, displayCommand: display, onMessage: () => {} });
        if (!result.timedOut || result.response) {
          break;
        }
      }

      if (!result.ok) {
        return {
          ok: false,
          message: `Stopped at command ${index + 1}/${configCommands.length} (${display}): ${result.error} Commands before it were applied; fix the issue and run Apply Configuration again.`
        };
      }
    }

    setCurrentDeviceId({ status: 'found', value: deviceId });
    onLog(`All ${configCommands.length} configuration commands accepted for device ID ${deviceId}. Restarting the DTU to apply them…`);

    // Restart so the DTU runs with the new configuration; steps 2–8 follow after it is back.
    if (commands.restart) {
      setProgressNote(`Configuration saved. Restarting the DTU (${commands.restart})…`);
      const reboot = await send(commands.restart);
      // The DTU may restart before it answers, so only an explicit ERROR counts as a refusal.
      if (!reboot.ok && !reboot.timedOut) {
        return {
          ok: false,
          message: `The configuration was saved, but the DTU refused ${commands.restart}: ${reboot.error} Restart it by hand, then run step 1 again.`
        };
      }
    } else {
      setProgressNote('Configuration saved. Restart (power-cycle) the DTU now; waiting for it to come back…');
    }
    connectionRef.current?.channel.markCommandModeLost();

    setProgressNote('DTU is restarting. Waiting for it to answer again…');
    const expectedImei = imei;
    const waited = await waitForDevice({
      timeoutMs: 3 * 60 * 1000,
      initialDelayMs: 10000,
      intervalMs: 5000,
      isReady: (info) => !expectedImei || info.imei === expectedImei
    });
    if (waited.cancelled) {
      return { ok: false, message: 'The configuration was saved, but waiting for the restart was cancelled because the connection was closed. Reconnect and run step 1 again.' };
    }
    if (!waited.ready) {
      return {
        ok: false,
        message: 'The configuration was saved, but the DTU did not answer within 3 minutes after the restart. Check power and the USB connection, then run step 1 again.'
      };
    }

    return { ok: true, message: `Configuration applied for device ID ${deviceId}, and the DTU restarted (${waited.info.version}).` };
  });

  const restartDevice = () => runAction('restart', async () => {
    const result = await send(commands.restart);
    connectionRef.current?.channel.markCommandModeLost();
    // The DTU may reboot before it finishes answering, so only an explicit ERROR counts as failure.
    if (!result.ok && !result.timedOut) {
      return { ok: false, message: result.error };
    }
    return { ok: true, message: `Restart command ${commands.restart} sent.` };
  });

  const verifyAfterRestart = ({ initialDelayMs = 0 } = {}) => runAction('verify', async () => {
    const expectedImei = workflow.csrImei || imei;
    setWorkflow((current) => ({ ...current, serverCheck: null }));

    if (initialDelayMs > 0) {
      // Give the DTU time to actually go down, so the pre-reboot firmware cannot answer the first check.
      setProgressNote('DTU is restarting...');
      await sleep(initialDelayMs);
    }

    setProgressNote('Waiting for the DTU to answer after restart...');

    const waited = await waitForDevice({
      timeoutMs: 3 * 60 * 1000,
      intervalMs: 5000,
      isReady: (info) => info.imei === expectedImei
    });

    if (waited.cancelled) {
      return { ok: false, message: 'Verification cancelled because the connection was closed.' };
    }

    if (!waited.ready) {
      return {
        ok: false,
        message: `The DTU did not answer with IMEI ${expectedImei} within 3 minutes. Check power and the COM connection, then retry Verify.`
      };
    }

    if (!isFirmwareUpToDate(waited.info.version, settings)) {
      return { ok: false, message: `Firmware after restart is ${waited.info.version}, expected ${firmwarePlan(waited.info.version, settings).target}.` };
    }

    if (commands.mqttsStatus) {
      // Which server (AT+SOCK1A), then whether socket 1A is linked (AT+SOCKLK → +SOCKLK:1A,ON).
      const config = commands.serverConfig ? await send(commands.serverConfig) : null;
      const server = config?.ok ? parseServerConfig(config.response) : null;
      const name = server ? `${server.protocol} · ${server.host}:${server.port}` : 'MQTT server (socket 1A)';
      const status = await send(commands.mqttsStatus, commandTiming.socketStatus);
      const linked = status.ok ? parseSocketLinks(status.response)['1A'] : undefined;
      setWorkflow((current) => ({
        ...current,
        mqttsStatusResponse: status.response,
        serverCheck: { name, connected: linked === true }
      }));
      if (!status.ok) {
        return { ok: false, message: `Server connection could not be checked: ${status.error}` };
      }
      if (linked !== true) {
        return {
          ok: false,
          message: `Server connection failed: ${name}. ${linked === false ? 'The DTU reports socket 1A OFF.' : 'The reply had no +SOCKLK:1A line.'} Check the certificates (steps 6–9) and the DTU's network, then tap Verify Again.`
        };
      }
      return { ok: true, message: `Server connected: ${name}. IMEI ${waited.info.imei}, firmware ${waited.info.version}.` };
    }

    return { ok: true, message: `Identity ${waited.info.imei} and firmware ${waited.info.version} confirmed after restart.` };
  });

  const clearCredential = (actionId) => {
    const [, command, , name] = clearActions.find(([id]) => id === actionId);
    return runCommandAction(actionId, command, commandTiming.quick, `${name} cleared (${command}).`);
  };

  const setMqttMode = () => runCommandAction('mqttMode', commands.setMqttMode, commandTiming.quick, 'MQTT mode set to TWO.');

  const downloadCa = () => runCommandAction('downloadCa', commands.downloadCa, commandTiming.download, 'CA certificate downloaded and accepted by the DTU.');

  const generateKey = () => runCommandAction('generateKey', commands.generateKey, commandTiming.generateKey, 'Device key generated on the DTU.');

  // Runs steps 2-7 in order and stops at the first failure, leaving the failed step visible
  // so the operator can fix it and continue manually. Step 8 (Generate CSR) is always run by
  // hand (user's request, 2026-11-26).
  const runStepsTwoToSeven = async () => {
    if (!connection || isBusy) {
      return;
    }

    setConfirmingAutoRun(false);
    autoStopRef.current = false;
    setWorkflow((current) => ({ ...current, reprovisionConfirmed: true }));
    onLog('Automatic run of steps 2-7 started.');

    const stop = (step, label, reason) => {
      onLog(`Automatic run stopped at step ${step} (${label}): ${reason}`);
      return false;
    };

    try {
      setAutoRun({ step: 2, label: 'Identify device' });
      setBusyAction('reread');
      const info = await readDeviceInfo();
      setBusyAction(null);
      if (!info || !isValidImei(info.imei)) {
        return stop(2, 'Identify device', `the DTU did not report a valid IMEI (${info?.imei || 'none'}).`);
      }

      // Step 1 (device ID and configuration, then restart) is always done by hand first.
      const stages = [
        [2, 'Check network', () => checkNetwork()],
        [3, 'Check firmware', () => {
          const upToDate = chosenFirmware
            ? isTargetFirmware(info.version, chosenFirmware.target)
            : isFirmwareUpToDate(info.version, settings);
          return upToDate ? true : updateFirmware(info.version);
        }],
        [4, 'Clear CA', () => clearCredential('clearCa')],
        [4, 'Clear CRT', () => clearCredential('clearCrt')],
        [4, 'Clear KEY', () => clearCredential('clearKey')],
        [5, 'Set MQTT mode', setMqttMode],
        [6, 'Download CA', downloadCa],
        [7, 'Generate key', generateKey]
      ];

      // Each step starts as soon as the previous one has its complete reply (final OK, plus the
      // DTU's result lines); no fixed delay is added.
      for (const [step, label, task] of stages) {
        if (autoStopRef.current) {
          return stop(step, label, 'stopped by the operator.');
        }

        setAutoRun({ step, label });
        if (!(await task())) {
          return stop(step, label, 'see the step message for details. Fix the issue, then continue manually or run again.');
        }
      }

      onLog('Steps 2-7 completed. Now run step 8 (Generate CSR) by hand, email the CSR to IT, then tick "sent to IT" to continue with step 9.');
      return true;
    } finally {
      setBusyAction(null);
      setAutoRun(null);
    }
  };

  // Step 1 followed by a fresh step 2: re-read the device info and re-check the network.
  const applyConfigurationAndRecheck = async () => {
    if (!(await applyConfiguration())) {
      return false;
    }
    // The device info was re-read while waiting for the restart; now check the network again.
    onLog('DTU is back after the restart. Re-checking step 2 (network)…');
    return checkNetwork();
  };

  // Header "Reboot DTU": restart, wait for the DTU to answer again, then re-check the network.
  // Unlike step 10 it does not reset any step results.
  const rebootDtu = async () => {
    if (busyAction || !commands.restart) {
      return;
    }

    setBusyAction('reboot');
    let back = false;
    try {
      setProgressNote(`Restarting the DTU (${commands.restart})…`);
      const result = await send(commands.restart);
      connectionRef.current?.channel.markCommandModeLost();
      // The DTU may reboot before it finishes answering, so only an explicit ERROR counts as failure.
      if (!result.ok && !result.timedOut) {
        onLog(`Reboot FAILED: ${result.error}`);
        return;
      }

      setProgressNote('DTU is restarting. Waiting for it to answer again…');
      const expectedImei = imei;
      const waited = await waitForDevice({
        timeoutMs: 3 * 60 * 1000,
        initialDelayMs: 10000,
        intervalMs: 5000,
        isReady: (info) => !expectedImei || info.imei === expectedImei
      });
      if (waited.cancelled) {
        onLog('Reboot: waiting for the DTU was cancelled because the connection was closed.');
      } else if (!waited.ready) {
        onLog('Reboot: the DTU did not answer within 3 minutes. Check power and the USB connection.');
      } else {
        onLog(`DTU rebooted and is back (${waited.info.version}). Re-checking the network…`);
        back = true;
      }
    } catch (error) {
      onLog(`Reboot FAILED: ${error?.message || error}`);
    } finally {
      setBusyAction(null);
      setProgressNote('');
    }

    if (back) {
      await checkNetwork();
    }
  };

  const restartAndVerify = async () => {
    if (await restartDevice()) {
      await verifyAfterRestart({ initialDelayMs: 10000 });
    }
  };

  const copyCsr = async () => {
    try {
      await navigator.clipboard.writeText(buildCsrClipboardText({ imei: workflow.csrImei, csr: workflow.csr }));
      onLog(`CSR copied to clipboard with IMEI ${workflow.csrImei}.`);
    } catch (error) {
      onLog('Could not copy the CSR. Select the text and copy it manually.');
    }
  };

  const exportCsr = async () => {
    try {
      await saveTextFile(`ibg-${workflow.csrImei}.csr`, `${workflow.csr}\n`, 'application/pkcs10');
      onLog(`CSR exported as ibg-${workflow.csrImei}.csr`);
    } catch (error) {
      onLog(`Could not export the CSR: ${error?.message || error}`);
    }
  };

  const updateItEmail = (event) => {
    const value = event.target.value;
    setItEmail(value);
    try {
      localStorage.setItem('dtu.itSigningEmail', value);
    } catch (error) {
      // Remembering the address is a convenience only.
    }
  };

  const emailCsrViaGmail = () => {
    const { subject, body } = buildCsrEmail({
      certUrlTemplate: settings.deviceCertUrlTemplate,
      imei: workflow.csrImei,
      csr: workflow.csr,
      module: deviceInfo.module,
      version: deviceInfo.version
    });
    openExternal(buildGmailComposeUrl({ to: itEmail.trim(), subject, body })).catch((error) => onLog(`Could not open Gmail: ${error?.message || error}`));
    onLog(`Gmail draft opened for ${itEmail.trim()} with the CSR for IMEI ${workflow.csrImei}. Send it in Gmail, then tick "sent to IT".`);
  };

  const markCsrSubmitted = (event) => {
    const submittedAt = event.target.checked ? new Date().toISOString() : null;
    setWorkflow((current) => ({ ...current, csrSubmittedAt: submittedAt }));
    if (submittedAt) {
      onLog(`CSR for IMEI ${workflow.csrImei} marked as submitted to IT for signing.`);
    }
  };

  const confirmMqtts = (event) => {
    const confirmed = event.target.checked;
    setWorkflow((current) => ({ ...current, mqttsConfirmed: confirmed }));
    if (confirmed) {
      onLog(`MQTTS connection confirmed by operator for IMEI ${imei}. Workflow complete.`);
    }
  };

  const certificateUrl = isValidImei(imei) ? buildCertificateUrl(imei, settings.deviceCertUrlTemplate) : null;

  const stepStatuses = stepActions.map((actionIds, index) => (index === 0 && !connection ? 'locked' : stepStatus(index, actionIds)));
  const doneCount = stepStatuses.filter((status) => status === 'done').length;
  const attentionIndex = stepStatuses.findIndex((status) => status === 'running' || status === 'failed');
  const activeIndex = attentionIndex >= 0 ? attentionIndex : stepStatuses.findIndex((status) => status === 'ready');

  const stepUi = {
    isOpen: (index) => stepOverrides[index] ?? index === activeIndex,
    toggle: (index) => setStepOverrides((current) => ({ ...current, [index]: !(current[index] ?? index === activeIndex) }))
  };

  // When work moves to another step, follow it instead of keeping old manual expand/collapse choices.
  useEffect(() => {
    setStepOverrides({});
  }, [activeIndex]);

  // Step 10: when Verify finishes, keep its box open so the server result is seen. On success it
  // collapses after 8 s (the header then shows "✓ Server connected · <server>"); on failure it
  // stays open. Declared after the effect above so it wins when both run together.
  const verifyStatus = results.verify?.status;
  useEffect(() => {
    if (verifyStatus !== 'done' && verifyStatus !== 'failed') {
      return undefined;
    }
    setStepOverrides((current) => ({ ...current, 9: true }));
    if (verifyStatus !== 'done') {
      return undefined;
    }
    const timer = setTimeout(() => setStepOverrides((current) => ({ ...current, 9: false })), 8000);
    return () => clearTimeout(timer);
  }, [verifyStatus]);

  return (
    <section className="card workflow-card" aria-label="Configuration workflow">
      <div className="card-head">
        <div>
          <h2>Configuration workflow</h2>
          <span className="muted">
            {isComplete ? `Complete for IMEI ${imei}` : `${doneCount} of ${stepStatuses.length} steps done`}
          </span>
        </div>
        <div className="step-actions">
          {isComplete && <span className="badge ok">Complete</span>}
          <button
            type="button"
            className="secondary small"
            onClick={rebootDtu}
            disabled={!connection || isBusy || !commands.restart}
            title={commands.restart ? `Sends ${commands.restart}, waits for the DTU, then re-checks the network` : 'No restart command set in Settings'}
          >
            {busyAction === 'reboot' ? 'Rebooting…' : 'Reboot DTU'}
          </button>
        </div>
      </div>
      <div className="overall-progress" aria-hidden="true">
        <span style={{ width: `${(doneCount / stepStatuses.length) * 100}%` }} />
      </div>

      {!connection && <div className="empty-state">Connect the DTU to start the workflow.</div>}

      <div className={`auto-run${confirmingAutoRun ? ' confirming' : ''}`}>
        {confirmingAutoRun ? (
          <>
            <div className="auto-run-text">
              <strong>Clear credentials and run steps 2–7?</strong>
              <p>
                Step 4 clears the CA, CRT and KEY on this DTU, which interrupts any existing secure connection.
                Only continue if this DTU is being re-provisioned.
              </p>
            </div>
            <div className="step-actions">
              <button type="button" className="ghost" onClick={() => setConfirmingAutoRun(false)}>Cancel</button>
              <button type="button" className="danger" onClick={runStepsTwoToSeven}>Clear and run</button>
            </div>
          </>
        ) : autoRun ? (
          <>
            <div className="auto-run-text">
              <strong>Automatic run · step {autoRun.step} of 7</strong>
              <p>{autoRun.label}…</p>
              <div className="auto-progress-bar"><span style={{ width: `${((autoRun.step - 1) / 6) * 100}%` }} /></div>
            </div>
            <div className="step-actions">
              <button
                type="button"
                className="ghost"
                onClick={() => {
                  autoStopRef.current = true;
                  onLog('Stop requested: the automatic run will stop after the current step.');
                }}
              >
                Stop after this step
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="auto-run-text">
              <strong>Automatic setup</strong>
              <p>Runs steps 2–7 in one go and stops at the first failure. Step 8 (Generate CSR) is run by hand afterwards.</p>
            </div>
            <div className="step-actions">
              <button type="button" onClick={() => setConfirmingAutoRun(true)} disabled={!connection || isBusy}>
                Run Steps 2–7
              </button>
            </div>
          </>
        )}
      </div>

      {progressNote && <div className="workflow-progress" role="status"><span className="spinner" aria-hidden="true" />{progressNote}</div>}

      <StepUi.Provider value={stepUi}>
      <ol className="workflow-steps">
        <StepCard number={1} title="Device ID and configuration" status={stepStatuses[0]} summary={isDone('applyConfig') ? `Device ID ${workflow.deviceId.trim()} applied` : null}>
          <h4 className="network-title first">Device ID</h4>
          <div className="current-device-id">
            <span>Current on DTU:</span>
            {currentDeviceId.status === 'reading' && <em>reading…</em>}
            {currentDeviceId.status === 'found' && <strong>{currentDeviceId.value}</strong>}
            {currentDeviceId.status === 'missing' && <em>unknown – enter the ID below</em>}
            {currentDeviceId.status === 'unset' && <em>not set yet (topic: {currentDeviceId.topic})</em>}
            {currentDeviceId.status === 'idle' && <em>not read yet</em>}
            <button
              type="button"
              className="secondary link-button"
              onClick={async () => {
                const deviceId = await readCurrentDeviceId();
                if (deviceId) {
                  setWorkflow((current) => ({ ...current, deviceId }));
                }
              }}
              disabled={!connection || isBusy || currentDeviceId.status === 'reading'}
            >
              Read from DTU
            </button>
          </div>
          <label className="field-label" htmlFor="device-id">Device ID (used in MQTT topics) – edit to change</label>
          <input
            id="device-id"
            className="device-id-input"
            type="text"
            value={workflow.deviceId}
            onChange={(event) => setWorkflow((current) => ({ ...current, deviceId: event.target.value }))}
            placeholder="e.g. IBBC12-2000"
            spellCheck={false}
            disabled={isBusy}
          />
          {!workflow.deviceId.trim() && connection && currentDeviceId.status !== 'reading' && (
            <p className="step-note">
              {currentDeviceId.status === 'unset'
                ? 'This DTU has no device ID yet. Enter the device ID (e.g. IBBC12-2000) to continue to the firmware update.'
                : 'Enter the device ID before continuing to the firmware update.'}
            </p>
          )}
          {workflow.deviceId && !isValidDeviceId(workflow.deviceId) && (
            <p className="step-message failed">Use letters, digits, "-" or "_" only (e.g. IBBC12-2000).</p>
          )}
          {isValidDeviceId(workflow.deviceId) && currentDeviceId.status === 'found' && (
            workflow.deviceId.trim() === currentDeviceId.value
              ? <p className="step-detail">Keeping the current device ID {currentDeviceId.value}.</p>
              : <p className="step-warning">Device ID will change from {currentDeviceId.value} to {workflow.deviceId.trim()}.</p>
          )}


          <div className="step-actions">
            <button type="button" onClick={applyConfigurationAndRecheck} disabled={!canRun(0) || !isValidDeviceId(workflow.deviceId)}>
              Apply Configuration &amp; Restart
            </button>
          </div>
          <p className="field-hint">
            Sends the configuration, then restarts the DTU ({commands.restart || 'power-cycle by hand'}) and waits for it to come back.
            Then use Run Steps 2–7, and Generate CSR (step 8) by hand.
          </p>
          {isValidDeviceId(workflow.deviceId) && (
            <details className="config-preview">
              <summary>Preview {buildConfigCommands(workflow.deviceId, settings).length} commands</summary>
              <code className="step-command">
                {buildConfigCommands(workflow.deviceId, settings).map(({ display }) => display).join('\n')}
              </code>
            </details>
          )}
          <ResultMessage result={results.applyConfig} />
        </StepCard>

        <StepCard
          number={2}
          title="Identify and check network"
          status={stepStatuses[1]}
          summary={identityOk ? `IMEI ${imei}${networkOk ? ' · network OK' : ''}` : null}
        >
          <code className="step-command">{commands.deviceInfo}</code>
          {connection && (identityOk
            ? <p className="step-message done">IMEI {imei} validated.</p>
            : <p className="step-message failed">The DTU did not report a valid 15-digit IMEI ({imei || 'none'}). Re-read the device info before continuing.</p>)}

          <h4 className="network-title">Network</h4>
          {network.checks.length > 0 ? (
            <ul className="network-checks">
              {network.checks.map((check) => (
                <li key={check.id} className={check.ok ? 'ok' : 'bad'}>
                  <span className="network-mark" aria-hidden="true">{check.ok ? '✓' : '✗'}</span>
                  <span className="network-label">{check.label}</span>
                  <span className="network-detail">{check.detail}</span>
                  <code className="network-command">{check.command}</code>
                </li>
              ))}
            </ul>
          ) : (
            <p className="step-detail">
              {network.status === 'running' ? 'Checking the network…' : 'The network is checked after connecting, and again after step 1 is applied.'}
            </p>
          )}
          {network.status === 'done' && !networkOk && (
            <p className="step-message failed">Fix the failed check, then run the network check again. The firmware update needs a working network.</p>
          )}
          <div className="step-actions">
            <button type="button" className="secondary" onClick={rereadDeviceInfo} disabled={!connection || isBusy}>
              Re-read Device Info
            </button>
            <button type="button" className="secondary" onClick={checkNetwork} disabled={!connection || isBusy}>
              {network.status === 'running' ? 'Checking…' : 'Check Network'}
            </button>
          </div>
        </StepCard>

        <StepCard number={3} title="Check firmware" status={stepStatuses[2]} summary={deviceInfo.version ? `Firmware ${deviceInfo.version}` : null}>
          <p className="step-detail">
            Target <strong>{firmware.target}</strong> · current <strong>{deviceInfo.version || 'unknown'}</strong>
          </p>
          <label className="field-label" htmlFor="firmware-choice">Firmware</label>
          <select
            id="firmware-choice"
            className="mono firmware-select"
            value={firmwareChoice}
            onChange={(event) => setFirmwareChoice(event.target.value)}
            disabled={isBusy}
          >
            <option value="">Automatic (by current version): {firmwareSteps(firmwarePlan(deviceInfo.version, settings).command).join('  then  ')}</option>
            {firmwareChoices.map((option) => (
              <option key={option.command} value={option.command}>
                {option.target}{option.fromStep > 1 ? ` (from step ${option.fromStep})` : ''} · {firmwareSteps(option.command).join('  then  ')}
              </option>
            ))}
          </select>
          {firmwareOk && <p className="step-message done">Firmware OK.</p>}
          {firmwareOk && (
            <div className="step-actions">
              <button type="button" className="secondary" onClick={() => updateFirmware(deviceInfo.version, { only: null })} disabled={!canRun(2)}>
                Update Again
              </button>
            </div>
          )}
          {firmwareSteps(firmware.command).length > 1 && (
            <div className="step-actions">
              {firmwareSteps(firmware.command).map((step, index) => (
                <button
                  key={step}
                  type="button"
                  className="secondary"
                  title={step}
                  onClick={() => updateFirmware(deviceInfo.version, { only: index })}
                  disabled={!canRun(2)}
                >
                  Run Step {index + 1} only ({step.split('=')[0]})
                </button>
              ))}
            </div>
          )}
          {!firmwareOk && (
            <>
              {firmwareSteps(firmware.command).map((step, index, all) => (
                <code key={step} className="step-command">{all.length > 1 ? `Step ${index + 1}: ` : ''}{step}</code>
              ))}
              <div className="step-actions">
                <button type="button" onClick={() => updateFirmware()} disabled={!canRun(2)}>Update Firmware</button>
                <button type="button" className="secondary" onClick={rereadDeviceInfo} disabled={!connection || isBusy}>
                  Re-check Version
                </button>
              </div>
            </>
          )}
          {!(firmwareOk && results.firmware?.status === 'failed') && <ResultMessage result={results.firmware} />}
        </StepCard>

        <StepCard number={4} title="Clear certificates" status={stepStatuses[3]} summary={stepDone[3] ? 'CA, CRT and KEY cleared' : null}>
          <p className="step-warning">
            Clearing credentials interrupts any existing secure connection. Only continue when this DTU is being re-provisioned.
          </p>
          <label className="step-check">
            <input
              type="checkbox"
              checked={workflow.reprovisionConfirmed}
              disabled={isBusy}
              onChange={(event) => setWorkflow((current) => ({ ...current, reprovisionConfirmed: event.target.checked }))}
            />
            I confirm this DTU is being re-provisioned
          </label>
          <div className="step-actions">
            {clearActions.map(([actionId, command, label]) => (
              <button
                key={actionId}
                type="button"
                className={isDone(actionId) ? 'secondary done' : ''}
                title={command}
                onClick={() => clearCredential(actionId)}
                disabled={!canRun(3) || !workflow.reprovisionConfirmed}
              >
                {isDone(actionId) ? `${label} ✓` : label}
              </button>
            ))}
          </div>
          {['clearCa', 'clearCrt', 'clearKey'].map((actionId) => <ResultMessage key={actionId} result={results[actionId]} />)}
        </StepCard>

        <StepCard number={5} title="Set MQTT mode" status={stepStatuses[4]} summary={stepDone[4] ? 'Mode TWO' : null}>
          <code className="step-command">{commands.setMqttMode}</code>
          <div className="step-actions">
            <button
              type="button"
              onClick={() => runCommandAction('mqttMode', commands.setMqttMode, commandTiming.quick, 'MQTT mode set to TWO.')}
              disabled={!canRun(4)}
            >
              Set MQTT Mode
            </button>
          </div>
          <ResultMessage result={results.mqttMode} />
        </StepCard>

        <StepCard number={6} title="Download CA certificate" status={stepStatuses[5]} summary={stepDone[5] ? 'CA installed' : null}>
          <p className="step-detail">{settings.caCertUrl}</p>
          <code className="step-command">{commands.downloadCa}</code>
          <div className="step-actions">
            <button
              type="button"
              onClick={() => runCommandAction('downloadCa', commands.downloadCa, commandTiming.download, 'CA certificate downloaded and accepted by the DTU.')}
              disabled={!canRun(5)}
            >
              Download CA
            </button>
          </div>
          <ResultMessage result={results.downloadCa} />
        </StepCard>

        <StepCard number={7} title="Generate device key" status={stepStatuses[6]} summary={stepDone[6] ? 'Key generated on the DTU' : null}>
          <code className="step-command">{commands.generateKey}</code>
          <p className="step-detail">The private key is generated and kept on the DTU. It is never displayed, logged or exported.</p>
          <div className="step-actions">
            <button
              type="button"
              onClick={() => runCommandAction('generateKey', commands.generateKey, commandTiming.generateKey, 'Device key generated on the DTU.')}
              disabled={!canRun(6)}
            >
              Generate Key
            </button>
          </div>
          <ResultMessage result={results.generateKey} />
        </StepCard>

        <StepCard number={8} title="Generate CSR" status={stepStatuses[7]} summary={workflow.csrSubmittedAt ? 'CSR sent to IT' : workflow.csr ? 'CSR ready – email it to IT' : null}>
          <code className="step-command">{commands.generateCsr}</code>
          <div className="step-actions">
            <button type="button" onClick={() => generateCsr()} disabled={!canRun(7)}>Generate CSR</button>
          </div>
          <ResultMessage result={results.generateCsr} />
          {workflow.csr && (
            <>
              <textarea className="csr-box" readOnly value={workflow.csr} rows={8} aria-label="Certificate signing request" />
              <div className="step-actions">
                <button type="button" className="secondary" onClick={copyCsr}>Copy CSR</button>
                <button type="button" className="secondary" onClick={exportCsr}>Export CSR</button>
              </div>
              <div className="email-row">
                <label className="field-label" htmlFor="it-email">IT team email</label>
                <div className="email-controls">
                  <input
                    id="it-email"
                    type="text"
                    inputMode="email"
                    value={itEmail}
                    onChange={updateItEmail}
                    placeholder="it-team@company.com"
                    spellCheck={false}
                  />
                  <button type="button" onClick={emailCsrViaGmail} disabled={!isValidEmailList(itEmail)}>
                    Email CSR via Gmail
                  </button>
                </div>
                <p className="step-detail">
                  Opens a Gmail draft with IMEI {workflow.csrImei} and the CSR. Review it and click Send in Gmail.
                </p>
              </div>
              <label className="step-check">
                <input type="checkbox" checked={Boolean(workflow.csrSubmittedAt)} onChange={markCsrSubmitted} disabled={isBusy} />
                CSR and IMEI {workflow.csrImei} sent to IT for signing
                {workflow.csrSubmittedAt && <span className="step-time"> · {new Date(workflow.csrSubmittedAt).toLocaleString()}</span>}
              </label>
            </>
          )}
        </StepCard>

        <StepCard number={9} title="Download signed certificate" status={stepStatuses[8]} summary={stepDone[8] ? `ibg-${imei}.cer installed` : null}>
          <p className="step-detail">{certificateUrl || 'Certificate URL is built from the validated device IMEI.'}</p>
          {certificateUrl && <code className="step-command">{commands.downloadCrt(imei)}</code>}
          <div className="step-actions">
            <button type="button" onClick={downloadSignedCertificate} disabled={!canRun(8)}>Download Certificate</button>
          </div>
          <ResultMessage result={results.downloadCrt} />
        </StepCard>

        <StepCard number={10} title="Restart and verify MQTTS" status={stepStatuses[9]} summary={workflow.serverCheck
            ? `${workflow.serverCheck.connected ? '✓ Server connected' : '✕ Server not connected'} · ${workflow.serverCheck.name}`
            : stepDone[9] ? 'MQTTS confirmed' : null}>
          {commands.restart
            ? <code className="step-command">{commands.restart}</code>
            : (
              <p className="step-warning">
                Restart command not confirmed in the DTU command reference yet. Power-cycle the DTU manually, then click Verify.
              </p>
            )}
          <div className="step-actions">
            <button type="button" onClick={restartAndVerify} disabled={!canRun(9) || !commands.restart}>
              Restart Device
            </button>
            <button type="button" className="secondary" onClick={() => verifyAfterRestart()} disabled={!canRun(9)}>
              Verify Again
            </button>
          </div>
          <ResultMessage result={results.restart} />
          {workflow.serverCheck && (
            <div className={`server-check ${workflow.serverCheck.connected ? 'ok' : 'failed'}`} role="status">
              <strong>{workflow.serverCheck.connected ? '✓ Server connected' : '✕ Server not connected'}</strong>
              <span className="mono">{workflow.serverCheck.name}</span>
            </div>
          )}
          <ResultMessage result={results.verify} />
          {workflow.mqttsStatusResponse && <pre className="step-detail">{workflow.mqttsStatusResponse}</pre>}
          <label className="step-check">
            <input
              type="checkbox"
              checked={workflow.mqttsConfirmed}
              onChange={confirmMqtts}
              disabled={!isDone('verify') || isBusy}
            />
            MQTTS session for IMEI {imei || '—'} confirmed (device status or server connection logs)
          </label>
        </StepCard>
      </ol>
      </StepUi.Provider>
    </section>
  );
}

export default WorkflowPanel;
