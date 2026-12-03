import {
  AvrSimulator,
  BoardId,
  MultiMcuBoardSpec,
  MultiMcuSimulator,
  PartInstance,
  SimSnapshot,
  UNO_CLOCK_HZ,
  Wire,
} from '@ardusim/sim-core';
import { PART_MANIFEST_MAP } from '@ardusim/parts';

export type WorkerInMessage =
  | {
      type: 'start';
      sessionId: number;
      mcus: MultiMcuBoardSpec[];
      parts: PartInstance[];
      wires: Wire[];
      pressedButtons: string[];
      pressedKeypadKeys: string[];
    }
  | {
      type: 'updateCircuit';
      parts: PartInstance[];
      wires: Wire[];
      pressedButtons: string[];
      pressedKeypadKeys: string[];
    }
  | {
      type: 'setInputs';
      pressedButtons: string[];
      pressedKeypadKeys: string[];
    }
  | { type: 'serialInput'; mcuPartId: string; text: string }
  | { type: 'btInput'; partId: string; text: string }
  | { type: 'btClear'; partId: string }
  | { type: 'stop' };

export type WorkerOutMessage =
  | { type: 'snapshot'; sessionId: number; snapshot: SimSnapshot }
  | { type: 'serial'; sessionId: number; mcuPartId: string; text: string }
  | { type: 'error'; sessionId: number; message: string };

let singleSim: AvrSimulator | null = null;
let multiSim: MultiMcuSimulator | null = null;
let timerId: ReturnType<typeof setTimeout> | null = null;
let lastWallTime = 0;
let activeSessionId = 0;
const serialChunks = new Map<string, string>();
const serialDecoders = new Map<string, TextDecoder>();

function stopLoop(): void {
  if (timerId !== null) {
    clearTimeout(timerId);
    timerId = null;
  }
  if (singleSim) {
    singleSim.setRunning(false);
    singleSim = null;
  }
  if (multiSim) {
    multiSim.setRunning(false);
    multiSim = null;
  }
  serialChunks.clear();
  serialDecoders.clear();
}

self.onmessage = (event: MessageEvent<WorkerInMessage>) => {
  const msg = event.data;

  if (msg.type === 'stop') {
    activeSessionId = 0;
    stopLoop();
    return;
  }

  if (msg.type === 'updateCircuit') {
    const active = multiSim ?? singleSim;
    if (active) {
      active.setCircuit(
        msg.parts,
        msg.wires,
        PART_MANIFEST_MAP,
        new Set(msg.pressedButtons),
        new Set(msg.pressedKeypadKeys)
      );
    }
    return;
  }

  if (msg.type === 'setInputs') {
    (multiSim ?? singleSim)?.setInputs(
      new Set(msg.pressedButtons),
      new Set(msg.pressedKeypadKeys)
    );
    return;
  }

  if (msg.type === 'serialInput') {
    if (multiSim) multiSim.queueSerialInput(msg.mcuPartId, msg.text);
    else if (singleSim) singleSim.queueSerialInput(msg.text);
    return;
  }

  if (msg.type === 'btInput') {
    (multiSim ?? singleSim)?.sendBluetoothMessage(msg.partId, msg.text);
    return;
  }

  if (msg.type === 'btClear') {
    (multiSim ?? singleSim)?.clearBluetoothLog(msg.partId);
    return;
  }

  if (msg.type === 'start') {
    stopLoop();
    activeSessionId = msg.sessionId;
    if (msg.mcus.length === 0) return;
    const mySessionId = msg.sessionId;
    try {
      const appendByte = (mcuPartId: string, byte: number) => {
        let decoder = serialDecoders.get(mcuPartId);
        if (!decoder) {
          // Streaming decode so multi-byte UTF-8 (e.g. "°" printed over Serial)
          // stays intact across byte-at-a-time callbacks.
          decoder = new TextDecoder('utf-8');
          serialDecoders.set(mcuPartId, decoder);
        }
        const text = decoder.decode(new Uint8Array([byte]), { stream: true });
        if (text.length > 0) {
          serialChunks.set(mcuPartId, (serialChunks.get(mcuPartId) ?? '') + text);
        }
      };

      if (msg.mcus.length === 1) {
        const m = msg.mcus[0];
        singleSim = new AvrSimulator(m.hex, {
          board: m.board as BoardId,
          mcuPartId: m.partId,
          onSerialByte: (byte) => appendByte(m.partId, byte),
        });
        singleSim.setCircuit(
          msg.parts,
          msg.wires,
          PART_MANIFEST_MAP,
          new Set(msg.pressedButtons),
          new Set(msg.pressedKeypadKeys)
        );
        singleSim.setRunning(true);
      } else {
        multiSim = new MultiMcuSimulator(msg.mcus, {
          onSerialByte: (mcuPartId, byte) => appendByte(mcuPartId, byte),
        });
        multiSim.setCircuit(
          msg.parts,
          msg.wires,
          PART_MANIFEST_MAP,
          new Set(msg.pressedButtons),
          new Set(msg.pressedKeypadKeys)
        );
        multiSim.setRunning(true);
      }

      lastWallTime = performance.now();
      let maxDtMs = 45;

      const tick = () => {
        timerId = null;
        if (activeSessionId !== mySessionId) return;
        const active = multiSim ?? singleSim;
        if (!active) return;
        try {
          const tickStart = performance.now();
          const dtMs = Math.min(maxDtMs, Math.max(8, tickStart - lastWallTime));
          lastWallTime = tickStart;

          const cycles = Math.round((dtMs / 1000) * UNO_CLOCK_HZ);
          const snapshot = active.stepCycles(cycles);

          for (const [mcuPartId, text] of serialChunks.entries()) {
            if (text.length > 0) {
              self.postMessage({
                type: 'serial',
                sessionId: mySessionId,
                mcuPartId,
                text,
              } satisfies WorkerOutMessage);
            }
          }
          serialChunks.clear();
          self.postMessage({ type: 'snapshot', sessionId: mySessionId, snapshot } satisfies WorkerOutMessage);

          const elapsedWall = performance.now() - tickStart;
          // Soften simulation slice on slow mobile CPUs so worker inbox stays responsive
          maxDtMs = elapsedWall > 22 ? Math.max(16, Math.round(maxDtMs * 0.85)) : Math.min(45, maxDtMs + 2);
          if (activeSessionId === mySessionId) {
            const nextDelay = Math.max(4, Math.round(33 - elapsedWall));
            timerId = setTimeout(tick, nextDelay);
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Simulation step failed';
          self.postMessage({ type: 'error', sessionId: mySessionId, message } satisfies WorkerOutMessage);
          stopLoop();
        }
      };

      timerId = setTimeout(tick, 0);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to start AVR simulation';
      self.postMessage({ type: 'error', sessionId: mySessionId, message } satisfies WorkerOutMessage);
      stopLoop();
    }
  }
};
