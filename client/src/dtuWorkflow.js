export const TARGET_FIRMWARE = 'MWG_V3.1.4.02';
// Vendor OTA server; the DTU expects host:port/path without a scheme (an https:// URL did not work).
export const FIRMWARE_PACKAGE_URL = 'ota.huayuniot.com:6201/Master/D541-N/MWG_V3.1.4.02.pac';
// Version-specific upgrades, one per line: "<current version> <new version> <update command>".
// A DTU on <current version> is sent that command instead of the default one, and a DTU already
// on <new version> counts as up to date. A * matches anything: MWG_V4.2.4* matches MWG_V4.2.4.01,
// and *4.2.5* matches any version containing 4.2.5. Lines starting with # are comments.
// 4.2.5's exact version string is not confirmed yet (4.2.4 reported V4.2.4_MWG), hence *4.2.5*.
// A command may hold several steps separated by "|": each runs after the DTU has rebooted from the
// previous one. MWG_V4.2.3.04 → V4.2.6 is Huayun's two-step path (2026-11-23): a transition app
// via AT+DOWNLOAD, then the kernel via AT+MINIFOTA.
export const DEFAULT_FIRMWARE_UPGRADES = [
  'MWG_V4.2.3.04 *4.2.6* AT+DOWNLOAD=ota.huayuniot.com:6201/Custom/FengJi/CF/A08_MWG_MINIFOTA_TRANSITION_APP_OTA.bin'
    + '|AT+MINIFOTA=http://ota.huayuniot.com:6201/Custom/FengJi/CF/A08_V42304_PROD_to_GCM_KERNEL_MINIFOTA.bin_1'
    + ',http://ota.huayuniot.com:6201/Custom/FengJi/CF/A08_V42304_PROD_to_GCM_KERNEL_MINIFOTA.bin_2',
  'V4.2.4_MWG *4.2.5* AT+DOWNLOAD=ota.huayuniot.com:6201/Custom/FengJi/MWG_V4.2.5.pac'
].join('\n');
export const CERT_SERVER_URL = 'https://ibcontroller.abispro.com:9443';
export const CA_CERT_URL = `${CERT_SERVER_URL}/ca.crt`;
export const DEVICE_CERT_URL_TEMPLATE = `${CERT_SERVER_URL}/ibg-{IMEI}.cer`;

export const MQTT_BROKER_HOST = 'ibcontroller.abispro.com';
export const MQTT_BROKER_PORT = 8884;
export const MQTT_USERNAME = 'mqtt';
// Default only; admins can change it in Settings, where it is stored in the local database.
export const MQTT_PASSWORD = 'MyiBmQtT@20@26';

// Apply Configuration (step 1) commands, one per line, in the vendor tool's order. Placeholders:
// {DEVICE_ID} is the operator-entered device ID, {MQTT_PASSWORD} the configured MQTT password.
// Lines starting with # are comments. AT+HJREG=SAVE persists everything at the end.
export const DEFAULT_CONFIG_COMMANDS = [
  'AT+DEVINFO',
  'AT+VER',
  'AT+HEARTDAT1=HuayunIOT,ASCII',
  'AT+HEARTTM1=60',
  'AT+HEARTMD1=OFF',
  'AT+REGDAT1=HuayunIOT,ASCII',
  'AT+REGTP1=CUS',
  'AT+REGMD1=OFF',
  'AT+SOCK1D=TCPC,192.168.1.168,8013',
  'AT+SOCK1C=TCPC,192.168.1.168,8012',
  'AT+SOCK1B=TCPC,192.168.1.168,8011',
  `AT+SOCK1A=MQTT,${MQTT_BROKER_HOST},${MQTT_BROKER_PORT}`,
  'AT+MQMD1=STD',
  'AT+MQWILL1=0,will_top,0,will_msg,0',
  'AT+MQPUB1=1,{DEVICE_ID}/up,0,0',
  'AT+SOCKEN1D=OFF',
  'AT+SOCKEN1B=OFF',
  'AT+SOCKEN1A=ON',
  'AT+BOOTINFO=Start',
  'AT+MQSUB1=1,{DEVICE_ID}/down,0',
  `AT+MQAUTH1={DEVICE_ID}/up,${MQTT_USERNAME},{MQTT_PASSWORD}`,
  'AT+MQCONF1=4,1,30',
  'AT+MBCMD=010100000002BDCB',
  'AT+MBCFG=OFF,1000,60',
  'AT+SOCKEN1C=OFF',
  'AT+CACHE1=OFF',
  'AT+DTCVT1=RAW,RAW',
  'AT+MODBUS1=OFF',
  'AT+SOCKRTO=1440',
  'AT+EXAT=ALL,NAT@',
  'AT+APN=0,apn,user,pass,0',
  'AT+UARTTL1=120,1360',
  'AT+HTPHD1=Connection: close|Accept: */*',
  'AT+HTPFT1=ON',
  'AT+HTPTO1=6',
  'AT+HTPURL1=/index.html',
  'AT+HTPREQ1=GET',
  'AT+ECHO=OFF',
  'AT+UART1=115200,8,1,NONE,485',
  'AT+JSIO1=OFF,io',
  'AT+JSICCID1=OFF,iccid',
  'AT+JSIMEI1=OFF,imei',
  'AT+JSTM1=OFF,time,UNIX',
  'AT+JSUD1=OFF,key name,string value',
  'AT+JSERR1=OFF',
  'AT+MBJS1=OFF,60',
  'AT+HJREG=[]',
  'AT+HJREG=SAVE'
].join('\n');

// System configuration editable by admins (stored in the local database). Technicians run the
// workflow with whatever is saved here.
export const DEFAULT_SETTINGS = {
  targetFirmware: TARGET_FIRMWARE,
  firmwareUpdateCommand: `AT+DOWNLOAD=${FIRMWARE_PACKAGE_URL}`,
  firmwareUpgrades: DEFAULT_FIRMWARE_UPGRADES,
  caCertUrl: CA_CERT_URL,
  deviceCertUrlTemplate: DEVICE_CERT_URL_TEMPLATE,
  itSigningEmail: '',
  mqttPassword: MQTT_PASSWORD,
  clearCaCommand: 'AT+MQS_CA=CLR',
  clearCrtCommand: 'AT+MQS_CRT=CLR',
  clearKeyCommand: 'AT+MQS_KEY=CLR',
  mqttModeCommand: 'AT+MQS_MODE=TWO',
  generateKeyCommand: 'AT+MQS_GENKEY',
  generateCsrCommand: 'AT+MQS_GENCSR',
  restartCommand: 'AT+REBOOT',
  configCommands: DEFAULT_CONFIG_COMMANDS,
  // Network check (step 2): host the DTU pings, and the weakest acceptable signal (AT+CSQ 0–31).
  pingHost: 'test.huayuniot.com',
  minSignalCsq: 10
};

// Network check (step 2); the firmware update only starts when every check passes.
export function buildNetworkChecks(settings = DEFAULT_SETTINGS) {
  const { pingHost } = { ...DEFAULT_SETTINGS, ...settings };
  return [
    { id: 'sim', label: 'SIM card', command: 'AT+ICCID' },
    { id: 'signal', label: 'Signal strength', command: 'AT+CSQ' },
    { id: 'registration', label: 'Network registration', command: 'AT+CEREG' },
    { id: 'ip', label: 'Data connection (IP)', command: 'AT+IP' },
    // The first ping after a reboot often times out while mobile data comes up, so it is retried.
    { id: 'ping', label: `Internet (ping ${pingHost})`, command: `AT+PING=${pingHost}`, timeoutMs: 20000, attempts: 3, retryDelayMs: 5000 }
  ];
}

const registrationStates = {
  0: 'Not registered',
  1: 'Registered (home network)',
  2: 'Searching for a network',
  3: 'Registration denied',
  4: 'Unknown',
  5: 'Registered (roaming)'
};

// Reads one network check reply, e.g. "+CSQ:28" or "+CEREG:1". Returns { ok, detail }.
export function evaluateNetworkReply(id, responseText = '', settings = DEFAULT_SETTINGS) {
  const text = String(responseText);
  const { minSignalCsq } = { ...DEFAULT_SETTINGS, ...settings };

  switch (id) {
    case 'sim': {
      const match = text.match(/\+ICCID:\s*([0-9A-F]{18,22})/i);
      return match
        ? { ok: true, detail: `ICCID ${match[1]}`, value: match[1] }
        : { ok: false, detail: 'No SIM card detected. Check the SIM is inserted correctly.' };
    }
    case 'signal': {
      const match = text.match(/\+CSQ:\s*(\d+)/);
      if (!match) {
        return { ok: false, detail: 'No signal reading.' };
      }
      const csq = Number(match[1]);
      if (csq === 99 || csq > 31) {
        return { ok: false, detail: 'No signal (CSQ 99). Check the antenna and coverage.' };
      }
      const dbm = -113 + 2 * csq;
      return csq >= Number(minSignalCsq)
        ? { ok: true, detail: `CSQ ${csq} (about ${dbm} dBm)` }
        : { ok: false, detail: `Signal too weak: CSQ ${csq} (about ${dbm} dBm), need at least ${minSignalCsq}. Check the antenna or move the DTU.` };
    }
    case 'registration': {
      const match = text.match(/\+CEREG:\s*([\d,\s]+)/);
      if (!match) {
        return { ok: false, detail: 'No registration status.' };
      }
      // "+CEREG:1" or "+CEREG: <n>,<stat>": the status is the last number.
      const numbers = match[1].split(',').map((value) => value.trim()).filter(Boolean);
      const state = Number(numbers[numbers.length - 1]);
      const label = registrationStates[state] || `Status ${state}`;
      return state === 1 || state === 5
        ? { ok: true, detail: label }
        : { ok: false, detail: `${label}. The DTU is not on the mobile network yet.` };
    }
    case 'ip': {
      const match = text.match(/\+IP:\s*(\d{1,3}(?:\.\d{1,3}){3})/);
      return match && match[1] !== '0.0.0.0'
        ? { ok: true, detail: match[1] }
        : { ok: false, detail: 'No IP address: mobile data is not connected. Check the SIM data plan and APN.' };
    }
    case 'ping': {
      const match = text.match(/\+PING:\s*(-?\d+)/);
      if (match && Number(match[1]) > 0) {
        return { ok: true, detail: `Reply ${match[1]}` };
      }
      return /\+PING:\s*Timeout/i.test(text)
        ? { ok: false, detail: 'Ping timed out: the DTU has an IP address but got no reply from the server. Check signal/APN, or that the SIM allows internet access.' }
        : { ok: false, detail: 'No reply from the internet. The DTU has a connection but cannot reach the server.' };
    }
    default:
      return { ok: false, detail: 'Unknown check.' };
  }
}

// The DTU's own answer to a network check (+ICCID:, +CSQ:, +CEREG:, +IP:, +PING:) is present.
// A stray line such as "+ERROR:CMD_LENGTH" after it does not make the check fail by itself.
export function hasNetworkAnswer(id, responseText = '') {
  const prefixes = { sim: 'ICCID', signal: 'CSQ', registration: 'CEREG', ip: 'IP', ping: 'PING' };
  return Boolean(prefixes[id]) && new RegExp(`\\+${prefixes[id]}:`, 'i').test(String(responseText));
}

// Commands used by the workflow, built from the saved settings.
export function buildDtuCommands(settings = DEFAULT_SETTINGS) {
  const merged = { ...DEFAULT_SETTINGS, ...settings };
  return {
    deviceInfo: 'AT+DEVINFO',
    firmwareUpdate: merged.firmwareUpdateCommand,
    clearCa: merged.clearCaCommand,
    clearCrt: merged.clearCrtCommand,
    clearKey: merged.clearKeyCommand,
    setMqttMode: merged.mqttModeCommand,
    downloadCa: `AT+MQS_DOWNLOAD=CA,${merged.caCertUrl}`,
    generateKey: merged.generateKeyCommand,
    generateCsr: merged.generateCsrCommand,
    downloadCrt: (imei) => `AT+MQS_DOWNLOAD=CRT,${buildCertificateUrl(imei, merged.deviceCertUrlTemplate)}`,
    // Query forms tried in order to read the current publish topic ({deviceId}/up).
    readPublishTopic: ['AT+MQPUB1?', 'AT+MQPUB1'],
    restart: merged.restartCommand || null,
    // Not provided yet: fill in once confirmed from the DTU command reference.
    // +SOCKLK:1A,ON = socket 1A (the MQTT server) is connected (user's vendor log 2026-11-26).
    mqttsStatus: 'AT+SOCKLK',
    serverConfig: 'AT+SOCK1A'
  };
}

export const dtuCommands = buildDtuCommands(DEFAULT_SETTINGS);

const isAtCommand = (value) => /^AT[+\w]/i.test(String(value || '').trim());

// Returns a list of problems with an edited settings object (empty when it can be saved).
export function validateSettings(settings) {
  const merged = { ...DEFAULT_SETTINGS, ...settings };
  const errors = [];

  if (!/^[A-Za-z0-9_.-]+$/.test(merged.targetFirmware.trim())) {
    errors.push('Target firmware must be a version such as MWG_V3.1.4.02.');
  }
  for (const [key, label] of [
    ['firmwareUpdateCommand', 'Firmware update command'],
    ['clearCaCommand', 'Clear CA command'],
    ['clearCrtCommand', 'Clear CRT command'],
    ['clearKeyCommand', 'Clear KEY command'],
    ['mqttModeCommand', 'MQTT mode command'],
    ['generateKeyCommand', 'Generate key command'],
    ['generateCsrCommand', 'Generate CSR command']
  ]) {
    if (!isAtCommand(merged[key])) {
      errors.push(`${label} must be an AT command (starting with "AT").`);
    }
  }
  for (const line of configCommandLines(merged.firmwareUpgrades)) {
    const [from, to, command] = line.split(/\s+/);
    const isVersion = (value) => /^\*?[A-Za-z0-9_.-]+\*?$/.test(value || '');
    const stepsOk = Boolean(command) && firmwareSteps(command).length > 0 && firmwareSteps(command).every(isAtCommand)
      && !/\|\s*\|/.test(command);
    if (!isVersion(from) || !isVersion(to) || !stepsOk || line.split(/\s+/).length !== 3) {
      errors.push(`Firmware upgrade lines must be "<current version> <new version> <AT command>[|<next AT command>…]" (check: ${line}).`);
    }
  }
  if (merged.restartCommand.trim() && !isAtCommand(merged.restartCommand)) {
    errors.push('Restart command must be an AT command, or empty to restart the DTU by hand.');
  }
  if (!/^https?:\/\/\S+$/i.test(merged.caCertUrl.trim())) {
    errors.push('CA certificate URL must start with http:// or https://.');
  }
  if (!/^https?:\/\/\S+$/i.test(merged.deviceCertUrlTemplate.trim()) || !merged.deviceCertUrlTemplate.includes('{IMEI}')) {
    errors.push('Device certificate URL must be an http(s) URL containing {IMEI}.');
  }
  if (merged.itSigningEmail.trim() && !isValidEmailList(merged.itSigningEmail)) {
    errors.push('IT signing email must be a valid address (several can be separated by commas).');
  }

  if (!/^[A-Za-z0-9.-]+$/.test(String(merged.pingHost).trim())) {
    errors.push('Ping host must be a host name such as test.huayuniot.com.');
  }
  const minCsq = String(merged.minSignalCsq).trim() === '' ? NaN : Number(merged.minSignalCsq);
  if (!Number.isInteger(minCsq) || minCsq < 1 || minCsq > 31) {
    errors.push('Minimum signal must be a whole number from 1 to 31 (AT+CSQ scale).');
  }
  if (!merged.mqttPassword || /[,\r\n]/.test(merged.mqttPassword)) {
    errors.push('MQTT password is required and cannot contain commas or line breaks.');
  }

  const configLines = configCommandLines(merged.configCommands);
  if (!configLines.length) {
    errors.push('Configuration commands cannot be empty.');
  }
  const badLine = configLines.find((line) => !isAtCommand(line));
  if (badLine) {
    errors.push(`Every configuration command must start with "AT" (check: ${badLine}).`);
  }

  return errors;
}

// Per-command response timeouts and how long to keep listening after OK for a late failure report.
export const commandTiming = {
  quick: { timeoutMs: 5000 },
  // AT+DOWNLOAD: the DTU answers OK (3.5 s in one vendor log, 5.2 s on 2026-11-06; resent if none
  // within 15 s), then reports "Start" (8–12 s later) when the update begins.
  firmwareUpdate: { timeoutMs: 15000, firstByteTimeoutMs: 15000, untilLine: /^Start$/i, untilTimeoutMs: 60000, liveOutput: true },
  download: { timeoutMs: 2 * 60 * 1000, settleMs: 3000, liveOutput: true },
  // AT+MINIFOTA: no OK, just "Start" ~96 s later (2026-11-23). Stay silent-tolerant for 4 min so
  // the channel does not re-handshake and send it twice.
  minifota: { timeoutMs: 4 * 60 * 1000, firstByteTimeoutMs: 4 * 60 * 1000, untilLine: /^Start$/i, untilTimeoutMs: 4 * 60 * 1000, liveOutput: true },
  // The DTU says RSA-2048 generation "may take ~60s" (15 s observed); allow twice that.
  // On V4.2.6 it answers OK at once, then stays silent while it generates (2026-11-23), so silence
  // is not a reason to re-handshake and send it again (that started a second key generation).
  generateKey: { timeoutMs: 2 * 60 * 1000, firstByteTimeoutMs: 2 * 60 * 1000, retryOnSilence: false, settleMs: 1000, liveOutput: true },
  generateCsr: { timeoutMs: 30000 },
  // Step 10: AT+SOCKLK right after the restart may answer slowly; wait up to 25 s (user, 2026-11-26).
  socketStatus: { timeoutMs: 25000, firstByteTimeoutMs: 25000 }
};

// Timing for a command typed by hand in the console, so long commands are not cut off at 5 s.
export function timingForCommand(command) {
  const text = String(command || '').trim().toUpperCase();
  if (text.startsWith('AT+DOWNLOAD=')) {
    return commandTiming.firmwareUpdate;
  }
  if (text.startsWith('AT+MINIFOTA=')) {
    return commandTiming.minifota;
  }
  if (text.startsWith('AT+MQS_DOWNLOAD=')) {
    return commandTiming.download;
  }
  if (text.startsWith('AT+MQS_GENKEY')) {
    return commandTiming.generateKey;
  }
  if (text.startsWith('AT+MQS_GENCSR')) {
    return commandTiming.generateCsr;
  }
  return commandTiming.quick;
}

export function isValidImei(imei) {
  const value = String(imei || '').trim();
  if (!/^\d{15}$/.test(value)) {
    return false;
  }

  // IMEI check digit uses the Luhn algorithm.
  let sum = 0;
  for (let index = 0; index < 15; index += 1) {
    let digit = Number(value[14 - index]);
    if (index % 2 === 1) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
  }

  return sum % 10 === 0;
}

export function buildCertificateUrl(imei, template = DEVICE_CERT_URL_TEMPLATE) {
  if (!isValidImei(imei)) {
    throw new Error(`Cannot build certificate URL: "${imei}" is not a valid 15-digit IMEI.`);
  }

  return template.split('{IMEI}').join(String(imei).trim());
}

export function isTargetFirmware(version, target = TARGET_FIRMWARE) {
  const tokens = String(version || '').split(/[^A-Za-z0-9_.]+/).map((token) => token.toUpperCase());
  const wanted = String(target || '').toUpperCase();
  const anyStart = wanted.startsWith('*');
  const anyEnd = wanted.length > 1 && wanted.endsWith('*');
  const core = wanted.slice(anyStart ? 1 : 0, anyEnd ? -1 : undefined);
  if (!core) {
    return false;
  }
  return tokens.some((token) => {
    if (anyStart && anyEnd) {
      return token.includes(core);
    }
    if (anyEnd) {
      return token.startsWith(core);
    }
    return anyStart ? token.endsWith(core) : token === core;
  });
}

// Upgrade rules from the saved settings: [{ from, to, command }].
export function parseFirmwareUpgrades(text = '') {
  return configCommandLines(text).map((line) => {
    const [from, to, command] = line.split(/\s+/);
    return { from, to, command };
  });
}

// Which version this DTU should end up on and the command that gets it there, based on the
// version it reports now. Falls back to the default target and command.
export function firmwarePlan(version, settings = DEFAULT_SETTINGS) {
  const merged = { ...DEFAULT_SETTINGS, ...settings };
  const rules = parseFirmwareUpgrades(merged.firmwareUpgrades);
  const rule = rules.find((item) => isTargetFirmware(version, item.from))
    || rules.find((item) => isTargetFirmware(version, item.to));
  return rule
    ? { target: rule.to, command: rule.command }
    : { target: merged.targetFirmware, command: merged.firmwareUpdateCommand };
}

// Server the DTU connects to, from AT+SOCK1A ("+SOCK1A:MQTT,ibcontroller.abispro.com,8884"),
// as { protocol, host, port }, or null.
export function parseServerConfig(responseText = '', socket = '1A') {
  const match = String(responseText).match(new RegExp(`\\+SOCK${socket}:\\s*([^,\\r\\n]+),([^,\\r\\n]+),(\\d+)`, 'i'));
  return match ? { protocol: match[1].trim(), host: match[2].trim(), port: match[3] } : null;
}

// Link state per socket from AT+SOCKLK ("+SOCKLK:1A,ON"), as { '1A': true, '1B': false, … }.
export function parseSocketLinks(responseText = '') {
  const links = {};
  for (const match of String(responseText).matchAll(/\+SOCKLK:\s*(\w+)\s*,\s*(ON|OFF)\b/gi)) {
    links[match[1].toUpperCase()] = match[2].toUpperCase() === 'ON';
  }
  return links;
}

// The AT commands of a firmware update, in order ("AT+A|AT+B" → ["AT+A", "AT+B"]).
export function firmwareSteps(command = '') {
  return String(command).split('|').map((step) => step.trim()).filter(Boolean);
}

// Every firmware the operator can pick in step 3: the default plus each upgrade rule, one entry
// per distinct command, as [{ target, command, fromStep }]. A multi-step rule also gets an entry
// per later step ("from step 2"), to finish an update that stopped after an earlier step.
export function firmwareOptions(settings = DEFAULT_SETTINGS) {
  const merged = { ...DEFAULT_SETTINGS, ...settings };
  const options = [
    { target: merged.targetFirmware, command: merged.firmwareUpdateCommand, fromStep: 1 },
    ...parseFirmwareUpgrades(merged.firmwareUpgrades).flatMap(({ to, command }) => {
      const steps = firmwareSteps(command);
      return steps.map((_, index) => ({ target: to, command: steps.slice(index).join('|'), fromStep: index + 1 }));
    })
  ];
  return options.filter((option, index) => options.findIndex((other) => other.command === option.command) === index);
}

export function isFirmwareUpToDate(version, settings = DEFAULT_SETTINGS) {
  return isTargetFirmware(version, firmwarePlan(version, settings).target);
}

// Problems the DTU reports in its own log lines even when it still ends with OK, e.g.
//   [MQS_DL] result=0 code=200 len=1476     (CA / certificate download)
//   [MQS_GENKEY] result=0                    (key generation)
// Returns a message for the operator, or null when the reported results are fine.
export function dtuResultProblem(responseText = '') {
  const text = String(responseText);

  const download = text.match(/\[MQS_DL\]\s*result=(-?\d+)\s+code=(\d+)/);
  if (download) {
    const [, result, code] = download;
    if (code === '404') {
      return 'The server has no file at that URL (HTTP 404). If this is the signed certificate, IT may not have published it yet.';
    }
    if (result !== '0' || code !== '200') {
      return `The download failed (server answered HTTP ${code}, DTU result ${result}).`;
    }
  }

  const key = text.match(/\[MQS_GENKEY\]\s*result=(-?\d+)/);
  if (key && key[1] !== '0') {
    return `Key generation failed on the DTU (result ${key[1]}).`;
  }

  return null;
}

// Outcome of AT+DOWNLOAD. "OK" followed by "Start" means the update began, even if the DTU also
// printed an error line in between (e.g. "+ERROR:CMD_LENGTH" right after OK, seen 2026-10-26):
// that line is returned as a warning. Without "Start" the reply decides as usual.
export function firmwareDownloadOutcome(result) {
  const errorLines = String(result?.response || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^(\+[A-Z0-9_]+:\s*)?\+?(CM[ES] )?(ERROR|ERR)\b/i.test(line));

  if (result?.reachedLine) {
    return { started: true, warning: errorLines.length ? errorLines.join(', ') : null };
  }
  return { started: false, warning: null };
}

// IMEI the DTU prints with AT+MQS_GENCSR ("[MQS_CSR] IMEI: 864618074138482"), or null.
export function csrImeiFromResponse(responseText = '') {
  const match = String(responseText).match(/\[MQS_CSR\]\s*IMEI:\s*(\d{15})/);
  return match ? match[1] : null;
}

export function extractCsr(responseText = '') {
  const match = String(responseText).match(/-----BEGIN (?:NEW )?CERTIFICATE REQUEST-----[\s\S]*?-----END (?:NEW )?CERTIFICATE REQUEST-----/);
  if (!match) {
    return null;
  }

  return match[0]
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}


// Device ID used in the MQTT topics, e.g. IBBC12-2000. It becomes part of AT parameters and
// topic paths, so commas, slashes and spaces are not allowed.
export function isValidDeviceId(deviceId) {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(String(deviceId || '').trim());
}

// Topic from a publish-topic reply: "+MQPUB1:1,IBBC12-2000/up,0,0" → "IBBC12-2000/up". A DTU that
// was never configured answers with the factory default, e.g. "+MQPUB1:1,pub_topic,0,0".
export function parsePublishTopic(responseText = '') {
  const match = String(responseText).match(/\+MQPUB1:\s*\d+\s*,\s*"?([^,"\r\n]+)"?/);
  return match ? match[1].trim() : null;
}

// Extracts the device ID from a publish-topic reply such as +MQPUB1:1,IBBC12-2000/up,0,0.
export function parseDeviceIdFromTopic(responseText = '') {
  const match = String(responseText).match(/(?:^|[\s,:="])([A-Za-z0-9][A-Za-z0-9_-]{0,63})\/up\b/m);
  return match ? match[1] : null;
}

// Non-empty, non-comment lines of a configuration command list.
export function configCommandLines(text = '') {
  return String(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

// Configuration applied in step 1 (before the network check and firmware update), built from the saved command list.
// `display` masks the MQTT password for the console and the preview.
export function buildConfigCommands(deviceId, settings = DEFAULT_SETTINGS) {
  const id = String(deviceId || '').trim();
  if (!isValidDeviceId(id)) {
    throw new Error(`"${deviceId}" is not a valid device ID. Use letters, digits, "-" or "_" (e.g. IBBC12-2000).`);
  }

  const { configCommands, mqttPassword } = { ...DEFAULT_SETTINGS, ...settings };
  return configCommandLines(configCommands).map((line) => {
    const withId = line.split('{DEVICE_ID}').join(id);
    return {
      command: withId.split('{MQTT_PASSWORD}').join(mqttPassword),
      display: withId.split('{MQTT_PASSWORD}').join('********')
    };
  });
}
// Default recipient for CSR signing requests; the operator can change it in the UI.
export const IT_SIGNING_EMAIL = '';

export function isValidEmailList(value) {
  const addresses = String(value || '').split(/[,;]/).map((address) => address.trim()).filter(Boolean);
  return addresses.length > 0 && addresses.every((address) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address));
}

export function buildCsrEmail({ imei, csr, module = '', version = '', certUrlTemplate = DEVICE_CERT_URL_TEMPLATE }) {
  const subject = `CSR signing request - DTU IMEI ${imei}`;
  const body = [
    'Hello IT team,',
    '',
    'Please sign the certificate signing request (CSR) below for this DTU.',
    '',
    `IMEI: ${imei}`,
    module ? `Module: ${module}` : null,
    version ? `Firmware: ${version}` : null,
    `Certificate file name: ibg-${imei}.cer`,
    `Publish location: ${buildCertificateUrl(imei, certUrlTemplate)}`,
    '',
    'The private key was generated on the DTU and has not left the device.',
    '',
    csr,
    '',
    'Thank you.'
  ].filter((line) => line !== null).join('\n');

  return { subject, body };
}

// Text placed on the clipboard by Copy CSR: the IMEI line first, then the PEM block.
export function buildCsrClipboardText({ imei, csr }) {
  return `IMEI: ${imei}\n${csr}`;
}

// Opens Gmail's compose window pre-filled; the operator reviews and sends from their own account.
export function buildGmailComposeUrl({ to, subject, body }) {
  const params = new URLSearchParams({ view: 'cm', fs: '1', to, su: subject, body });
  return `https://mail.google.com/mail/?${params.toString()}`;
}

// The private key must never leave the DTU, so strip any key material before it is logged or stored.
export function redactSecrets(text = '') {
  return String(text).replace(
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    '[private key redacted]'
  );
}
