import test from 'node:test';
import assert from 'node:assert/strict';

import { createAtChannel } from './serial.js';
import {
  DEFAULT_SETTINGS,
  buildDtuCommands,
  buildNetworkChecks,
  commandTiming,
  csrImeiFromResponse,
  dtuResultProblem,
  evaluateNetworkReply,
  extractCsr,
  firmwareDownloadOutcome,
  hasNetworkAnswer,
  parseDeviceIdFromTopic,
  parsePublishTopic,
  validateSettings
} from './dtuWorkflow.js';

// Replies captured from the vendor exe on a real DTU (2026-10-15), split into the same RX chunks.
const CSR_PEM = [
  '-----BEGIN CERTIFICATE REQUEST-----',
  'MIICgTCCAWkCAQAwPDEcMBoGA1UEAwwTaWJnLTg2NDYxODA3NDEzODQ4MjEPMA0G',
  'A1UECgwGSHVheXVuMQswCQYDVQQGEwJDTjCCASIwDQYJKoZIhvcNAQEBBQADggEP',
  'ADCCAQoCggEBAI56Yl2l/tnpR3+MmLnmC/nESnZdHzHj2tMO0AvqRQcqik3/qXtv',
  'hcGa1dFYIAY1owTgOtdlJkfBwOQ6rcRCZR6wWNZAiQUlhbKKcOHfrRWUrHWxfMVs',
  'IM19K1MFsrl8PCFsOH60T4jcDzKIVQ7fy9dSZLAv9nCX+JsRQDpZp1Y9nAGM22LB',
  'v8Rm5udOawpDm9l9ajtKoH3F+tpL8Tiupi9Ghq/cP0tYnLSs6eyfj956YFO3I5bv',
  '0mxp3L/vJqqkyRoFXnpE0Rn/ecB9HOkLeESD8TCS7guFHA7GrS1k0loYmj+R7FhR',
  'VSRi5jkTD+6YCuSC6utYGNVZc2gMwoESmSsCAwEAAaAAMA0GCSqGSIb3DQEBCwUA',
  'A4IBAQAkC3F1dh5Uh0cv4si7jqI7uo9qxqUEFrtWcxQlyaIsA0iIDeoa8e9/ftap',
  'cEJ9KmzdXlZuOzideUh948BN1z+7n77aFAtvVWuk8swiu6YNFoSkvtAAntotywzk',
  'vuOswXGSgAm1CQk6oVRIBzIYmG5OtEqx93HHhU4v+MhdIut0y+ZrYhoFJafDk+C6',
  'Pa+boFav83Z0RQNz9NduZOJ6a83JQjTQKJpXtDCs+6BfWyn6+CLIXKrYabPQIQYA',
  'omMc0eIMsewuVmvHVkonQqDREkHw4juoiCYO0JD+CXkhVAch8i36d1c3TiqBmGoH',
  '4r5IbBfRvShDgeRiPS5P4K1TQjwj',
  '-----END CERTIFICATE REQUEST-----'
].join('\r\n');

const CRT_URL = 'https://ibcontroller.abispro.com:9443/ibg-868489070282484.cer';

const replies = {
  'AT+DOWNLOAD=ota.huayuniot.com:6201/Master/D541-N/MWG_V3.1.4.02.pac': ['\r\nOK\r\n', 'Start\r\n'],
  'AT+MQS_CA=CLR': ['\r\nOK\r\n'],
  'AT+MQS_CRT=CLR': ['\r\nOK\r\n'],
  'AT+MQS_KEY=CLR': ['\r\nOK\r\n'],
  'AT+MQS_MODE=TWO': ['\r\n+STACK:ENTRY free=18752\r\n\r\n+STACK:EXIT OK free=18752\r\n\r\nOK\r\n'],
  'AT+MQS_DOWNLOAD=CA,https://ibcontroller.abispro.com:9443/ca.crt': [
    '[MQS_DOWNLOAD] type=0 url=https://ibcontroller.abispro.com:9443/ca.crt\r\n',
    '[MQS_DL] result=0 code=200 len=1166\r\n',
    '[MQS_DL] cert 0 download ok, size=1166\r\n[MQS_DOWNLOAD] Success\r\n\r\nOK\r\n'
  ],
  'AT+MQS_GENKEY': [
    '[MQS_GENKEY] Generating RSA-2048 key... (may take ~60s)\r\n[MQS_GENKEY] WDT feeder started\r\n',
    '[MQS_GENKEY] WDT feeder stopped\r\n[MQS_GENKEY] RSA-2048 key generated\r\n',
    '[MQS_GENKEY] Key written to UFS, size=1675\r\n',
    '[MQS_GENKEY] KEY plaintext copy written\r\n[MQ',
    'S_GENKEY] result=0\r\n\r\nOK\r\n'
  ],
  'AT+MQS_GENCSR': [
    '[MQS_CSR] IMEI: 864618074138482\r\n[CSR_START]\r\n',
    `${CSR_PEM}\r\n[CSR_END]\r\n\r\nOK\r\n`
  ],
  [`AT+MQS_DOWNLOAD=CRT,${CRT_URL}`]: [
    `[MQS_DOWNLOAD] type=1 url=${CRT_URL}\r\n`,
    '[MQS_DL] result=0 code=200 len=1476\r\n',
    '[MQS_DL] cert 1 download ok, size=1476\r\n[MQS_DOWNLOAD] Success\r\n\r\nOK\r\n'
  ]
};

function createLoggedDtu(script) {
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
            (script[command] || []).forEach((chunk, index) => setTimeout(() => push(chunk), 10 * (index + 1)));
          },
          releaseLock() {}
        };
      }
    }
  };
  const reader = {
    read: () => (queue.length ? Promise.resolve({ value: queue.shift(), done: false }) : new Promise((resolve) => { waiting = resolve; }))
  };
  return { port, reader };
}

const send = (channel, command, timing = commandTiming.quick) =>
  channel.send(command, { ...timing, timeoutMs: Math.min(timing.timeoutMs, 2000), drainMs: 0, retryOnSilence: false });

test('vendor log: firmware download answers OK, then the app waits for Start', async () => {
  const dtu = createLoggedDtu(replies);
  const channel = createAtChannel(dtu.port, dtu.reader);
  const result = await send(channel, buildDtuCommands().firmwareUpdate, commandTiming.firmwareUpdate);

  assert.equal(result.ok, true);
  assert.equal(result.reachedLine, true, '"Start" was received after OK');
  assert.match(result.response, /OK[\s\S]*Start/);
});

test('firmware download: OK without a later Start is reported as not started', async () => {
  const dtu = createLoggedDtu({ [buildDtuCommands().firmwareUpdate]: ['\r\nOK\r\n'] });
  const channel = createAtChannel(dtu.port, dtu.reader);
  const result = await send(channel, buildDtuCommands().firmwareUpdate, { ...commandTiming.firmwareUpdate, untilTimeoutMs: 200 });

  assert.equal(result.ok, true);
  assert.equal(result.reachedLine, false);
});

test('firmware download: OK is expected within 15 s (5.2 s seen 2026-11-06), Start within 60 s', () => {
  assert.equal(commandTiming.firmwareUpdate.timeoutMs, 15000);
  assert.equal(commandTiming.firmwareUpdate.firstByteTimeoutMs, 15000);
  assert.equal(commandTiming.firmwareUpdate.untilTimeoutMs, 60000);
  assert.equal(commandTiming.firmwareUpdate.untilLine.test('Start'), true);
});

test('vendor log: clear CA/CRT/KEY and MQTT mode (with +STACK lines) all succeed', async () => {
  const dtu = createLoggedDtu(replies);
  const channel = createAtChannel(dtu.port, dtu.reader);
  const commands = buildDtuCommands();

  for (const command of [commands.clearCa, commands.clearCrt, commands.clearKey, commands.setMqttMode]) {
    const result = await send(channel, command);
    assert.equal(result.ok, true, command);
    assert.equal(dtuResultProblem(result.response), null, command);
  }
});

test('vendor log: CA download (step 6) reports code=200 and Success', async () => {
  const dtu = createLoggedDtu(replies);
  const channel = createAtChannel(dtu.port, dtu.reader);
  const command = buildDtuCommands().downloadCa;

  assert.equal(command, 'AT+MQS_DOWNLOAD=CA,https://ibcontroller.abispro.com:9443/ca.crt', 'app sends the same command as the exe');
  const result = await send(channel, command, commandTiming.download);
  assert.equal(result.ok, true);
  assert.equal(dtuResultProblem(result.response), null);
});

test('vendor log: key generation output split mid-line still reads result=0', async () => {
  const dtu = createLoggedDtu(replies);
  const channel = createAtChannel(dtu.port, dtu.reader);
  const result = await send(channel, buildDtuCommands().generateKey, commandTiming.generateKey);

  assert.equal(result.ok, true);
  assert.match(result.response, /\[MQS_GENKEY\] result=0/);
  assert.equal(dtuResultProblem(result.response), null);
});

test('vendor log: CSR is extracted and its IMEI read from the DTU output', async () => {
  const dtu = createLoggedDtu(replies);
  const channel = createAtChannel(dtu.port, dtu.reader);
  const result = await send(channel, buildDtuCommands().generateCsr, commandTiming.generateCsr);

  assert.equal(result.ok, true);
  assert.equal(extractCsr(result.response), CSR_PEM.split('\r\n').join('\n'));
  assert.equal(csrImeiFromResponse(result.response), '864618074138482');
});

test('vendor log: certificate download reports code=200 and Success', async () => {
  const dtu = createLoggedDtu(replies);
  const channel = createAtChannel(dtu.port, dtu.reader);
  const result = await send(channel, `AT+MQS_DOWNLOAD=CRT,${CRT_URL}`, commandTiming.download);

  assert.equal(result.ok, true);
  assert.equal(dtuResultProblem(result.response), null);
});

test('flags a certificate that is not published yet (HTTP 404) even if the DTU ends with OK', () => {
  const response = `[MQS_DOWNLOAD] type=1 url=${CRT_URL}\n[MQS_DL] result=-1 code=404 len=0\nOK`;
  assert.match(dtuResultProblem(response), /HTTP 404/);
  assert.match(dtuResultProblem('[MQS_DL] result=-3 code=200 len=0\nOK'), /download failed/);
  assert.match(dtuResultProblem('[MQS_GENKEY] result=-2\nOK'), /Key generation failed/);
});

test('ignores ERR / FAIL / OK that appear by chance inside a PEM block', async () => {
  const trickyPem = '-----BEGIN CERTIFICATE REQUEST-----\r\nERR+abc/FAIL/def\r\n+OK\r\n-----END CERTIFICATE REQUEST-----';
  const dtu = createLoggedDtu({ 'AT+MQS_GENCSR': [`[CSR_START]\r\n${trickyPem}\r\n`, '[CSR_END]\r\n\r\nOK\r\n'] });
  const channel = createAtChannel(dtu.port, dtu.reader);
  const result = await send(channel, 'AT+MQS_GENCSR', commandTiming.generateCsr);

  assert.equal(result.ok, true);
  assert.match(result.response, /-----END CERTIFICATE REQUEST-----/, 'kept reading until the real OK');
});

test('no fixed pause between steps: the next step waits only for the complete reply', () => {
  assert.equal('stepGapSeconds' in DEFAULT_SETTINGS, false);
});
// Network check replies captured on a real DTU (2026-10-16).
const networkReplies = {
  'AT+ICCID': ['\r\n+ICCID:8991000923968106299F\r\nOK\r\n'],
  'AT+CSQ': ['\r\n+CSQ:28\r\nOK\r\n'],
  'AT+CEREG': ['\r\n+CEREG:1\r\nOK\r\n'],
  'AT+IP': ['\r\n+IP:100.66.221.33\r\nOK\r\n'],
  'AT+PING=test.huayuniot.com': ['\r\n+PING:512\r\nOK\r\n']
};

test('vendor log: network check sends the same five commands and every check passes', async () => {
  const dtu = createLoggedDtu(networkReplies);
  const channel = createAtChannel(dtu.port, dtu.reader);
  const checks = buildNetworkChecks();

  assert.deepEqual(checks.map((check) => check.command), ['AT+ICCID', 'AT+CSQ', 'AT+CEREG', 'AT+IP', 'AT+PING=test.huayuniot.com']);
  const details = [];
  for (const check of checks) {
    const result = await send(channel, check.command);
    assert.equal(result.ok, true, check.command);
    const outcome = evaluateNetworkReply(check.id, result.response);
    assert.equal(outcome.ok, true, `${check.id}: ${outcome.detail}`);
    details.push(outcome.detail);
  }
  assert.deepEqual(details, [
    'ICCID 8991000923968106299F',
    'CSQ 28 (about -57 dBm)',
    'Registered (home network)',
    '100.66.221.33',
    'Reply 512'
  ]);
  // The SIM number goes to the installation report.
  assert.equal(evaluateNetworkReply('sim', networkReplies['AT+ICCID'][0]).value, '8991000923968106299F');
});

test('network check fails clearly on no SIM, no or weak signal, no registration, no IP or no ping', () => {
  assert.equal(evaluateNetworkReply('sim', 'ERROR').ok, false);
  assert.match(evaluateNetworkReply('signal', '+CSQ:99\nOK').detail, /No signal/);
  assert.match(evaluateNetworkReply('signal', '+CSQ:6\nOK').detail, /too weak/);
  assert.equal(evaluateNetworkReply('signal', '+CSQ:6\nOK', { minSignalCsq: 5 }).ok, true, 'admin can lower the minimum');
  assert.match(evaluateNetworkReply('registration', '+CEREG:2\nOK').detail, /Searching/);
  assert.equal(evaluateNetworkReply('registration', '+CEREG: 0,5\nOK').ok, true, 'roaming with "<n>,<stat>" form');
  assert.match(evaluateNetworkReply('registration', '+CEREG:3\nOK').detail, /denied/);
  assert.equal(evaluateNetworkReply('ip', '+IP:0.0.0.0\nOK').ok, false);
  assert.equal(evaluateNetworkReply('ping', '+PING:-1\nOK').ok, false);
  assert.equal(evaluateNetworkReply('ping', 'ERROR').ok, false);
});

test('ping: "+PING:Timeout" then "+ERROR:CMD_LENGTH" is judged by the ping answer (2026-10-29)', async () => {
  const command = 'AT+PING=test.huayuniot.com';
  const dtu = createLoggedDtu({ [command]: ['\r\n+PING:Timeout\r\n', '+ERROR:CMD_LENGTH\r\n'] });
  const channel = createAtChannel(dtu.port, dtu.reader);

  const result = await send(channel, command, { timeoutMs: 20000 });
  assert.equal(result.ok, false);
  assert.equal(hasNetworkAnswer('ping', result.response), true);
  assert.match(evaluateNetworkReply('ping', result.response).detail, /Ping timed out/);

  // A good ping followed by the same stray line passes.
  assert.equal(hasNetworkAnswer('ping', '+PING:512\r\n+ERROR:CMD_LENGTH'), true);
  assert.equal(evaluateNetworkReply('ping', '+PING:512\r\n+ERROR:CMD_LENGTH').ok, true);
  // No answer at all still fails on the channel error.
  assert.equal(hasNetworkAnswer('ping', '+ERROR:CMD_FORMAT'), false);
  assert.equal(buildNetworkChecks().find((check) => check.id === 'ping').attempts, 3);
});

test('network settings are validated', () => {
  assert.deepEqual(validateSettings({}), []);
  assert.match(validateSettings({ pingHost: 'bad host!' }).join(' '), /Ping host/);
  assert.match(validateSettings({ minSignalCsq: 40 }).join(' '), /Minimum signal/);
  assert.match(validateSettings({ minSignalCsq: '' }).join(' '), /Minimum signal/);
});
test('a DTU without a device ID reports the factory topic, not an ID', () => {
  // Reply from an unconfigured DTU (2026-10-26).
  const unset = '\r\n+MQPUB1:1,pub_topic,0,0\r\nOK\r\n';
  assert.equal(parsePublishTopic(unset), 'pub_topic');
  assert.equal(parseDeviceIdFromTopic(unset), null);

  const configured = '+MQPUB1:1,IBBC12-2000/up,0,0\r\nOK';
  assert.equal(parsePublishTopic(configured), 'IBBC12-2000/up');
  assert.equal(parseDeviceIdFromTopic(configured), 'IBBC12-2000');

  assert.equal(parsePublishTopic('ERROR'), null);
});
test('firmware download: OK, then +ERROR:CMD_LENGTH, then Start still counts as started (2026-10-26)', async () => {
  const command = buildDtuCommands().firmwareUpdate;
  const dtu = createLoggedDtu({ [command]: ['\r\nOK\r\n', '+ERROR:CMD_LENGTH\r\n', 'Start\r\n'] });
  const channel = createAtChannel(dtu.port, dtu.reader);
  const result = await send(channel, command, commandTiming.firmwareUpdate);

  assert.equal(result.reachedLine, true, 'kept listening past the error line until Start');
  assert.deepEqual(firmwareDownloadOutcome(result), { started: true, warning: '+ERROR:CMD_LENGTH' });
});

test('firmware download: an error without Start is still a failure', async () => {
  const command = buildDtuCommands().firmwareUpdate;
  const dtu = createLoggedDtu({ [command]: ['\r\n+ERROR:CMD_FORMAT\r\n'] });
  const channel = createAtChannel(dtu.port, dtu.reader);
  const result = await send(channel, command, { ...commandTiming.firmwareUpdate, untilTimeoutMs: 200 });

  assert.equal(result.ok, false);
  assert.equal(firmwareDownloadOutcome(result).started, false);
});