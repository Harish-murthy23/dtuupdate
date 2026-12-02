// Minimal FTDI FT232R / FT-X USB-serial driver over WebUSB, exposing the same surface as a
// Web Serial SerialPort (open, close, readable, writable, getInfo). Used on Android phones whose
// Chrome has WebUSB but no wired Web Serial support.

export const FTDI_VENDOR_ID = 0x0403;
// FT232R/FT232BM/FT232AM (0x6001) and FT-X series (0x6015) share the 3 MHz baud encoding.
export const SUPPORTED_FTDI_PRODUCTS = [0x6001, 0x6015];
export const FTDI_FILTERS = SUPPORTED_FTDI_PRODUCTS.map((productId) => ({ vendorId: FTDI_VENDOR_ID, productId }));

const SIO_RESET = 0x00;
const SIO_SET_MODEM_CTRL = 0x01;
const SIO_SET_FLOW_CTRL = 0x02;
const SIO_SET_BAUD_RATE = 0x03;
const SIO_SET_DATA = 0x04;
const SIO_SET_LATENCY_TIMER = 0x09;

// Every bulk-IN packet from an FTDI chip starts with two modem/line status bytes.
const FTDI_STATUS_BYTES = 2;

export function isSupportedFtdi(device) {
  return device?.vendorId === FTDI_VENDOR_ID && SUPPORTED_FTDI_PRODUCTS.includes(device.productId);
}

// FT232R baud divisor: 3 MHz / baud in 1/8 steps; the fraction is encoded with FTDI's lookup table.
export function ftdiBaudDivisor(baudRate) {
  const fractionCodes = [0, 3, 2, 4, 1, 5, 6, 7];
  const eighths = Math.round((3000000 * 8) / baudRate);
  const integer = Math.floor(eighths / 8);
  const fraction = eighths % 8;

  if (integer < 2) {
    throw new Error(`Baud rate ${baudRate} is too high for this adapter.`);
  }

  const encoded = integer | (fractionCodes[fraction] << 14);
  return { value: encoded & 0xffff, index: (encoded >> 16) & 0xffff };
}

// Removes the status bytes at the start of each max-packet-size chunk.
export function stripFtdiStatus(bytes, packetSize) {
  const payload = [];
  for (let offset = 0; offset < bytes.length; offset += packetSize) {
    const chunk = bytes.subarray(offset + FTDI_STATUS_BYTES, Math.min(offset + packetSize, bytes.length));
    if (chunk.length) {
      payload.push(chunk);
    }
  }

  if (payload.length === 1) {
    return payload[0];
  }

  const merged = new Uint8Array(payload.reduce((total, chunk) => total + chunk.length, 0));
  let position = 0;
  for (const chunk of payload) {
    merged.set(chunk, position);
    position += chunk.length;
  }
  return merged;
}

export class FtdiUsbPort {
  constructor(device) {
    this.device = device;
    this.readable = null;
    this.writable = null;
  }

  getInfo() {
    return { usbVendorId: this.device.vendorId, usbProductId: this.device.productId };
  }

  async open({ baudRate = 115200 } = {}) {
    const device = this.device;
    if (this.readable) {
      throw new DOMException('The port is already open.', 'InvalidStateError');
    }

    try {
      await device.open();
      if (device.configuration === null) {
        await device.selectConfiguration(1);
      }

      const usbInterface = device.configuration.interfaces[0];
      await device.claimInterface(usbInterface.interfaceNumber);

      const endpoints = usbInterface.alternate.endpoints;
      const inEndpoint = endpoints.find((endpoint) => endpoint.direction === 'in' && endpoint.type === 'bulk');
      const outEndpoint = endpoints.find((endpoint) => endpoint.direction === 'out' && endpoint.type === 'bulk');
      if (!inEndpoint || !outEndpoint) {
        throw new Error('This USB device does not expose FTDI bulk endpoints.');
      }

      this.interfaceNumber = usbInterface.interfaceNumber;
      // FTDI addresses interface A as port 1 in control requests.
      const portIndex = this.interfaceNumber + 1;
      const control = (request, value, index = portIndex) =>
        device.controlTransferOut({ requestType: 'vendor', recipient: 'device', request, value, index });

      const divisor = ftdiBaudDivisor(baudRate);
      await control(SIO_RESET, 0);
      await control(SIO_SET_BAUD_RATE, divisor.value, divisor.index);
      await control(SIO_SET_DATA, 0x0008); // 8 data bits, no parity, 1 stop bit
      await control(SIO_SET_FLOW_CTRL, 0); // no flow control
      await control(SIO_SET_MODEM_CTRL, 0x0303); // DTR and RTS high
      await control(SIO_SET_LATENCY_TIMER, 4); // flush small replies quickly

      this.createStreams(inEndpoint, outEndpoint);
    } catch (error) {
      try {
        await device.close();
      } catch (closeError) {
        // Already closed.
      }

      if (error instanceof DOMException) {
        throw error;
      }
      throw new DOMException(error?.message || 'Unable to open the USB serial adapter.', 'NetworkError');
    }
  }

  createStreams(inEndpoint, outEndpoint) {
    const device = this.device;
    const packetSize = inEndpoint.packetSize || 64;
    let cancelled = false;

    this.readable = new ReadableStream({
      pull: async (controller) => {
        // Status-only packets arrive every latency period, so keep reading until real data comes in.
        while (!cancelled) {
          let result;
          try {
            result = await device.transferIn(inEndpoint.endpointNumber, packetSize * 8);
          } catch (error) {
            if (!cancelled) {
              controller.error(new DOMException('The USB serial adapter was disconnected.', 'NetworkError'));
            }
            return;
          }

          if (cancelled) {
            return;
          }

          const bytes = new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength);
          const payload = stripFtdiStatus(bytes, packetSize);
          if (payload.length) {
            controller.enqueue(payload);
            return;
          }
        }
      },
      cancel: () => {
        cancelled = true;
      }
    });

    this.writable = new WritableStream({
      write: async (chunk) => {
        await device.transferOut(outEndpoint.endpointNumber, chunk);
      }
    });
  }

  async close() {
    this.readable = null;
    this.writable = null;

    try {
      await this.device.releaseInterface(this.interfaceNumber ?? 0);
    } catch (error) {
      // The adapter may already be unplugged.
    }

    try {
      await this.device.close();
    } catch (error) {
      // Already closed.
    }
  }
}
