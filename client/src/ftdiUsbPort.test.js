import test from 'node:test';
import assert from 'node:assert/strict';

import { FtdiUsbPort, ftdiBaudDivisor, isSupportedFtdi, stripFtdiStatus } from './ftdiUsbPort.js';
import { openSerialPort } from './serial.js';

test('encodes FT232R baud divisors like the FTDI reference values', () => {
  assert.deepEqual(ftdiBaudDivisor(115200), { value: 0x001a, index: 0 });
  assert.deepEqual(ftdiBaudDivisor(9600), { value: 0x4138, index: 0 });
  // 3 MHz / 57600 = 52.08 -> 52 + 1/8, encoded with fraction code 3.
  assert.deepEqual(ftdiBaudDivisor(57600), { value: 0xc034, index: 0 });
});

test('strips the two status bytes from every FTDI packet', () => {
  const packetSize = 4;
  const bytes = Uint8Array.from([0x01, 0x60, 0x41, 0x42, 0x01, 0x60, 0x43, 0x44, 0x01, 0x60, 0x45]);
  assert.deepEqual(Array.from(stripFtdiStatus(bytes, packetSize)), [0x41, 0x42, 0x43, 0x44, 0x45]);
  assert.equal(stripFtdiStatus(Uint8Array.from([0x01, 0x60]), 64).length, 0);
});

test('only claims supported FTDI adapters', () => {
  assert.equal(isSupportedFtdi({ vendorId: 0x0403, productId: 0x6001 }), true);
  assert.equal(isSupportedFtdi({ vendorId: 0x0403, productId: 0x6010 }), false);
  assert.equal(isSupportedFtdi({ vendorId: 0x1a86, productId: 0x7523 }), false);
});

// Fake WebUSB device: returns status-only packets until a reply is queued, records writes and control requests.
function createFakeUsbDevice() {
  const replies = [];
  const written = [];
  const controls = [];
  const endpoints = [
    { direction: 'in', type: 'bulk', endpointNumber: 1, packetSize: 64 },
    { direction: 'out', type: 'bulk', endpointNumber: 2, packetSize: 64 }
  ];

  const device = {
    vendorId: 0x0403,
    productId: 0x6001,
    configuration: { interfaces: [{ interfaceNumber: 0, alternate: { endpoints } }] },
    opened: false,
    async open() { this.opened = true; },
    async close() { this.opened = false; },
    async selectConfiguration() {},
    async claimInterface() {},
    async releaseInterface() {},
    async controlTransferOut(setup) { controls.push(setup); return { status: 'ok' }; },
    async transferOut(endpoint, data) {
      written.push(new TextDecoder().decode(data));
      replies.push('OK\r\n');
      return { status: 'ok', bytesWritten: data.length };
    },
    async transferIn() {
      await new Promise((resolve) => setTimeout(resolve, 5));
      const text = replies.shift() || '';
      const bytes = new Uint8Array([0x01, 0x60, ...new TextEncoder().encode(text)]);
      return { status: 'ok', data: new DataView(bytes.buffer) };
    }
  };

  return { device, written, controls };
}

test('opens an FTDI adapter at 115200 8N1 and exchanges AT commands through the shared channel', async () => {
  const { device, written, controls } = createFakeUsbDevice();
  const port = new FtdiUsbPort(device);

  const connection = await openSerialPort({ port });
  const result = await connection.channel.send('AT+VER', { timeoutMs: 1000, drainMs: 0 });

  assert.equal(result.ok, true);
  assert.deepEqual(written, ['AT+VER\r\n']);
  assert.ok(controls.some((setup) => setup.request === 0x03 && setup.value === 0x001a));
  assert.ok(controls.some((setup) => setup.request === 0x04 && setup.value === 0x0008));

  await connection.close();
  assert.equal(device.opened, false);
  assert.equal(port.readable, null);
});
