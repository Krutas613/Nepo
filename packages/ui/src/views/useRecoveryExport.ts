/** "Export last good snapshot" after a crash: rebuilds it by replay, then downloads it. */
import { useRef, useState } from 'react';
import { useGameStore } from '../sim/hooks.js';
import { downloadText } from '../util/download.js';

export function useRecoveryExport(): {
  busy: boolean;
  status: string;
  run: (filename: string) => void;
} {
  const store = useGameStore();
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const run = (filename: string): void => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setStatus('Rebuilding the last good day…');
    store
      .recoverSnapshot((tick) => {
        setStatus(`Rebuilding the last good day: at day ${String(tick)}…`);
      })
      .then((text) => {
        downloadText(filename, text);
        setStatus('Snapshot exported.');
      })
      .catch(() => {
        setStatus('Could not rebuild it. Export the last new game, load or save instead.');
      })
      .finally(() => {
        running.current = false;
        setBusy(false);
      });
  };
  return { busy, status, run };
}
