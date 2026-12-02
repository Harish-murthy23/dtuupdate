import { CapacitorHttp } from '@capacitor/core';
import { UsbSerial, isNativeApp } from './nativeSerialPort.js';

// Saves a text file. Browsers download it; the Android app opens the share sheet instead,
// because its WebView cannot download blob: links.
export async function saveTextFile(fileName, content, mimeType = 'text/plain') {
  if (isNativeApp()) {
    await UsbSerial.shareTextFile({ fileName, content, mimeType });
    return;
  }

  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

// Saves a binary file given as base64 (e.g. the installation report PDF): download in a browser,
// share sheet in the Android app.
export async function saveBase64File(fileName, base64, mimeType = 'application/octet-stream') {
  if (isNativeApp()) {
    await UsbSerial.shareBase64File({ fileName, data: base64, mimeType });
    return;
  }

  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

// Opens a link outside the app (e.g. the Gmail draft) in the matching app or the browser.
export async function openExternal(url) {
  if (isNativeApp()) {
    await UsbSerial.openExternal({ url });
    return;
  }

  window.open(url, '_blank', 'noopener');
}

// fetch() for requests to other sites (e.g. the Google Sheet script). In the Android app it goes
// through Capacitor's native HTTP, because the WebView's own fetch fails on Google's cross-site
// redirect; browsers use fetch. Returns a fetch-like { ok, status, json() }.
export async function appFetch(url, options = {}) {
  if (!isNativeApp()) {
    return fetch(url, options);
  }

  const response = await CapacitorHttp.request({
    url,
    method: options.method || 'GET',
    headers: options.headers || {},
    data: options.body,
    responseType: 'text',
    connectTimeout: 20000,
    readTimeout: 30000
  });
  return {
    ok: response.status >= 200 && response.status < 300,
    status: response.status,
    json: async () => (typeof response.data === 'string' ? JSON.parse(response.data) : response.data)
  };
}
