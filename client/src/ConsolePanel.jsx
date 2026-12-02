import { useEffect, useRef, useState } from 'react';
import { saveTextFile } from './platform.js';

const kindLabels = { tx: 'TX', rx: 'RX', urc: 'URC', ok: 'OK', error: 'ERR', info: 'INFO' };

let nextEntryId = 1;

// Turns a log message into a typed console entry. Serial traffic arrives as "TX[iso]\n..." /
// "RX[iso]\n..." / "RX unsolicited[iso]\n..."; everything else is an app event.
export function parseLogEntry(message) {
  const text = String(message ?? '');
  const traffic = /^(TX|RX unsolicited|RX)\[([^\]]+)\]\n([\s\S]*)$/.exec(text);

  if (traffic) {
    const [, label, timestamp, body] = traffic;
    const kind = label === 'TX' ? 'tx' : label === 'RX' ? 'rx' : 'urc';
    const time = new Date(timestamp);
    return { id: nextEntryId++, kind, time: Number.isNaN(time.getTime()) ? new Date() : time, text: body };
  }

  let kind = 'info';
  if (/^Step FAILED|failed|error|could not|unable|rejected|stopped|unplugged|not supported|blocked|no response/i.test(text)) {
    kind = 'error';
  } else if (/^Step OK|completed|validated|reconnected|command mode\.|opened|copied|exported|confirmed/i.test(text)) {
    kind = 'ok';
  }

  return { id: nextEntryId++, kind, time: new Date(), text };
}

const formatTime = (time) => time.toLocaleTimeString([], { hour12: false }) + '.' + String(time.getMilliseconds()).padStart(3, '0');

const entryToText = (entry) => `${formatTime(entry.time)} ${kindLabels[entry.kind].padEnd(4)} ${entry.text}`;

// allowManualCommands: free-form AT input is for admins; technicians only view the log.
function ConsolePanel({ entries, onClear, canSend, onSend, allowManualCommands = true }) {
  const [command, setCommand] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [hideUrc, setHideUrc] = useState(false);
  const [copied, setCopied] = useState(false);
  const boxRef = useRef(null);
  const stickToBottomRef = useRef(true);

  const visibleEntries = hideUrc ? entries.filter((entry) => entry.kind !== 'urc') : entries;

  // Follow new output like a terminal, unless the operator scrolled up to read history.
  useEffect(() => {
    const box = boxRef.current;
    if (box && stickToBottomRef.current) {
      box.scrollTop = box.scrollHeight;
    }
  }, [visibleEntries.length]);

  const handleScroll = () => {
    const box = boxRef.current;
    stickToBottomRef.current = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  };

  const submit = async (event) => {
    event.preventDefault();
    const value = command.trim();
    if (!value || !canSend || isSending) {
      return;
    }

    setIsSending(true);
    stickToBottomRef.current = true;
    try {
      await onSend(value);
    } finally {
      setIsSending(false);
    }
  };

  const logText = () => entries.map(entryToText).join('\n');

  const copyLog = async () => {
    try {
      await navigator.clipboard.writeText(logText());
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (error) {
      // Clipboard can be blocked; Save still works.
    }
  };

  const saveLog = () => {
    saveTextFile(`dtu-console-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`, `${logText()}\n`).catch(() => {
      // Sharing was cancelled or unavailable; Copy still works.
    });
  };

  return (
    <aside className="card console-card" aria-label="Serial console">
      <div className="card-head">
        <div>
          <h2>Serial console</h2>
          <span className="muted">{entries.length} lines</span>
        </div>
        <div className="toolbar">
          <label className="toggle">
            <input type="checkbox" checked={hideUrc} onChange={(event) => setHideUrc(event.target.checked)} />
            Hide URC
          </label>
          <button type="button" className="ghost small" onClick={copyLog} disabled={!entries.length}>{copied ? 'Copied' : 'Copy'}</button>
          <button type="button" className="ghost small" onClick={saveLog} disabled={!entries.length}>Save</button>
          <button type="button" className="ghost small" onClick={onClear} disabled={!entries.length}>Clear</button>
        </div>
      </div>

      <div className="console-box" ref={boxRef} onScroll={handleScroll} role="log" aria-live="polite">
        {visibleEntries.length === 0 ? (
          <p className="console-empty">No serial output yet. Connect the DTU to start.</p>
        ) : (
          visibleEntries.map((entry) => (
            <div key={entry.id} className={`log-line ${entry.kind}`}>
              <span className="log-time">{formatTime(entry.time)}</span>
              <span className="log-kind">{kindLabels[entry.kind]}</span>
              <span className="log-text">{entry.text}</span>
            </div>
          ))
        )}
      </div>

      {allowManualCommands && (
      <form className="command-bar" onSubmit={submit}>
        <span className="prompt" aria-hidden="true">&gt;</span>
        <input
          type="text"
          value={command}
          onChange={(event) => setCommand(event.target.value)}
          placeholder={canSend ? 'Type an AT command, e.g. AT+VER  ( +++ = enter command mode )' : 'Connect the DTU to send commands'}
          aria-label="AT command"
          disabled={!canSend}
          spellCheck={false}
          autoComplete="off"
        />
        <button type="submit" className="small" disabled={!canSend || isSending || !command.trim()}>
          {isSending ? 'Sending…' : 'Send'}
        </button>
      </form>
      )}
    </aside>
  );
}

export default ConsolePanel;
