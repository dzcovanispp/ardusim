import { useSyncExternalStore } from 'react';
import type { SimSnapshot } from '@ardusim/sim-core';

const CLOCK_INTERVAL_MS = 100;

let latestSnapshot: SimSnapshot | null = null;
let committedSnapshot: SimSnapshot | null = null;
let committedClockMs: number | null = null;
let lastClockNotify = 0;
let rafId: number | null = null;

const listeners = new Set<() => void>();
const clockListeners = new Set<() => void>();

function notifyListeners(set: Set<() => void>): void {
  for (const listener of set) {
    listener();
  }
}

function flush(): void {
  rafId = null;
  committedSnapshot = latestSnapshot;
  notifyListeners(listeners);

  if (latestSnapshot !== null) {
    const now = performance.now();
    if (committedClockMs === null || now - lastClockNotify >= CLOCK_INTERVAL_MS) {
      committedClockMs = latestSnapshot.timeMs;
      lastClockNotify = now;
      notifyListeners(clockListeners);
    }
  }
}

export const simSnapshotStore = {
  push(snapshot: SimSnapshot): void {
    latestSnapshot = snapshot;
    if (rafId === null) {
      rafId = requestAnimationFrame(flush);
    }
  },

  clear(): void {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    const hadData =
      latestSnapshot !== null || committedSnapshot !== null || committedClockMs !== null;
    latestSnapshot = null;
    committedSnapshot = null;
    committedClockMs = null;
    lastClockNotify = 0;
    if (hadData) {
      notifyListeners(listeners);
      notifyListeners(clockListeners);
    }
  },

  getSnapshot(): SimSnapshot | null {
    return committedSnapshot;
  },

  getLatestSnapshot(): SimSnapshot | null {
    return latestSnapshot;
  },

  getClockTimeMs(): number | null {
    return committedClockMs;
  },

  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },

  subscribeClock(listener: () => void): () => void {
    clockListeners.add(listener);
    return () => {
      clockListeners.delete(listener);
    };
  },
};

const noopSubscribe = () => () => {};
const getNullSnapshot = () => null;

export function useSimSnapshot(enabled = true): SimSnapshot | null {
  return useSyncExternalStore(
    enabled ? simSnapshotStore.subscribe : noopSubscribe,
    enabled ? simSnapshotStore.getSnapshot : getNullSnapshot,
    getNullSnapshot
  );
}

export function useSimClockMs(): number | null {
  return useSyncExternalStore(
    simSnapshotStore.subscribeClock,
    simSnapshotStore.getClockTimeMs,
    getNullSnapshot
  );
}
