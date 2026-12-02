import test from 'node:test';
import assert from 'node:assert/strict';

// Android Chrome with WebUSB only; getDevices() returns fresh objects on every call.
let attached = true;
const makeDevice = () => ({ vendorId: 0x0403, productId: 0x6001, serialNumber: 'A10KZQ2B' });
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Chrome/141.0 Mobile Safari/537.36',
    usb: {
      getDevices: async () => (attached ? [makeDevice(), { vendorId: 0x1a86, productId: 0x7523 }] : []),
      addEventListener() {},
      removeEventListener() {}
    }
  }
});

const { availableModes, getPreferredMode, getSerialBackend } = await import('./serialBackend.js');

test('offers the WebUSB FTDI mode on Android phones without Web Serial', () => {
  assert.deepEqual(availableModes(), ['usb']);
  assert.equal(getPreferredMode(), 'usb');
});

test('returns the same port for the same adapter across polls, so auto-detect sees no false changes', async () => {
  const backend = getSerialBackend('usb');

  const first = await backend.getPorts();
  const second = await backend.getPorts();

  assert.equal(first.length, 1, 'non-FTDI devices are ignored');
  assert.equal(first[0], second[0]);
  assert.deepEqual(first[0].getInfo(), { usbVendorId: 0x0403, usbProductId: 0x6001 });

  attached = false;
  assert.equal((await backend.getPorts()).length, 0);

  attached = true;
  const replugged = await backend.getPorts();
  assert.equal(replugged[0], first[0], 'a re-plugged adapter keeps its identity');
});
