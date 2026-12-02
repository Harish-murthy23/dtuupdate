import test from 'node:test';
import assert from 'node:assert/strict';

import { NativeSerialPort, base64ToBytes, bytesToBase64 } from './nativeSerialPort.js';
import { openSerialPort } from './serial.js';

test('round-trips bytes through base64 for the native bridge', () => {
  const bytes = Uint8Array.from([0, 13, 10, 65, 84, 43, 255]);
  assert.deepEqual(Array.from(base64ToBytes(bytesToBase64(bytes))), Array.from(bytes));
});

// Fake of the Android UsbSerial plugin: answers every written command with OK via a "data" event.
function createFakePlugin() {
  const listeners = { data: [], error: [] };
  const calls = [];
  const emit = (name, payload) => listeners[name].forEach((callback) => callback(payload));

  return {
    calls,
    emit,
    async addListener(name, callback) {
      listeners[name].push(callback);
      return { remove: () => { listeners[name] = listeners[name].filter((item) => item !== callback); } };
    },
    async open(options) { calls.push(['open', options]); },
    async write({ data }) {
      const text = new TextDecoder().decode(base64ToBytes(data));
      calls.push(['write', text]);
      setTimeout(() => emit('data', { data: bytesToBase64(new TextEncoder().encode('\r\nOK\r\n')) }), 10);
    },
    async close() { calls.push(['close']); }
  };
}

test('runs AT commands over the native USB plugin through the shared channel', async () => {
  const plugin = createFakePlugin();
  const port = new NativeSerialPort({ deviceId: 1002, vendorId: 0x0403, productId: 0x6001 }, plugin);

  const connection = await openSerialPort({ port });
  const result = await connection.channel.send('AT+VER', { timeoutMs: 1000, drainMs: 0 });

  assert.equal(result.ok, true);
  assert.deepEqual(plugin.calls[0], ['open', { deviceId: 1002, baudRate: 115200 }]);
  assert.deepEqual(plugin.calls[1], ['write', 'AT+VER\r\n']);
  assert.deepEqual(port.getInfo(), { usbVendorId: 0x0403, usbProductId: 0x6001 });

  await connection.close();
  assert.deepEqual(plugin.calls.at(-1), ['close']);
  assert.equal(port.readable, null);
});

test('reports an unplugged adapter as a closed stream instead of hanging', async () => {
  const plugin = createFakePlugin();
  const port = new NativeSerialPort({ deviceId: 7, vendorId: 0x0403, productId: 0x6001 }, plugin);
  const connection = await openSerialPort({ port });

  plugin.emit('error', { message: 'The USB serial adapter was disconnected.' });
  const result = await connection.channel.send('AT+VER', { timeoutMs: 300, drainMs: 0, retryOnSilence: false });

  assert.equal(result.ok, false);
  assert.equal(connection.channel.closed, true);
  await connection.close();
});
