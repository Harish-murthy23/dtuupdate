import { Capacitor, registerPlugin } from '@capacitor/core';

// Native USB serial plugin bundled in the Android app (android/.../UsbSerialPlugin.java).
export const UsbSerial = registerPlugin('UsbSerial');

export const isNativeApp = () => Capacitor.isNativePlatform();

export function bytesToBase64(bytes) {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

export function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

// Plugin rejections carry the DOMException-style name in `code`, so callers can keep handling
// NotFoundError / SecurityError / NetworkError exactly like Web Serial errors.
const toDomException = (error, fallbackName = 'NetworkError') =>
  new DOMException(error?.message || 'USB serial error', error?.code || fallbackName);

// Same surface as a Web Serial SerialPort (open, close, readable, writable, getInfo), backed by
// the native plugin. Reads arrive as "data" events and are queued into the readable stream.
export class NativeSerialPort {
  // `plugin` is injectable for tests; the app always uses the bundled UsbSerial plugin.
  constructor(info, plugin = UsbSerial) {
    this.info = info;
    this.plugin = plugin;
    this.readable = null;
    this.writable = null;
    this.listeners = [];
  }

  getInfo() {
    return { usbVendorId: this.info.vendorId, usbProductId: this.info.productId };
  }

  async open({ baudRate = 115200 } = {}) {
    if (this.readable) {
      throw new DOMException('The port is already open.', 'InvalidStateError');
    }

    let controller;
    const readable = new ReadableStream({
      start: (streamController) => {
        controller = streamController;
      },
      cancel: () => this.removeListeners()
    });

    // Listen before opening so no early bytes are lost.
    this.listeners = [
      await this.plugin.addListener('data', ({ data }) => {
        try {
          controller.enqueue(base64ToBytes(data));
        } catch (error) {
          // Stream already cancelled.
        }
      }),
      await this.plugin.addListener('error', ({ message }) => {
        try {
          controller.error(new DOMException(message, 'NetworkError'));
        } catch (error) {
          // Stream already closed.
        }
      })
    ];

    try {
      await this.plugin.open({ deviceId: this.info.deviceId, baudRate });
    } catch (error) {
      this.removeListeners();
      throw toDomException(error);
    }

    this.readable = readable;
    this.writable = new WritableStream({
      write: async (chunk) => {
        try {
          await this.plugin.write({ data: bytesToBase64(chunk) });
        } catch (error) {
          throw toDomException(error);
        }
      }
    });
  }

  removeListeners() {
    for (const listener of this.listeners) {
      listener.remove();
    }
    this.listeners = [];
  }

  async close() {
    this.removeListeners();
    this.readable = null;
    this.writable = null;
    try {
      await this.plugin.close();
    } catch (error) {
      // Already closed.
    }
  }
}

// One wrapper per physical adapter. Android assigns a new deviceId on every re-plug, so match by
// vendor/product/serial number when the serial number is known.
const nativePorts = new Map();
const portKey = (info) => (info.serialNumber ? `${info.vendorId}:${info.productId}:${info.serialNumber}` : `id:${info.deviceId}`);

export function wrapNativeDevice(info) {
  const key = portKey(info);
  let port = nativePorts.get(key);
  if (!port) {
    port = new NativeSerialPort(info);
    nativePorts.set(key, port);
  } else if (!port.readable) {
    port.info = info;
  }
  return port;
}

export async function listNativeDevices() {
  const { devices = [] } = await UsbSerial.listDevices();
  return devices;
}

export async function requestNativePort() {
  const devices = await listNativeDevices();
  if (!devices.length) {
    throw new DOMException('No USB serial adapter found. Plug the DTU in with a USB OTG adapter.', 'NotFoundError');
  }

  // Prefer the DTU's FTDI adapter if several serial devices are attached.
  const device = devices.find((candidate) => candidate.vendorId === 0x0403) || devices[0];
  if (!device.hasPermission) {
    let granted = false;
    try {
      ({ granted } = await UsbSerial.requestPermission({ deviceId: device.deviceId }));
    } catch (error) {
      throw toDomException(error, 'NotFoundError');
    }
    if (!granted) {
      throw new DOMException('USB permission was denied for the DTU adapter.', 'SecurityError');
    }
  }

  // The serial number becomes readable once permission is granted.
  const refreshed = (await listNativeDevices()).find((candidate) => candidate.deviceId === device.deviceId) || device;
  return wrapNativeDevice(refreshed);
}
