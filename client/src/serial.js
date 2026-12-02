import { redactSecrets } from './dtuWorkflow.js';

export const dtuStartupCommands = ['AT+DEVINFO'];

export function selectSerialPort(connectedPorts = [], preferredPort = null) {
  const ports = Array.isArray(connectedPorts) ? connectedPorts : [];

  if (preferredPort) {
    const matchedPort = ports.find((port) => port === preferredPort || (preferredPort.path && port?.path === preferredPort.path));
    if (matchedPort) {
      return matchedPort;
    }
  }

  return ports[0] ?? null;
}

async function openPortConnection(port) {
  if (!port) {
    return null;
  }

  if (!(port.readable && port.writable)) {
    await port.open({
      baudRate: 115200,
      dataBits: 8,
      stopBits: 1,
      parity: 'none'
    });
  }

  if (port.readable.locked) {
    throw new DOMException('Serial port is already open in this page. Close it before reconnecting.', 'InvalidStateError');
  }

  const textDecoder = new TextDecoderStream();
  const readableStream = port.readable.pipeTo(textDecoder.writable);
  const reader = textDecoder.readable.getReader();

  return {
    port,
    reader,
    readableStream,
    channel: createAtChannel(port, reader),
    close: async () => {
      // Cancelling the decoder reader aborts the pipe, which releases the lock on port.readable.
      try {
        await reader.cancel();
      } catch (error) {
        // Ignore cancel errors for cleanup.
      }

      try {
        await readableStream;
      } catch (error) {
        // The pipe rejects once cancelled; that is expected.
      }

      try {
        await port.close();
      } catch (error) {
        // Ignore close errors if the port is already closed.
      }
    }
  };
}

export async function openSerialPort({ autoSelect = true, requestUserPort = false, port = null } = {}) {
  // A port object (Web Serial or the WebUSB FTDI wrapper) can be opened directly.
  if (port) {
    return openPortConnection(port);
  }

  if (!('serial' in navigator)) {
    throw new Error('Web Serial API is not supported in this browser.');
  }

  const connectedPorts = await navigator.serial.getPorts().catch(() => []);
  const detectedPort = selectSerialPort(connectedPorts);

  if (detectedPort && autoSelect) {
    return openPortConnection(detectedPort);
  }

  if (!requestUserPort) {
    return null;
  }

  const selectedPort = await navigator.serial.requestPort();
  return openPortConnection(selectedPort);
}

export async function closeSerialPort(port) {
  if (!port) {
    return;
  }

  // A connection bundle from openSerialPort owns the piped reader, so let it tear down.
  if (port.reader && typeof port.close === 'function') {
    await port.close();
    return;
  }

  try {
    if (port.readable && port.readable.locked) {
      const reader = port.readable.getReader();
      await reader.cancel();
      reader.releaseLock();
    }

    if (port.writable && port.writable.locked) {
      const writer = port.writable.getWriter();
      writer.releaseLock();
    }

    if (port.readable || port.writable) {
      await port.close();
    }
  } catch (error) {
    // Ignore cleanup errors if the port is already closed.
  }
}

export function parseDtuInfoResponse(responseText = '') {
  const normalized = String(responseText || '').trim();
  if (!normalized) {
    return null;
  }

  const info = {};
  const lines = normalized.split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed === 'OK' || trimmed.startsWith('RX[') || trimmed.startsWith('TX[')) {
      continue;
    }

    const cleaned = trimmed.replace(/^AT\+DEVINFO\s*$/i, '').trim();
    if (!cleaned) {
      continue;
    }

    const match = cleaned.match(/^(?:\+)?([A-Z0-9_]+)\s*(?:[:=]|\s+)\s*(.*)$/i);
    if (match) {
      const [, key, value] = match;
      info[key.toUpperCase()] = value.trim();
      continue;
    }

    const fallbackMatch = cleaned.match(/^(module|version|imei|decrypt|build|sn)\s*(?:[:=]|\s+)\s*(.*)$/i);
    if (fallbackMatch) {
      const [, key, value] = fallbackMatch;
      info[key.toUpperCase()] = value.trim();
    }
  }

  const versionValue = info.VERSION || info['SW VERSION'] || info['FIRMWARE'];
  const imeiValue = info.IMEI || info['IMEI NUMBER'];

  if (!info.MODULE && !versionValue && !imeiValue) {
    return null;
  }

  return {
    module: info.MODULE || '',
    version: versionValue || '',
    imei: imeiValue || '',
    decrypt: info.DECRYPT || '',
    build: info.BUILD || '',
    sn: info.SN || info.SERIAL || info.SERIALNO || info.SERIAL_NO || ''
  };
}

// DTU firmwares differ on the AT line terminator; +ERROR:CMD_FORMAT means the framing was rejected.
export const dtuLineEndings = ['\r\n', '\r'];
let preferredLineEnding = dtuLineEndings[0];


const responseLines = (text) => String(text || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

// Match whole lines so base64 payloads (CSR, certificates) cannot be mistaken for a result code.
// Accepts plain and prefixed result codes: ERROR, +ERROR:CMD_FORMAT, +CME ERROR: 3, +MQS_CA: ERROR, +ERR=-1.
const errorLinePattern = /^(\+[A-Z0-9_]+:\s*)?\+?(CM[ES] )?(ERROR|ERR)\b/i;
// Accepts OK, +OK, +ok, +ok=value, +MQS_CA: OK, +MQS_CA:SUCCESS.
const okLinePattern = /^(\+[A-Z0-9_]+:\s*)?\+?(OK|SUCCESS)(=.*)?$/i;

// Base64 inside a PEM block (CSR, certificate) can contain "ERR", "OK" or "FAIL" by chance, so
// result codes are only looked for outside BEGIN/END blocks; an unfinished block runs to the end.
const withoutPemBlocks = (text) =>
  String(text || '').replace(/-----BEGIN [^-\r\n]+-----[\s\S]*?(?:-----END [^-\r\n]+-----|$)/g, '');

// "+ERROR:CMD_LENGTH" / "+ERROR:CMD_FORMAT" right AFTER an OK is noise: the DTU accepted the
// command, then complained about the leftover line ending. The vendor tool shows the same
// (AT+DOWNLOAD worked with it, 2026-11-06; AT+MQS_GENKEY on V4.2.6, 2026-11-23). The read can
// stop mid-line ("+ERROR:CMD_FORMA"), so any CMD_LEN… / CMD_FOR… prefix counts.
const trailingNoisePattern = /^\+ERROR:CMD_(LEN|FOR)[A-Z]*$/i;

export function isErrorResponse(text) {
  const lines = responseLines(withoutPemBlocks(text));
  const okIndex = lines.findIndex((line) => okLinePattern.test(line));
  return lines.some((line, index) => errorLinePattern.test(line)
    && !(okIndex >= 0 && index > okIndex && trailingNoisePattern.test(line)));
}

export function hasFinalResult(text) {
  return isErrorResponse(text) || responseLines(withoutPemBlocks(text)).some((line) => okLinePattern.test(line));
}

const lateFailurePattern = /\b(FAIL|FAILED|FAILURE)\b/i;

// One channel per open connection: commands run one at a time and share a single in-flight read,
// so a timed-out read can never swallow the reply to the next command.
export function createAtChannel(port, reader) {
  const decoder = new TextDecoder();
  let pendingRead = null;
  let streamClosed = false;
  let commandMode = false;
  let queue = Promise.resolve();

  let pendingTasks = 0;
  const enqueue = (task) => {
    pendingTasks += 1;
    const run = queue.then(task).finally(() => {
      pendingTasks -= 1;
    });
    queue = run.catch(() => {});
    return run;
  };

  const writeRaw = async (text) => {
    const writer = port.writable.getWriter();
    try {
      await writer.write(new TextEncoder().encode(text));
    } finally {
      writer.releaseLock();
    }
  };

  const decodeChunk = (chunk) => {
    if (typeof chunk === 'string') {
      return chunk;
    }

    if (chunk instanceof Uint8Array || chunk instanceof ArrayBuffer) {
      return decoder.decode(chunk, { stream: true });
    }

    return '';
  };

  const readChunk = async (timeoutMs) => {
    if (!pendingRead) {
      // A lost port (DTU reset, cable pulled) rejects the read; treat that as end of stream.
      pendingRead = reader.read().catch(() => ({ value: undefined, done: true }));
    }

    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), Math.max(timeoutMs, 0));
    });

    try {
      const result = await Promise.race([pendingRead, timeout]);
      // Only clear the in-flight read once its result has actually been consumed.
      if (result) {
        pendingRead = null;
      }
      return result;
    } finally {
      clearTimeout(timer);
    }
  };

  const collect = async (timeoutMs, isComplete = () => false) => {
    let text = '';
    const started = Date.now();

    while (!streamClosed && Date.now() - started < timeoutMs) {
      const result = await readChunk(timeoutMs - (Date.now() - started));
      if (!result) {
        break;
      }

      if (result.value) {
        text += decodeChunk(result.value);
      }

      if (result.done) {
        streamClosed = true;
        break;
      }

      if (isComplete(text)) {
        break;
      }
    }

    return text;
  };

  const logResponse = (onMessage, text, label = 'RX') => {
    const lines = responseLines(redactSecrets(text));
    if (lines.length) {
      onMessage(`${label}[${new Date().toISOString()}]\n${lines.join('\n')}`);
    }
  };

  // displayCommand lets callers mask secrets (e.g. MQTT passwords) in logs and error messages.
  // liveOutput logs reply lines as they arrive, for long commands such as AT+DOWNLOAD.
  const exchangeOnce = async (command, { lineEnding = preferredLineEnding, timeoutMs = 5000, settleMs = 0, drainMs = 50, onMessage = () => {}, displayCommand = command, liveOutput = false, firstByteTimeoutMs = 8000, untilLine = null, untilTimeoutMs = 60000 }) => {
    if (streamClosed) {
      return { command: displayCommand, ok: false, timedOut: false, response: '', error: 'Serial connection is closed.' };
    }

    // Anything already waiting in the buffer is unsolicited output (boot banner, OTA progress, URCs).
    if (drainMs > 0) {
      logResponse(onMessage, await collect(drainMs), 'RX unsolicited');
    }

    onMessage(`TX[${new Date().toISOString()}]\n${displayCommand}`);
    await writeRaw(`${command}${lineEnding}`);
    const sentAt = Date.now();

    // If the DTU echoes the command, keep the masked form in logs too.
    const mask = (value) => (displayCommand === command ? value : value.split(command).join(displayCommand));

    let loggedUpTo = 0;
    const logCompleteLines = (value, final = false) => {
      const end = final ? value.length : value.lastIndexOf('\n') + 1;
      if (end > loggedUpTo) {
        logResponse(onMessage, mask(value.slice(loggedUpTo, end)));
        loggedUpTo = end;
      }
    };

    // A DTU in command mode answers within a few seconds even for long commands (AT+DOWNLOAD
    // replies OK in ~3.5 s). Total silence means it is not listening, so stop early instead of
    // waiting out a long timeout; the full timeout only applies once the DTU has started replying.
    // untilLine (e.g. "Start") also ends the wait on its own: AT+MINIFOTA answers only "Start",
    // ~96 s after the command, with no OK (2026-11-23).
    const hasUntilLine = (value) => Boolean(untilLine) && responseLines(withoutPemBlocks(value)).some((line) => untilLine.test(line));
    const finished = (value) => hasFinalResult(value) || hasUntilLine(value);
    const firstByteWindowMs = Math.min(firstByteTimeoutMs, timeoutMs);
    let text = await collect(firstByteWindowMs, (value) => value.length > 0);
    if (text && !finished(text)) {
      if (liveOutput) {
        logCompleteLines(text);
      }
      const head = text;
      text += await collect(Math.max(timeoutMs - (Date.now() - sentAt), 0), (value) => {
        if (liveOutput) {
          logCompleteLines(head + value);
        }
        return finished(head + value);
      });
    }

    // untilLine: after OK, keep listening for a follow-up line (e.g. "Start" after AT+DOWNLOAD).
    // Stops early on a reported failure.
    let reachedLine = hasUntilLine(text);
    if (untilLine && hasFinalResult(text) && !isErrorResponse(text)) {
      if (!reachedLine) {
        const head = text;
        text += await collect(untilTimeoutMs, (value) => {
          if (liveOutput) {
            logCompleteLines(head + value);
          }
          return hasUntilLine(head + value) || lateFailurePattern.test(withoutPemBlocks(head + value));
        });
        reachedLine = hasUntilLine(text);
      }
    }

    // Long-running commands can answer OK and report a failure a moment later.
    if (settleMs > 0 && hasFinalResult(text) && !isErrorResponse(text)) {
      text += await collect(settleMs, (value) => {
        if (liveOutput) {
          logCompleteLines(text + value);
        }
        return false;
      });
    }

    logCompleteLines(text, true);
    text = mask(text);

    const response = redactSecrets(text).trim();
    const timedOut = !hasFinalResult(text) && !reachedLine;
    const failed = isErrorResponse(text) || lateFailurePattern.test(withoutPemBlocks(response));
    const ok = !timedOut && !failed;

    let error = null;
    if (failed) {
      error = `DTU reported an error for ${displayCommand}: ${responseLines(response).slice(-2).join(' ')}`;
    } else if (timedOut) {
      error = response
        ? `No OK/ERROR from the DTU for ${displayCommand} within ${Math.round(timeoutMs / 1000)}s. DTU replied: ${responseLines(response).slice(-3).join(' | ')}`
        : `No response from the DTU for ${displayCommand} within ${Math.round(firstByteWindowMs / 1000)}s.`;
    }

    return { command: displayCommand, ok, timedOut, response, error, lineEnding, reachedLine };
  };

  // The DTU only takes AT commands in command mode: send "+++" (no terminator), it answers "a",
  // send "a", it answers "+ok". It drops back to transparent mode after a reboot.
  const handshakeOnce = async ({ onMessage = () => {}, guardMs = 300, timeoutMs = 1500 } = {}) => {
    if (streamClosed) {
      return { ok: false, response: '', error: 'Serial connection is closed.' };
    }

    // Keep the line quiet before +++ so the DTU sees it as an escape sequence, not data.
    logResponse(onMessage, await collect(guardMs), 'RX unsolicited');

    onMessage(`TX[${new Date().toISOString()}]\n+++`);
    await writeRaw('+++');
    const isAck = (text) => responseLines(text).some((line) => /^a$/i.test(line) || /^\+ok\b/i.test(line));
    const ack = await collect(timeoutMs, isAck);
    logResponse(onMessage, ack);

    if (responseLines(ack).some((line) => /^\+ok\b/i.test(line))) {
      commandMode = true;
      return { ok: true, response: ack.trim() };
    }

    if (!isAck(ack)) {
      // No "a": most likely already in command mode. Terminate the stray "+++" so it cannot
      // prefix the next command, and discard whatever the DTU says about it.
      await writeRaw(preferredLineEnding);
      await collect(300);
      commandMode = true;
      return { ok: false, response: ack.trim(), error: 'No "a" reply to +++; the DTU may already be in command mode.' };
    }

    onMessage(`TX[${new Date().toISOString()}]\na`);
    await writeRaw('a');
    const confirm = await collect(timeoutMs, (text) => /\+ok/i.test(text) || isErrorResponse(text));
    logResponse(onMessage, confirm);

    if (/\+ok/i.test(confirm)) {
      commandMode = true;
      return { ok: true, response: confirm.trim() };
    }

    return { ok: false, response: confirm.trim(), error: 'DTU did not confirm command mode with +ok.' };
  };

  // CMD_FORMAT means the DTU did not run the command, so it is safe to retry: first re-enter
  // command mode, then try the other line terminator.
  const exchange = async (command, options) => {
    const first = await exchangeOnce(command, options);
    const onMessage = options.onMessage || (() => {});

    // Total silence: the DTU has most likely dropped out of AT command mode, so the command was
    // never executed. Re-enter command mode and send it once more.
    if (first.timedOut && !first.response && options.retryOnSilence !== false && !streamClosed) {
      onMessage('No reply from the DTU; it may have left AT command mode. Re-entering command mode (+++ / a) and retrying.');
      const handshake = await handshakeOnce({ onMessage });
      if (!handshake.ok) {
        return first;
      }
      return exchangeOnce(command, { ...options, lineEnding: first.lineEnding, drainMs: 0 });
    }

    if (first.ok || options.retryOnFormatError === false || !/CMD_FORMAT/i.test(first.response)) {
      return first;
    }

    onMessage('DTU answered CMD_FORMAT; re-entering command mode (+++ / a) and retrying.');
    const handshake = await handshakeOnce({ onMessage });
    if (handshake.ok) {
      const retry = await exchangeOnce(command, { ...options, lineEnding: first.lineEnding, drainMs: 0 });
      if (!/CMD_FORMAT/i.test(retry.response)) {
        return retry;
      }
    }

    for (const lineEnding of dtuLineEndings.filter((ending) => ending !== first.lineEnding)) {
      onMessage(`DTU answered CMD_FORMAT; retrying ${options.displayCommand || command} with ${lineEnding === '\r' ? 'CR' : 'CRLF'} line ending.`);
      const retry = await exchangeOnce(command, { ...options, lineEnding, drainMs: 150 });
      if (!/CMD_FORMAT/i.test(retry.response)) {
        if (retry.ok) {
          preferredLineEnding = lineEnding;
        }
        return retry;
      }
    }

    return first;
  };

  return {
    send(command, options = {}) {
      return enqueue(() => exchange(command, options));
    },
    // While no command is running, read and log anything the DTU sends on its own (download
    // progress, reboot banners) instead of waiting for the next command to drain it.
    startIdleMonitor(onMessage, intervalMs = 1000) {
      const timer = setInterval(() => {
        if (pendingTasks === 0 && !streamClosed) {
          enqueue(async () => logResponse(onMessage, await collect(200), 'RX unsolicited'));
        }
      }, intervalMs);
      return () => clearInterval(timer);
    },
    enterCommandMode(options = {}) {
      return enqueue(() => handshakeOnce(options));
    },
    // Call after AT+REBOOT or a firmware update: the DTU restarts in transparent mode.
    markCommandModeLost() {
      commandMode = false;
    },
    get commandMode() {
      return commandMode;
    },
    get closed() {
      return streamClosed;
    }
  };
}

export async function runDtuStartupCommands(port, reader, onMessage = () => {}, { responseTimeoutMs = 1800, channel = null, handshake = false } = {}) {
  if (!port || !reader || !port.writable) {
    return { success: false, error: 'Port not ready' };
  }

  const atChannel = channel || createAtChannel(port, reader);

  if (handshake && !atChannel.commandMode) {
    const result = await atChannel.enterCommandMode({ onMessage });
    if (result.ok) {
      onMessage('DTU is in AT command mode.');
    } else if (result.error) {
      onMessage(result.error);
    }
  }
  const lineEndings = [preferredLineEnding, ...dtuLineEndings.filter((ending) => ending !== preferredLineEnding)];
  let response = '';

  for (const command of dtuStartupCommands) {
    for (const [attempt, lineEnding] of lineEndings.entries()) {
      if (atChannel.closed) {
        break;
      }

      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }

      const result = await atChannel.send(command, {
        lineEnding,
        timeoutMs: responseTimeoutMs,
        // Drop late bytes from a rejected attempt before retrying.
        drainMs: attempt === 0 ? 0 : 150,
        retryOnFormatError: false,
        retryOnSilence: false,
        // "+DECRYPT:OK" in the middle of the reply looks like a final OK; read on to the plain
        // OK so the lines after it (+BUILD, +SN) are not cut off when the reply arrives in
        // small chunks, as over Android USB (2026-11-26).
        untilLine: /^OK$/i,
        untilTimeoutMs: 3000,
        onMessage
      });
      response = result.response;

      const parsedInfo = parseDtuInfoResponse(response);
      if (parsedInfo) {
        preferredLineEnding = lineEnding;
        return { success: true, info: parsedInfo, response, lineEnding };
      }

      // Only a framing rejection is worth retrying with another terminator.
      if (!isErrorResponse(response)) {
        break;
      }
    }

    // The DTU may have rebooted into transparent mode; handshake again on the next attempt.
    atChannel.markCommandModeLost();

    if (isErrorResponse(response)) {
      return {
        success: false,
        command,
        response,
        error: `DTU rejected ${command} (${response}) with both CRLF and CR line endings.`
      };
    }
  }

  return { success: false, response, error: 'No DTU device info returned' };
}
