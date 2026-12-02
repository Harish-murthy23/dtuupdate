import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildCertificateUrl,
  buildConfigCommands,
  buildCsrClipboardText,
  buildCsrEmail,
  buildGmailComposeUrl,
  dtuCommands,
  isValidDeviceId,
  isValidEmailList,
  parseDeviceIdFromTopic,
  extractCsr,
  firmwareOptions,
  firmwareSteps,
  firmwarePlan,
  isFirmwareUpToDate,
  isTargetFirmware,
  isValidImei,
  redactSecrets,
  timingForCommand,
  validateSettings
} from './dtuWorkflow.js';
import { createAtChannel, hasFinalResult, isErrorResponse, runDtuStartupCommands } from './serial.js';

test('validates IMEIs with the Luhn check digit', () => {
  assert.equal(isValidImei('864618073222261'), true);
  assert.equal(isValidImei('864618073325049'), true);
  assert.equal(isValidImei('864618073222262'), false);
  assert.equal(isValidImei('86461807322226'), false);
  assert.equal(isValidImei(''), false);
});

test('builds the IMEI-specific certificate URL and download command', () => {
  assert.equal(buildCertificateUrl('864618073222261'), 'https://ibcontroller.abispro.com:9443/ibg-864618073222261.cer');
  assert.equal(
    dtuCommands.downloadCrt('864618073222261'),
    'AT+MQS_DOWNLOAD=CRT,https://ibcontroller.abispro.com:9443/ibg-864618073222261.cer'
  );
  assert.throws(() => buildCertificateUrl('12345'), /not a valid 15-digit IMEI/);
});

test('matches the target firmware exactly, not as a prefix', () => {
  assert.equal(isTargetFirmware('MWG_V3.1.4.02'), true);
  assert.equal(isTargetFirmware('D541-N/MWG_V3.1.4.02'), true);
  assert.equal(isTargetFirmware('MWG_V3.1.3.01'), false);
  assert.equal(isTargetFirmware('MWG_V3.1.4.021'), false);
  assert.equal(isTargetFirmware(''), false);
});

const TRANSITION = 'AT+DOWNLOAD=ota.huayuniot.com:6201/Custom/FengJi/CF/A08_MWG_MINIFOTA_TRANSITION_APP_OTA.bin';
const MINIFOTA = 'AT+MINIFOTA=http://ota.huayuniot.com:6201/Custom/FengJi/CF/A08_V42304_PROD_to_GCM_KERNEL_MINIFOTA.bin_1'
  + ',http://ota.huayuniot.com:6201/Custom/FengJi/CF/A08_V42304_PROD_to_GCM_KERNEL_MINIFOTA.bin_2';
const V425 = 'AT+DOWNLOAD=ota.huayuniot.com:6201/Custom/FengJi/MWG_V4.2.5.pac';

test('MWG_V4.2.3.04 goes to 4.2.6 in two steps; V4.2.4_MWG goes to 4.2.5', () => {
  const plan = firmwarePlan('MWG_V4.2.3.04');
  assert.equal(plan.target, '*4.2.6*');
  assert.deepEqual(firmwareSteps(plan.command), [TRANSITION, MINIFOTA]);
  assert.equal(isFirmwareUpToDate('MWG_V4.2.3.04'), false);
  assert.equal(isFirmwareUpToDate('V4.2.6'), true);

  // A DTU already on 4.2.4 is upgraded too, never offered the default 3.x firmware.
  assert.deepEqual(firmwarePlan('V4.2.4_MWG'), { target: '*4.2.5*', command: V425 });
  assert.equal(isFirmwareUpToDate('V4.2.4_MWG'), false);
  for (const version of ['MWG_V4.2.5', 'V4.2.5_MWG', 'MWG_V4.2.5.01']) {
    assert.equal(isFirmwareUpToDate(version), true, version);
  }
  // * matches any start or end.
  assert.equal(isTargetFirmware('MWG_V4.2.4.01', 'MWG_V4.2.4*'), true);
  assert.equal(isTargetFirmware('MWG_V4.2.40.1', 'MWG_V4.2.4.*'), false);
  assert.equal(isTargetFirmware('V4.2.4_MWG', '*4.2.5*'), false);
  assert.equal(isTargetFirmware('anything', '*'), false);
  // Any other version keeps the default target and command.
  assert.deepEqual(firmwarePlan('MWG_V3.1.3.01'), {
    target: 'MWG_V3.1.4.02',
    command: 'AT+DOWNLOAD=ota.huayuniot.com:6201/Master/D541-N/MWG_V3.1.4.02.pac'
  });
  assert.equal(isFirmwareUpToDate('MWG_V3.1.4.02'), true);
  assert.deepEqual(firmwareSteps(' AT+A | AT+B '), ['AT+A', 'AT+B']);
  assert.equal(timingForCommand(MINIFOTA).timeoutMs, 4 * 60 * 1000);
});

test('the step 3 dropdown lists every firmware command once, plus "from step 2" for multi-step rules', () => {
  assert.deepEqual(firmwareOptions(), [
    { target: 'MWG_V3.1.4.02', command: 'AT+DOWNLOAD=ota.huayuniot.com:6201/Master/D541-N/MWG_V3.1.4.02.pac', fromStep: 1 },
    { target: '*4.2.6*', command: `${TRANSITION}|${MINIFOTA}`, fromStep: 1 },
    { target: '*4.2.6*', command: MINIFOTA, fromStep: 2 },
    { target: '*4.2.5*', command: V425, fromStep: 1 }
  ]);
  const extra = 'MWG_V4.2.5 MWG_V4.2.6 AT+DOWNLOAD=example.com:1/MWG_V4.2.6.pac';
  assert.equal(firmwareOptions({ firmwareUpgrades: extra }).length, 2);
  assert.equal(firmwareOptions({ firmwareUpgrades: extra })[1].target, 'MWG_V4.2.6');
});

test('rejects malformed firmware upgrade lines', () => {
  assert.deepEqual(validateSettings({}), []);
  assert.match(validateSettings({ firmwareUpgrades: 'MWG_V4.2.3.04 AT+DOWNLOAD=x' }).join(), /Firmware upgrade lines/);
  assert.deepEqual(validateSettings({ firmwareUpgrades: '# none yet' }), []);
  assert.match(validateSettings({ firmwareUpgrades: 'A B AT+X||AT+Y' }).join(), /Firmware upgrade lines/);
  assert.match(validateSettings({ firmwareUpgrades: 'A B AT+X|hello' }).join(), /Firmware upgrade lines/);
});

test('extracts the PEM CSR from a DTU response', () => {
  const response = 'AT+MQS_GENCSR\r\n-----BEGIN CERTIFICATE REQUEST-----\r\nMIIBabc\r\nOK+def/\r\n-----END CERTIFICATE REQUEST-----\r\nOK';
  assert.equal(extractCsr(response), '-----BEGIN CERTIFICATE REQUEST-----\nMIIBabc\nOK+def/\n-----END CERTIFICATE REQUEST-----');
  assert.equal(extractCsr('OK'), null);
});

test('builds a Gmail draft with the IMEI and CSR for the IT team', () => {
  const csr = '-----BEGIN CERTIFICATE REQUEST-----\nMIIB+abc/=\n-----END CERTIFICATE REQUEST-----';
  const { subject, body } = buildCsrEmail({ imei: '864618073325049', csr, module: 'HY-D541', version: 'MWG_V3.1.4.02' });

  assert.equal(subject, 'CSR signing request - DTU IMEI 864618073325049');
  assert.match(body, /IMEI: 864618073325049/);
  assert.match(body, /ibg-864618073325049\.cer/);
  assert.ok(body.includes(csr));

  const url = new URL(buildGmailComposeUrl({ to: 'it@example.com', subject, body }));
  assert.equal(url.origin, 'https://mail.google.com');
  assert.equal(url.searchParams.get('to'), 'it@example.com');
  assert.equal(url.searchParams.get('su'), subject);
  assert.equal(url.searchParams.get('body'), body);
});

test('builds the device configuration with the operator-entered device ID', () => {
  const commands = buildConfigCommands('IBBC12-2000');
  const sent = commands.map(({ command }) => command);

  assert.equal(sent[0], 'AT+DEVINFO');
  assert.equal(sent.at(-1), 'AT+HJREG=SAVE');
  assert.ok(sent.includes('AT+MQPUB1=1,IBBC12-2000/up,0,0'));
  assert.ok(sent.includes('AT+MQSUB1=1,IBBC12-2000/down,0'));
  assert.ok(sent.includes('AT+MQAUTH1=IBBC12-2000/up,mqtt,MyiBmQtT@20@26'));
  assert.ok(sent.includes('AT+SOCK1A=MQTT,ibcontroller.abispro.com,8884'));
  assert.equal(new Set(sent).size, sent.length);

  // Only the device ID changes between devices.
  const other = buildConfigCommands('IBBC12-2001').map(({ command }) => command);
  const differing = sent.filter((command, index) => command !== other[index]);
  assert.equal(differing.length, 3);
  assert.ok(differing.every((command) => command.includes('IBBC12-2000')));
});

test('masks the MQTT password in the displayed configuration commands', () => {
  const displays = buildConfigCommands('IBBC12-2000').map(({ display }) => display);
  assert.ok(displays.every((display) => !display.includes('MyiBmQtT')));
  assert.ok(displays.includes('AT+MQAUTH1=IBBC12-2000/up,mqtt,********'));
});

test('reads the current device ID from a publish-topic reply', () => {
  assert.equal(parseDeviceIdFromTopic('+MQPUB1:1,IBBC12-2000/up,0,0\r\nOK'), 'IBBC12-2000');
  assert.equal(parseDeviceIdFromTopic('+MQPUB1: 1,"IBBC12-2000/up",0,0'), 'IBBC12-2000');
  assert.equal(parseDeviceIdFromTopic('IBBC12-2000/up'), 'IBBC12-2000');
  assert.equal(parseDeviceIdFromTopic('+MQPUB1:1,IBBC12-2000/upload,0,0'), null);
  assert.equal(parseDeviceIdFromTopic('OK'), null);
});

test('rejects device IDs that would break AT parameters or topics', () => {
  assert.equal(isValidDeviceId('IBBC12-2000'), true);
  assert.equal(isValidDeviceId('IBBC12,2000'), false);
  assert.equal(isValidDeviceId('IBBC12/2000'), false);
  assert.equal(isValidDeviceId('IBBC 2000'), false);
  assert.equal(isValidDeviceId(''), false);
  assert.throws(() => buildConfigCommands('bad,id'), /not a valid device ID/);
});

test('never logs the real command when a masked display command is given', async () => {
  const device = createScriptedDevice({ 'AT+MQAUTH1=X/up,mqtt,SECRETPW': ['AT+MQAUTH1=X/up,mqtt,SECRETPW\r\nOK\r\n'] });
  const channel = createAtChannel(device.port, device.reader);
  const messages = [];

  const result = await channel.send('AT+MQAUTH1=X/up,mqtt,SECRETPW', {
    timeoutMs: 1000,
    displayCommand: 'AT+MQAUTH1=X/up,mqtt,********',
    onMessage: (message) => messages.push(message)
  });

  assert.equal(result.ok, true);
  assert.ok(messages.every((message) => !message.includes('SECRETPW')));
  assert.doesNotMatch(result.response, /SECRETPW/);
});

test('downloads firmware from the vendor OTA server', () => {
  assert.equal(dtuCommands.firmwareUpdate, 'AT+DOWNLOAD=ota.huayuniot.com:6201/Master/D541-N/MWG_V3.1.4.02.pac');
});

test('gives long-running commands typed in the console enough time', () => {
  // Firmware download: OK within 15 s, then the console keeps listening for "Start".
  assert.equal(timingForCommand('AT+DOWNLOAD=ota.huayuniot.com:6201/Master/D541-N/MWG_V3.1.4.02.pac').untilTimeoutMs, 60000);
  assert.equal(timingForCommand('at+download=x').timeoutMs, 15000);
  assert.equal(timingForCommand('AT+MQS_DOWNLOAD=CA,https://x/ca.crt').timeoutMs, 2 * 60 * 1000);
  assert.equal(timingForCommand('AT+VER').timeoutMs, 5000);
});

test('logs reply lines live while a long command is still running', async () => {
  const device = createScriptedDevice({
    'AT+DOWNLOAD=x': ['+DOWNLOAD: 10%\r\n', '+DOWNLOAD: 100%\r\n', 'OK\r\n']
  });
  const channel = createAtChannel(device.port, device.reader);
  const messages = [];

  // Replies arrive 20/40/60 ms after the write; check at 30 ms, after the first line only.
  const pending = channel.send('AT+DOWNLOAD=x', { timeoutMs: 2000, drainMs: 0, liveOutput: true, onMessage: (message) => messages.push(message) });
  await new Promise((resolve) => setTimeout(resolve, 30));
  const seenBeforeDone = messages.some((message) => message.includes('+DOWNLOAD: 10%'));
  const result = await pending;

  assert.equal(seenBeforeDone, true, 'first progress line is logged before the command finishes');
  assert.equal(result.ok, true);
  const rxLines = messages.filter((message) => message.startsWith('RX[')).join('\n');
  assert.equal((rxLines.match(/\+DOWNLOAD: 10%/g) || []).length, 1, 'each line is logged once');
  assert.match(rxLines, /OK/);
});

test('shows output the DTU sends between commands', async () => {
  const device = createScriptedDevice({});
  const channel = createAtChannel(device.port, device.reader);
  const messages = [];
  const stop = channel.startIdleMonitor((message) => messages.push(message), 20);

  device.emit('+DOWNLOAD: 50%\r\n');
  await new Promise((resolve) => setTimeout(resolve, 300));
  stop();

  assert.ok(messages.some((message) => message.startsWith('RX unsolicited[') && message.includes('+DOWNLOAD: 50%')));
});

test('re-enters command mode when the DTU is silent, then gets OK and the later Start line', async () => {
  const written = [];
  const queue = [];
  let waiting = null;
  let commandMode = false;
  const push = (chunk) => {
    if (waiting) {
      waiting({ value: chunk, done: false });
      waiting = null;
    } else {
      queue.push(chunk);
    }
  };
  const later = (ms, chunk) => setTimeout(() => push(chunk), ms);

  // Like the real DTU: silent outside command mode; AT+DOWNLOAD answers OK, then "Start" later.
  const port = {
    writable: {
      getWriter() {
        return {
          write: async (bytes) => {
            const text = new TextDecoder().decode(bytes);
            written.push(text);
            if (text === '+++') {
              later(5, 'a');
            } else if (text === 'a') {
              commandMode = true;
              later(5, '+ok');
            } else if (commandMode && text.startsWith('AT+DOWNLOAD=')) {
              later(30, '\r\nOK\r\n');
              later(120, '\r\nStart\r\n');
            }
          },
          releaseLock() {}
        };
      }
    }
  };
  const reader = {
    read: () => (queue.length ? Promise.resolve({ value: queue.shift(), done: false }) : new Promise((resolve) => { waiting = resolve; }))
  };

  const channel = createAtChannel(port, reader);
  const messages = [];
  const onMessage = (message) => messages.push(message);
  const command = 'AT+DOWNLOAD=ota.huayuniot.com:6201/Master/D541-N/MWG_V3.1.4.02.pac';

  const result = await channel.send(command, { timeoutMs: 5000, firstByteTimeoutMs: 100, drainMs: 0, liveOutput: true, onMessage });
  const stop = channel.startIdleMonitor(onMessage, 20);
  await new Promise((resolve) => setTimeout(resolve, 250));
  stop();

  assert.equal(result.ok, true);
  assert.deepEqual(written, [`${command}\r\n`, '+++', 'a', `${command}\r\n`]);
  assert.ok(messages.some((message) => /left AT command mode/.test(message)));
  assert.ok(messages.some((message) => message.startsWith('RX unsolicited[') && message.includes('Start')));
});

test('stops waiting early when the DTU sends nothing at all', async () => {
  const device = createScriptedDevice({});
  const channel = createAtChannel(device.port, device.reader);
  const started = Date.now();

  const result = await channel.send('AT+DOWNLOAD=x', { timeoutMs: 60000, firstByteTimeoutMs: 100, drainMs: 0, retryOnSilence: false });

  assert.equal(result.timedOut, true);
  assert.ok(Date.now() - started < 1000, 'gave up after the first-byte window, not the full timeout');
  assert.match(result.error, /No response/);
});

test('puts the IMEI line before the CSR when copying', () => {
  const csr = '-----BEGIN CERTIFICATE REQUEST-----\nMIIBabc\n-----END CERTIFICATE REQUEST-----';
  assert.equal(
    buildCsrClipboardText({ imei: '864618073325049', csr }),
    `IMEI: 864618073325049\n${csr}`
  );
});

test('validates IT recipient addresses', () => {
  assert.equal(isValidEmailList('it@example.com'), true);
  assert.equal(isValidEmailList('it@example.com, pki@example.com'), true);
  assert.equal(isValidEmailList('it@example'), false);
  assert.equal(isValidEmailList(''), false);
});

test('redacts private key material', () => {
  const text = 'start\n-----BEGIN EC PRIVATE KEY-----\nSECRET\n-----END EC PRIVATE KEY-----\nOK';
  assert.equal(redactSecrets(text), 'start\n[private key redacted]\nOK');
  assert.equal(redactSecrets('-----BEGIN PRIVATE KEY-----\nTRUNCATED'), '[private key redacted]');
});

// Port + reader pair that answers each written command with scripted chunks.
function createScriptedDevice(script) {
  const queue = [];
  let waiting = null;
  const push = (chunk) => {
    if (waiting) {
      waiting({ value: chunk, done: false });
      waiting = null;
    } else {
      queue.push(chunk);
    }
  };

  const port = {
    writable: {
      getWriter() {
        return {
          write: async (bytes) => {
            const command = new TextDecoder().decode(bytes).trim();
            (script[command] || []).forEach((chunk, index) => setTimeout(() => push(chunk), 20 * (index + 1)));
          },
          releaseLock() {}
        };
      }
    }
  };

  const reader = {
    read: () => (queue.length ? Promise.resolve({ value: queue.shift(), done: false }) : new Promise((resolve) => { waiting = resolve; }))
  };

  return { port, reader, emit: push };
}

test('does not stop reading a CSR early when the base64 contains OK or ERROR fragments', async () => {
  const device = createScriptedDevice({
    'AT+MQS_GENCSR': ['-----BEGIN CERTIFICATE REQUEST-----\r\nAB+OK/ERRORcd\r\n', 'EF==\r\n-----END CERTIFICATE REQUEST-----\r\n', 'OK\r\n']
  });
  const channel = createAtChannel(device.port, device.reader);

  const result = await channel.send('AT+MQS_GENCSR', { timeoutMs: 1000 });

  assert.equal(result.ok, true);
  assert.match(extractCsr(result.response), /EF==/);
});

test('never returns or logs private key material', async () => {
  const device = createScriptedDevice({
    'AT+MQS_GENKEY': ['-----BEGIN PRIVATE KEY-----\r\nSECRET\r\n-----END PRIVATE KEY-----\r\nOK\r\n']
  });
  const channel = createAtChannel(device.port, device.reader);
  const messages = [];

  const result = await channel.send('AT+MQS_GENKEY', { timeoutMs: 1000, onMessage: (message) => messages.push(message) });

  assert.equal(result.ok, true);
  assert.doesNotMatch(result.response, /SECRET/);
  assert.ok(messages.every((message) => !message.includes('SECRET')));
});

test('treats a failure reported shortly after OK as a failed command', async () => {
  const device = createScriptedDevice({
    'AT+MQS_DOWNLOAD=CA,x': ['OK\r\n', '+MQS_DOWNLOAD: FAIL\r\n']
  });
  const channel = createAtChannel(device.port, device.reader);

  const result = await channel.send('AT+MQS_DOWNLOAD=CA,x', { timeoutMs: 1000, settleMs: 300 });

  assert.equal(result.ok, false);
  assert.match(result.error, /FAIL/);
});

test('reports a timeout when the DTU never answers OK or ERROR', async () => {
  const device = createScriptedDevice({ 'AT+MQS_MODE=TWO': ['+MQS_MODE: busy\r\n'] });
  const channel = createAtChannel(device.port, device.reader);

  const result = await channel.send('AT+MQS_MODE=TWO', { timeoutMs: 300 });

  assert.equal(result.ok, false);
  assert.equal(result.timedOut, true);
  assert.match(result.error, /No OK\/ERROR/);
});

test('recognises prefixed OK and ERROR result lines', () => {
  assert.equal(hasFinalResult('+MQS_CA: OK'), true);
  assert.equal(hasFinalResult('+OK'), true);
  assert.equal(hasFinalResult('+MQS_CA:SUCCESS'), true);
  assert.equal(isErrorResponse('+ERROR:CMD_FORMAT'), true);
  assert.equal(isErrorResponse('+CME ERROR: 3'), true);
  assert.equal(isErrorResponse('+MQS_CA: ERROR'), true);
  assert.equal(isErrorResponse('+ERR=-1'), true);
  assert.equal(hasFinalResult('+ok'), true);
  assert.equal(hasFinalResult('+ok=HY-D541'), true);
  assert.equal(hasFinalResult('MIIBab+OK/ERRORcd'), false);
});

test('resends a command with the other line ending when the DTU answers CMD_FORMAT', async () => {
  const written = [];
  const queue = [];
  let waiting = null;
  const push = (chunk) => {
    if (waiting) {
      waiting({ value: chunk, done: false });
      waiting = null;
    } else {
      queue.push(chunk);
    }
  };
  // DTU that only accepts a CR terminator, like a parser that leaves a stray LF in its buffer.
  const port = {
    writable: {
      getWriter() {
        return {
          write: async (bytes) => {
            const text = new TextDecoder().decode(bytes);
            written.push(text);
            setTimeout(() => push(text === 'AT+MQS_CA=CLR\r' ? 'OK\r\n' : '+ERROR:CMD_FORMAT\r\n'), 10);
          },
          releaseLock() {}
        };
      }
    }
  };
  const reader = {
    read: () => (queue.length ? Promise.resolve({ value: queue.shift(), done: false }) : new Promise((resolve) => { waiting = resolve; }))
  };
  const channel = createAtChannel(port, reader);

  const result = await channel.send('AT+MQS_CA=CLR', { lineEnding: '\r\n', timeoutMs: 500 });

  assert.equal(result.ok, true);
  assert.equal(written[0], 'AT+MQS_CA=CLR\r\n');
  assert.equal(written.at(-1), 'AT+MQS_CA=CLR\r');
});

// DTU in transparent mode until the "+++" -> "a" -> "a" -> "+ok" handshake, like the real device.
function createModeDtu() {
  const written = [];
  const queue = [];
  let waiting = null;
  let state = 'transparent';
  const push = (chunk) => {
    if (waiting) {
      waiting({ value: chunk, done: false });
      waiting = null;
    } else {
      queue.push(chunk);
    }
  };
  const reply = (chunk) => setTimeout(() => push(chunk), 10);

  const port = {
    writable: {
      getWriter() {
        return {
          write: async (bytes) => {
            const text = new TextDecoder().decode(bytes);
            written.push(text);
            if (text === '+++') {
              state = 'escape';
              reply('a');
            } else if (text === 'a' && state === 'escape') {
              state = 'command';
              reply('+ok');
            } else if (state !== 'command') {
              reply('+ERROR:CMD_FORMAT\r\n');
            } else if (text.startsWith('AT+DEVINFO')) {
              reply('+MODULE:HY-D541\r\n+VERSION:MWG_V3.1.4.02\r\n+IMEI:864618073325049\r\nOK\r\n');
            } else {
              reply('OK\r\n');
            }
          },
          releaseLock() {}
        };
      }
    }
  };
  const reader = {
    read: () => (queue.length ? Promise.resolve({ value: queue.shift(), done: false }) : new Promise((resolve) => { waiting = resolve; }))
  };

  return { port, reader, written };
}

test('enters command mode with the +++ / a / +ok handshake', async () => {
  const dtu = createModeDtu();
  const channel = createAtChannel(dtu.port, dtu.reader);
  const messages = [];

  const result = await channel.enterCommandMode({ onMessage: (message) => messages.push(message), guardMs: 20 });

  assert.equal(result.ok, true);
  assert.equal(channel.commandMode, true);
  assert.deepEqual(dtu.written, ['+++', 'a']);
  assert.ok(messages.some((message) => message.endsWith('\n+ok')));
});

test('re-enters command mode and retries when a command gets CMD_FORMAT', async () => {
  const dtu = createModeDtu();
  const channel = createAtChannel(dtu.port, dtu.reader);

  const result = await channel.send('AT+MQS_CA=CLR', { lineEnding: '\r\n', timeoutMs: 500 });

  assert.equal(result.ok, true);
  assert.deepEqual(dtu.written, ['AT+MQS_CA=CLR\r\n', '+++', 'a', 'AT+MQS_CA=CLR\r\n']);
});

test('reads device info after the handshake on connect', async () => {
  const dtu = createModeDtu();

  const result = await runDtuStartupCommands(dtu.port, dtu.reader, () => {}, { handshake: true, responseTimeoutMs: 500 });

  assert.equal(result.success, true);
  assert.equal(result.info.imei, '864618073325049');
  assert.deepEqual(dtu.written.slice(0, 2), ['+++', 'a']);
});

test('runs queued commands one at a time without mixing their replies', async () => {
  const device = createScriptedDevice({
    'AT+MQS_CA=CLR': ['+MQS_CA: CLEARED\r\n', 'OK\r\n'],
    'AT+MQS_CRT=CLR': ['ERROR\r\n']
  });
  const channel = createAtChannel(device.port, device.reader);

  const [first, second] = await Promise.all([
    channel.send('AT+MQS_CA=CLR', { timeoutMs: 1000 }),
    channel.send('AT+MQS_CRT=CLR', { timeoutMs: 1000 })
  ]);

  assert.equal(first.ok, true);
  assert.match(first.response, /CLEARED/);
  assert.equal(second.ok, false);
});

test('AT+MINIFOTA counts as started on "Start" alone, without OK (vendor log 2026-11-23)', async () => {
  const device = createScriptedDevice({ 'AT+MINIFOTA=a,b': ['Start\r\n'] });
  const channel = createAtChannel(device.port, device.reader);
  const timing = { ...timingForCommand('AT+MINIFOTA=a,b'), timeoutMs: 2000, firstByteTimeoutMs: 2000, untilTimeoutMs: 2000 };
  const result = await channel.send('AT+MINIFOTA=a,b', { ...timing, drainMs: 0 });
  assert.equal(result.ok, true);
  assert.equal(result.timedOut, false);
  assert.equal(result.reachedLine, true);
  // The real wait must outlast the observed 96 s of silence, so the command is not resent.
  assert.ok(timingForCommand('AT+MINIFOTA=x').firstByteTimeoutMs >= 3 * 60 * 1000);
});

test('OK followed by +ERROR:CMD_FORMAT / CMD_LENGTH is success; before OK it is still an error (V4.2.6 log 2026-11-23)', async () => {
  assert.equal(isErrorResponse('OK\r\n+ERROR:CMD_FORMA'), false);
  assert.equal(isErrorResponse('OK\r\n+ERROR:CMD_LENGTH\r\n'), false);
  assert.equal(isErrorResponse('+ERROR:CMD_FORMAT\r\n'), true);
  assert.equal(isErrorResponse('OK\r\n+ERROR:CMD_UNKNOWN\r\n'), true);
  assert.equal(isErrorResponse('ERROR\r\n'), true);

  const device = createScriptedDevice({ 'AT+MQS_GENKEY': ['OK\r\n', '+ERROR:CMD_FORMA'] });
  const channel = createAtChannel(device.port, device.reader);
  const result = await channel.send('AT+MQS_GENKEY', { timeoutMs: 1000, drainMs: 0 });
  assert.equal(result.ok, true);
  // GENKEY goes quiet while it works: never re-handshake and send it a second time.
  assert.equal(timingForCommand('AT+MQS_GENKEY').retryOnSilence, false);
  assert.ok(timingForCommand('AT+MQS_GENKEY').firstByteTimeoutMs >= 60000);
});

test('reads the MQTT server (AT+SOCK1A) and its link state (AT+SOCKLK) from the vendor log (2026-11-26)', async () => {
  const { parseServerConfig, parseSocketLinks } = await import('./dtuWorkflow.js');
  assert.deepEqual(parseServerConfig('\r\n+SOCK1A:MQTT,ibcontroller.abispro.com,8884\r\nOK'), {
    protocol: 'MQTT', host: 'ibcontroller.abispro.com', port: '8884'
  });
  assert.equal(parseServerConfig('OK'), null);
  const off = '+SOCKLK:1A,OFF\r\n+SOCKLK:1B,OFF\r\n+SOCKLK:1C,OFF\r\n+SOCKLK:1D,OFF\r\nOK';
  const on = '+SOCKLK:1A,ON\r\n+SOCKLK:1B,OFF\r\n+SOCKLK:1C,OFF\r\n+SOCKLK:1D,OFF\r\nOK';
  assert.equal(parseSocketLinks(off)['1A'], false);
  assert.equal(parseSocketLinks(on)['1A'], true);
  assert.equal(parseSocketLinks('OK')['1A'], undefined);
});

test('step 10 waits up to 25 s for the AT+SOCKLK reply', async () => {
  const { commandTiming: timing } = await import('./dtuWorkflow.js');
  assert.equal(timing.socketStatus.timeoutMs, 25000);
  assert.equal(timing.socketStatus.firstByteTimeoutMs, 25000);
});
