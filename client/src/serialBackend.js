import { FTDI_FILTERS, FtdiUsbPort, isSupportedFtdi } from './ftdiUsbPort.js';
import { UsbSerial, isNativeApp, listNativeDevices, requestNativePort, wrapNativeDevice } from './nativeSerialPort.js';

const MODE_STORAGE_KEY = 'dtu.connectionMode';

// Keep one wrapper per physical adapter so port identity (selection, polling, reconnect) stays
// stable even if the browser hands back a new USBDevice object for the same adapter.
const usbPortsByKey = new Map();
const usbPortsByDevice = new WeakMap();
const wrapUsbDevice = (device) => {
  if (!device.serialNumber) {
    if (!usbPortsByDevice.has(device)) {
      usbPortsByDevice.set(device, new FtdiUsbPort(device));
    }
    return usbPortsByDevice.get(device);
  }

  const key = `${device.vendorId}:${device.productId}:${device.serialNumber}`;
  let port = usbPortsByKey.get(key);
  if (!port) {
    port = new FtdiUsbPort(device);
    usbPortsByKey.set(key, port);
  } else if (port.device !== device && !port.readable) {
    // Same adapter re-plugged: use the fresh device object for the next open.
    port.device = device;
  }
  return port;
};

const hasWebSerial = () => typeof navigator !== 'undefined' && 'serial' in navigator;
const hasWebUsb = () => typeof navigator !== 'undefined' && 'usb' in navigator;

export const isAndroid = () => typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent || '');
export const isAppleMobile = () =>
  typeof navigator !== 'undefined'
  && (/iPhone|iPad|iPod/i.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

const webSerialBackend = {
  mode: 'serial',
  label: 'Web Serial',
  getPorts: () => navigator.serial.getPorts().catch(() => []),
  requestPort: () => navigator.serial.requestPort(),
  watch(onConnect, onDisconnect) {
    const handleConnect = (event) => onConnect(event.target);
    const handleDisconnect = (event) => onDisconnect(event.target);
    navigator.serial.addEventListener('connect', handleConnect);
    navigator.serial.addEventListener('disconnect', handleDisconnect);
    return () => {
      navigator.serial.removeEventListener('connect', handleConnect);
      navigator.serial.removeEventListener('disconnect', handleDisconnect);
    };
  }
};

const webUsbBackend = {
  mode: 'usb',
  label: 'USB (FTDI)',
  getPorts: async () => {
    const devices = await navigator.usb.getDevices().catch(() => []);
    return devices.filter(isSupportedFtdi).map(wrapUsbDevice);
  },
  requestPort: async () => wrapUsbDevice(await navigator.usb.requestDevice({ filters: FTDI_FILTERS })),
  watch(onConnect, onDisconnect) {
    const handleConnect = (event) => isSupportedFtdi(event.device) && onConnect(wrapUsbDevice(event.device));
    const handleDisconnect = (event) => isSupportedFtdi(event.device) && onDisconnect(wrapUsbDevice(event.device));
    navigator.usb.addEventListener('connect', handleConnect);
    navigator.usb.addEventListener('disconnect', handleDisconnect);
    return () => {
      navigator.usb.removeEventListener('connect', handleConnect);
      navigator.usb.removeEventListener('disconnect', handleDisconnect);
    };
  }
};

// Android app (APK): Android's own USB host API through the bundled native plugin.
const nativeBackend = {
  mode: 'native',
  label: 'USB',
  getPorts: async () => {
    const devices = await listNativeDevices().catch(() => []);
    return devices.filter((device) => device.hasPermission).map(wrapNativeDevice);
  },
  requestPort: () => requestNativePort(),
  watch(onConnect, onDisconnect) {
    const handles = [];
    const known = new Map();

    UsbSerial.addListener('attached', async ({ deviceId }) => {
      const device = (await listNativeDevices().catch(() => [])).find((candidate) => candidate.deviceId === deviceId);
      if (device?.hasPermission) {
        const port = wrapNativeDevice(device);
        known.set(deviceId, port);
        onConnect(port);
      }
    }).then((handle) => handles.push(handle));

    UsbSerial.addListener('detached', ({ deviceId }) => {
      const port = known.get(deviceId)
        || [...known.values()].find((candidate) => candidate.info.deviceId === deviceId);
      if (port) {
        known.delete(deviceId);
        onDisconnect(port);
      }
    }).then((handle) => handles.push(handle));

    // Remember already-allowed adapters so a later unplug can be matched.
    listNativeDevices()
      .then((devices) => devices.filter((device) => device.hasPermission).forEach((device) => known.set(device.deviceId, wrapNativeDevice(device))))
      .catch(() => {});

    return () => handles.forEach((handle) => handle.remove());
  }
};

// Modes this platform can use. In the Android app only the native plugin is used. In a desktop
// browser only Web Serial is offered: the OS driver owns the FTDI adapter, so WebUSB cannot claim it.
export function availableModes() {
  if (isNativeApp()) {
    return ['native'];
  }

  const modes = [];
  if (hasWebSerial()) {
    modes.push('serial');
  }
  if (hasWebUsb() && (isAndroid() || !hasWebSerial())) {
    modes.push('usb');
  }
  return modes;
}

export function getPreferredMode() {
  const modes = availableModes();
  let saved = null;
  try {
    saved = localStorage.getItem(MODE_STORAGE_KEY);
  } catch (error) {
    // Storage can be blocked; fall back to the default.
  }

  if (saved && modes.includes(saved)) {
    return saved;
  }

  // Android Chrome supports wired Web Serial only on some phones, so WebUSB is the safer default there.
  if (isAndroid() && modes.includes('usb')) {
    return 'usb';
  }

  return modes[0] || null;
}

export function savePreferredMode(mode) {
  try {
    localStorage.setItem(MODE_STORAGE_KEY, mode);
  } catch (error) {
    // Remembering the mode is a convenience only.
  }
}

export function getSerialBackend(mode) {
  if (mode === 'native' && isNativeApp()) {
    return nativeBackend;
  }
  if (mode === 'serial' && hasWebSerial()) {
    return webSerialBackend;
  }
  if (mode === 'usb' && hasWebUsb()) {
    return webUsbBackend;
  }
  return null;
}

export function unsupportedReason() {
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    return 'USB access needs a secure page. Open the portal over HTTPS (or on localhost) and try again.';
  }
  if (isAppleMobile()) {
    return 'iPhone and iPad browsers cannot access USB serial devices. Use an Android phone with Chrome, or a PC with Chrome/Edge.';
  }
  return 'This browser cannot access USB serial devices. Use Chrome on Android, or Chrome/Edge on a PC.';
}
