import test from 'node:test';
import assert from 'node:assert/strict';

import { selectSerialPort, dtuStartupCommands, runDtuStartupCommands, openSerialPort, closeSerialPort } from './serial.js';

Object.defineProperty(globalThis, 'navigator', { value: { serial: {} }, configurable: true });

function createMockPort() {
  return {
    readable: null,
    writable: null,
    isOpen: false,
    async open() {
      if (this.isOpen) {
        throw new DOMException('Port already open', 'InvalidStateError');
      }
      this.readable = new ReadableStream();
      this.writable = new WritableStream();
      this.isOpen = true;
    },
    async close() {
      if (this.readable.locked || this.writable.locked) {
        throw new TypeError('Cannot close a locked stream');
      }
      this.readable = null;
      this.writable = null;
      this.isOpen = false;
    }
  };
}

// Simulates a DTU that answers +ERROR:CMD_FORMAT unless the command ends with the accepted terminator.
function createMockDtu(acceptedLineEnding) {
  const written = [];
  const queue = [];
  let waiting = null;

  const push = (text) => {
    if (waiting) {
      waiting({ value: text, done: false });
      waiting = null;
    } else {
      queue.push(text);
    }
  };

  const port = {
    writable: {
      getWriter() {
        return {
          write: async (bytes) => {
            const text = new TextDecoder().decode(bytes);
            written.push(text);
            push(acceptedLineEnding !== null && text === `AT+DEVINFO${acceptedLineEnding}`
              ? '+MODULE:HY-D541\r\n+VERSION:MWG_V3.1.4.02\r\n+IMEI:864618073222261\r\nOK\r\n'
              : '+ERROR:CMD_FORMAT\r\n');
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

test('sends AT+DEVINFO with CRLF so a DTU that needs CRLF does not answer CMD_FORMAT', async () => {
  const dtu = createMockDtu('\r\n');

  const result = await runDtuStartupCommands(dtu.port, dtu.reader, () => {}, { responseTimeoutMs: 300 });

  assert.equal(result.success, true);
  assert.equal(result.info.imei, '864618073222261');
  assert.deepEqual(dtu.written, ['AT+DEVINFO\r\n']);
});

test('falls back to a CR-only terminator when the DTU rejects CRLF', async () => {
  const dtu = createMockDtu('\r');

  const result = await runDtuStartupCommands(dtu.port, dtu.reader, () => {}, { responseTimeoutMs: 300 });

  assert.equal(result.success, true);
  assert.equal(result.lineEnding, '\r');
  assert.deepEqual(dtu.written.slice(-1), ['AT+DEVINFO\r']);
});

test('reports the DTU error response when every terminator is rejected', async () => {
  const dtu = createMockDtu(null);

  const result = await runDtuStartupCommands(dtu.port, dtu.reader, () => {}, { responseTimeoutMs: 300 });

  assert.equal(result.success, false);
  assert.equal(dtu.written.length, 2);
  assert.match(result.error, /CMD_FORMAT/);
});

test('closing a connection bundle releases the piped reader and closes the port', async () => {
  const port = createMockPort();
  const connection = await openSerialPort({ port });

  await closeSerialPort(connection);

  assert.equal(port.isOpen, false);
});

test('a closed port can be opened again', async () => {
  const port = createMockPort();

  const first = await openSerialPort({ port });
  await first.close();
  const second = await openSerialPort({ port });

  assert.equal(port.isOpen, true);
  await second.close();
  assert.equal(port.isOpen, false);
});

test('opening a port that is already piped fails with InvalidStateError', async () => {
  const port = createMockPort();
  const connection = await openSerialPort({ port });

  await assert.rejects(openSerialPort({ port }), { name: 'InvalidStateError' });
  await connection.close();
});

test('selects the first already connected serial port when available', () => {
  const portOne = { path: 'COM3' };
  const portTwo = { path: 'COM4' };

  assert.equal(selectSerialPort([portOne, portTwo]), portOne);
});

test('returns null when no serial port is connected', () => {
  assert.equal(selectSerialPort([]), null);
});

test('runs only the exact AT+DEVINFO query after connection', () => {
  assert.deepEqual(dtuStartupCommands, ['AT+DEVINFO']);
});

test('accepts serial text chunks from the browser reader without throwing a TextDecoder type error', async () => {
  let readCount = 0;
  const messages = [];
  const reader = {
    read: async () => {
      readCount += 1;
      if (readCount === 1) {
        return { value: '+MODULE:HY-D541\n+VERSION:MWG_V3.1.4.02\nOK', done: false };
      }
      return { value: undefined, done: true };
    }
  };

  const port = {
    writable: {
      getWriter() {
        return {
          write: async () => {},
          releaseLock() {}
        };
      }
    }
  };

  const result = await runDtuStartupCommands(port, reader, (message) => messages.push(message));

  assert.equal(result.success, true);
  assert.equal(result.info.version, 'MWG_V3.1.4.02');
  assert.ok(messages.some((message) => message.includes('TX[')));
  assert.ok(messages.some((message) => message.includes('+MODULE:HY-D541')));
});

test('accepts standard DTU responses with VERSION and IMEI keys without a leading plus sign', async () => {
  const reader = {
    read: async () => ({ value: 'AT+DEVINFO\r\nVERSION: MWG_V3.1.4.02\r\nIMEI: 864618073222261\r\nOK', done: true })
  };

  const port = {
    writable: {
      getWriter() {
        return {
          write: async () => {},
          releaseLock() {}
        };
      }
    }
  };

  const result = await runDtuStartupCommands(port, reader);

  assert.equal(result.success, true);
  assert.equal(result.info.version, 'MWG_V3.1.4.02');
  assert.equal(result.info.imei, '864618073222261');
});

test('accepts DTU responses where VERSION and IMEI are separated by spaces instead of colons', async () => {
  const reader = {
    read: async () => ({ value: 'AT+DEVINFO\r\nVERSION MWG_V3.1.4.02\r\nIMEI 864618073222261\r\nOK', done: true })
  };

  const port = {
    writable: {
      getWriter() {
        return {
          write: async () => {},
          releaseLock() {}
        };
      }
    }
  };

  const result = await runDtuStartupCommands(port, reader);

  assert.equal(result.success, true);
  assert.equal(result.info.version, 'MWG_V3.1.4.02');
  assert.equal(result.info.imei, '864618073222261');
});

test('returns a clean failure instead of throwing when no response data is received', async () => {
  const reader = {
    read: async () => ({ value: undefined, done: true })
  };

  const port = {
    writable: {
      getWriter() {
        return {
          write: async () => {},
          releaseLock() {}
        };
      }
    }
  };

  const result = await runDtuStartupCommands(port, reader);

  assert.equal(result.success, false);
  assert.match(result.error, /No DTU device info returned/i);
});

test('reads the device serial number (SN) from AT+DEVINFO', async () => {
  const { parseDtuInfoResponse } = await import('./serial.js');
  const info = parseDtuInfoResponse('AT+DEVINFO\r\nVERSION: V4.2.6MWG\r\nIMEI: 860937083104721\r\nSN: HY2411000123\r\nOK');
  assert.equal(info.sn, 'HY2411000123');
  assert.equal(parseDtuInfoResponse('VERSION: V4.2.6MWG\r\nIMEI: 860937083104721\r\nOK').sn, '');
});

test('reads +SN from the real V4.2.6 AT+DEVINFO reply (2026-11-26)', async () => {
  const { parseDtuInfoResponse } = await import('./serial.js');
  const reply = '+MODULE:HY-D541\r\n+VERSION:V4.2.6MWG\r\n+IMEI:860937083104721\r\n+DECRYPT:OK\r\n'
    + '+BUILD:2026-11-13 19:20:48\r\n+PRODUCT TIME:2025-12-20 09:20:59\r\n+SN:00100225122000079432\r\nOK';
  const info = parseDtuInfoResponse(reply);
  assert.equal(info.sn, '00100225122000079432');
  assert.equal(info.imei, '860937083104721');
  assert.equal(info.version, 'V4.2.6MWG');
});

test('reads +SN even when "+DECRYPT:OK" arrives in an earlier chunk (Android USB, 2026-11-26)', async () => {
  const chunks = [
    'AT+DEVINFO\r\n+MODULE:HY-D541\r\n+VERSION:V4.2.6MWG\r\n+IMEI:860937083104721\r\n+DECRYPT:OK\r\n',
    '+BUILD:2026-11-13 19:20:48\r\n+PRODUCT TIME:2025-12-20 09:20:59\r\n',
    '+SN:00100225122000079432\r\nOK\r\n'
  ];
  let written = false;
  const reader = {
    read: async () => {
      if (!written || chunks.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return reader.read();
      }
      await new Promise((resolve) => setTimeout(resolve, 30));
      return { value: chunks.shift(), done: false };
    }
  };
  const port = { writable: { getWriter() { return { write: async () => { written = true; }, releaseLock() {} }; } } };

  const result = await runDtuStartupCommands(port, reader);
  assert.equal(result.success, true);
  assert.equal(result.info.imei, '860937083104721');
  assert.equal(result.info.sn, '00100225122000079432');
});
