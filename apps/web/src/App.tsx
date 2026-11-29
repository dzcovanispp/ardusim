import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BoardId,
  CircuitDiagram,
  MultiMcuBoardSpec,
  PartInstance,
  PinRef,
  Point,
  SimSnapshot,
  Wire,
  autoTidyCircuit,
  autoTidyWires,
  autoWireFromSketch,
  buildNetlist,
  isMcuBoardType,
  parseIntelHex,
  pickWireColor,
  pinKey,
} from '@ardusim/sim-core';
import { PART_MANIFEST_MAP } from '@ardusim/parts';
import { CanvasToolMode, CircuitCanvas } from './canvas/CircuitCanvas';
import { isLiveInteractivePart } from './canvas/LivePartControlBar';
import { CodeEditor } from './editor/CodeEditor';
import { STARTER_TEMPLATES } from './examples/templates';
import { Lang, MESSAGES } from './i18n/messages';
import { PartInspector } from './panels/PartInspector';
import { PartPickerSheet } from './panels/PartPickerSheet';
import { ProjectMenu } from './panels/ProjectMenu';
import { SerialMonitor } from './panels/SerialMonitor';
import { simSnapshotStore, useSimClockMs } from './sim/simSnapshotStore';
import {
  deleteProjectFromDb,
  getCachedHex,
  listSavedProjects,
  loadWorkspaceDraft,
  saveCachedHex,
  saveProjectToDb,
  saveWorkspaceDraft,
} from './store/storage';
import { exportWiringImage } from './utils/exportWiring';
import type { WorkerInMessage, WorkerOutMessage } from './workers/sim.worker';

const COMPILER_BASE = ((import.meta.env.VITE_COMPILER_URL as string | undefined) || '').trim().replace(/\/+$/, '');
const MIN_INPUT_HOLD_MS = 80;

const SimClock: React.FC = React.memo(() => {
  const timeMs = useSimClockMs();
  return (
    <span className="status-time">
      {timeMs !== null ? `${(timeMs / 1000).toFixed(2)}s` : '0.00s'}
    </span>
  );
});

interface CircuitHistoryState {
  board: BoardId;
  parts: PartInstance[];
  wires: Wire[];
  hasManualLayout: boolean;
}

interface CopiedPartData {
  type: string;
  rotation: PartInstance['rotation'];
  flipX?: boolean;
  flipY?: boolean;
  props: Record<string, unknown>;
  origin: Point;
}

function makeId(prefix: string): string {
  return `${prefix}${Math.random().toString(36).slice(2, 7)}`;
}

function downloadText(filename: string, content: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function isLocalCompilerUrl(url: string): boolean {
  if (!url) return true;
  try {
    const host = new URL(url).hostname;
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      host.startsWith('192.168.') ||
      host.startsWith('10.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    );
  } catch {
    return true;
  }
}

function triggerCompilerWake(baseUrl: string): void {
  try {
    const { hostname } = new URL(baseUrl);
    const m = hostname.match(/^([^.]+)\.containers\.(snapdeploy\.(?:app|dev))$/);
    if (m) {
      fetch(`https://snapdeploy.dev/api/public/wake/${encodeURIComponent(m[1])}`, {
        method: 'POST',
      })
        .then((res) => {
          if (!res.ok) throw new Error('wake failed');
        })
        .catch(() => {
          fetch(`${baseUrl}/api/health`, { mode: 'no-cors' }).catch(() => {});
        });
      return;
    }
  } catch {
    // fallback below
  }
  fetch(`${baseUrl}/api/health`, { mode: 'no-cors' }).catch(() => {});
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

function tidyUnroutedWires(parts: PartInstance[], wires: Wire[]): Wire[] {
  if (wires.length === 0 || wires.every((w) => Array.isArray(w.waypoints) && w.waypoints.length > 0)) {
    return wires;
  }
  const tidiedAll = autoTidyWires(parts, wires, PART_MANIFEST_MAP);
  return wires.map((w) => {
    if (Array.isArray(w.waypoints) && w.waypoints.length > 0) return w;
    return tidiedAll.find((tw) => tw.id === w.id) ?? w;
  });
}

function sanitizeImportedDiagram(raw: unknown): { parts: PartInstance[]; wires: Wire[] } | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.parts) || !Array.isArray(obj.wires)) return null;

  const validRotations = new Set([0, 90, 180, 270]);
  const parts: PartInstance[] = [];
  for (const item of obj.parts) {
    if (!item || typeof item !== 'object') return null;
    const p = item as Record<string, unknown>;
    if (typeof p.id !== 'string' || !p.id || typeof p.type !== 'string' || !p.type) return null;
    if (typeof p.x !== 'number' || !Number.isFinite(p.x) || typeof p.y !== 'number' || !Number.isFinite(p.y)) {
      return null;
    }
    const rotation = (validRotations.has(Number(p.rotation)) ? Number(p.rotation) : 0) as PartInstance['rotation'];
    const props = p.props && typeof p.props === 'object' && !Array.isArray(p.props)
      ? (p.props as Record<string, unknown>)
      : {};
    parts.push({
      id: p.id,
      type: p.type,
      x: p.x,
      y: p.y,
      rotation,
      flipX: p.flipX === true ? true : undefined,
      flipY: p.flipY === true ? true : undefined,
      props,
    });
  }

  const wires: Wire[] = [];
  for (const item of obj.wires) {
    if (!item || typeof item !== 'object') return null;
    const w = item as Record<string, unknown>;
    const from = w.from as Record<string, unknown> | undefined;
    const to = w.to as Record<string, unknown> | undefined;
    if (
      typeof w.id !== 'string' ||
      !w.id ||
      !from ||
      typeof from.partId !== 'string' ||
      typeof from.pinId !== 'string' ||
      !to ||
      typeof to.partId !== 'string' ||
      typeof to.pinId !== 'string'
    ) {
      return null;
    }
    let waypoints: Point[] | undefined;
    if (Array.isArray(w.waypoints)) {
      const validPts: Point[] = [];
      for (const pt of w.waypoints) {
        if (!pt || typeof pt !== 'object') return null;
        const { x, y } = pt as Record<string, unknown>;
        if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
          return null;
        }
        validPts.push({ x, y });
      }
      if (validPts.length > 0) waypoints = validPts;
    }
    wires.push({
      id: w.id,
      from: { partId: from.partId, pinId: from.pinId },
      to: { partId: to.partId, pinId: to.pinId },
      color: typeof w.color === 'string' && w.color ? w.color : '#0F6660',
      waypoints,
    });
  }

  return { parts, wires };
}

function isJsonResponse(res: Response): boolean {
  return (res.headers.get('content-type') || '').toLowerCase().includes('application/json');
}

async function compileWithWakeRetry(
  board: BoardId,
  sketch: string,
  onWaking: (elapsedSec: number) => void,
  signal?: AbortSignal
): Promise<Response> {
  const postCompile = () =>
    fetchWithTimeout(
      `${COMPILER_BASE}/api/compile`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ board, sketch }),
      },
      45_000,
      signal
    );

  try {
    const first = await postCompile();
    if (isJsonResponse(first)) return first;
  } catch {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (isLocalCompilerUrl(COMPILER_BASE) || navigator.onLine === false) throw new Error('offline');
  }

  // Only poll wake-up for remote cloud compilers (SnapDeploy / Render / HF) that sleep on idle
  if (isLocalCompilerUrl(COMPILER_BASE) || navigator.onLine === false) {
    throw new Error('offline');
  }

  const startedAt = Date.now();
  const maxWaitMs = 130_000;
  // Trigger wake-up via SnapDeploy public wake API when applicable, else no-cors GET
  triggerCompilerWake(COMPILER_BASE);

  while (Date.now() - startedAt < maxWaitMs) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    onWaking(Math.max(1, Math.round((Date.now() - startedAt) / 1000)));
    await new Promise<void>((resolve, reject) => {
      const id = window.setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, 4000);
      const onAbort = () => {
        window.clearTimeout(id);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      if (signal) {
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }
    });
    try {
      const health = await fetchWithTimeout(`${COMPILER_BASE}/api/health`, {}, 12_000, signal);
      if (health.ok && isJsonResponse(health)) {
        const res = await postCompile();
        if (isJsonResponse(res)) return res;
      }
    } catch {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      // Container still booting; retry until timeout
    }
  }
  throw new Error('offline');
}

function createDefaultBoardPart(board: BoardId): PartInstance {
  return {
    id: 'mcu1',
    type: board,
    x: 48,
    y: 156,
    rotation: 0,
    props: {},
  };
}

function createBlankDiagram(lang: Lang, board: BoardId = 'arduino-uno'): CircuitDiagram {
  return {
    version: 1,
    id: makeId('proj-'),
    name: lang === 'id' ? 'Proyek Baru' : 'Untitled Project',
    board,
    parts: [createDefaultBoardPart(board)],
    wires: [],
    sketch: '',
    updatedAt: Date.now(),
  };
}

function isDesktopViewport(): boolean {
  return typeof window !== 'undefined' && window.innerWidth >= 1100 && window.innerHeight > 540;
}

export const App: React.FC = () => {
  const [lang, setLang] = useState<Lang>(() => {
    const saved = localStorage.getItem('ardusim_lang');
    return saved === 'en' || saved === 'id' ? saved : 'id';
  });
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('ardusim_theme');
    return saved === 'dark' ? 'dark' : 'light';
  });

  const [initialDraft] = useState(() => loadWorkspaceDraft());
  const [diagram, setDiagram] = useState<CircuitDiagram>(
    () => initialDraft?.diagram ?? createBlankDiagram(lang)
  );
  const [undoStack, setUndoStack] = useState<CircuitHistoryState[]>([]);
  const [redoStack, setRedoStack] = useState<CircuitHistoryState[]>([]);
  const [hasManualLayout, setHasManualLayout] = useState(() => Boolean(initialDraft?.hasManualLayout));

  const [mode, setMode] = useState<CanvasToolMode>('auto');
  const [mobileTab, setMobileTab] = useState<'circuit' | 'code' | 'serial'>('circuit');
  const [tabletShowCode, setTabletShowCode] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 900 : true
  );
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);
  const [selectedWireId, setSelectedWireId] = useState<string | null>(null);
  const [activeMcuId, setActiveMcuId] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [partPickerOpen, setPartPickerOpen] = useState(false);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [savedProjects, setSavedProjects] = useState<CircuitDiagram[]>([]);

  const [running, setRunning] = useState(false);
  const [compiling, setCompiling] = useState(false);
  const [compilerWaking, setCompilerWaking] = useState(false);
  const [statusText, setStatusText] = useState<string>('');
  const [compileError, setCompileError] = useState<{
    message: string;
    logs: string;
  } | null>(null);
  const [serialOutputs, setSerialOutputs] = useState<Record<string, string>>({});
  const [pressedButtons, setPressedButtons] = useState<Set<string>>(new Set());
  const [pressedKeypadKeys, setPressedKeypadKeys] = useState<Set<string>>(new Set());
  const [buzzerAudioEnabled, setBuzzerAudioEnabled] = useState(false);
  const [fitTrigger, setFitTrigger] = useState(1);
  const [overrideHex, setOverrideHex] = useState<string | null>(
    () => initialDraft?.overrideHex ?? null
  );
  const [codePaneWidthPct, setCodePaneWidthPct] = useState<number>(() => {
    const saved = Number(localStorage.getItem('ardusim_split_pct'));
    return Number.isFinite(saved) && saved >= 24 && saved <= 58 ? saved : 38;
  });
  const [resizingSplit, setResizingSplit] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [copiedPart, setCopiedPart] = useState<CopiedPartData | null>(null);

  const workerRef = useRef<Worker | null>(null);
  const runSessionIdRef = useRef(0);
  const compileTokenRef = useRef(0);
  const compileAbortRef = useRef<AbortController | null>(null);
  const audioRef = useRef<{ ctx: AudioContext; osc: OscillatorNode; gain: GainNode } | null>(null);
  const workspaceRef = useRef<HTMLElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const pasteStepRef = useRef(0);
  const runningRef = useRef(running);
  runningRef.current = running;
  const buzzerAudioEnabledRef = useRef(buzzerAudioEnabled);
  buzzerAudioEnabledRef.current = buzzerAudioEnabled;
  const pressedButtonsRef = useRef<Set<string>>(pressedButtons);
  pressedButtonsRef.current = pressedButtons;
  const pressedKeypadKeysRef = useRef<Set<string>>(pressedKeypadKeys);
  pressedKeypadKeysRef.current = pressedKeypadKeys;
  const buttonPressTimesRef = useRef<Map<string, number>>(new Map());
  const buttonReleaseTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const keypadPressTimesRef = useRef<Map<string, number>>(new Map());
  const keypadReleaseTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const latestDraftRef = useRef({ diagram, overrideHex, hasManualLayout });
  latestDraftRef.current = { diagram, overrideHex, hasManualLayout };
  const t = MESSAGES[lang];

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
      toastTimerRef.current = null;
    }, 2300);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Proactively wake sleeping remote compiler container on initial app load
  useEffect(() => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    let cancelled = false;
    const controller = new AbortController();
    let showTimer: number | null = window.setTimeout(() => {
      if (!cancelled) setCompilerWaking(true);
    }, 800);
    let pollTimer: number | null = null;

    const clearShowTimer = () => {
      if (showTimer !== null) {
        window.clearTimeout(showTimer);
        showTimer = null;
      }
    };

    const wakeCompiler = async () => {
      try {
        const res = await fetchWithTimeout(`${COMPILER_BASE}/api/health`, {}, 12_000, controller.signal);
        if (cancelled) return;
        if ((res.ok || res.status === 503) && isJsonResponse(res)) {
          clearShowTimer();
          setCompilerWaking(false);
          return;
        }
      } catch {
        if (cancelled || controller.signal.aborted) return;
      }

      if (isLocalCompilerUrl(COMPILER_BASE) || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
        clearShowTimer();
        setCompilerWaking(false);
        return;
      }

      clearShowTimer();
      setCompilerWaking(true);
      triggerCompilerWake(COMPILER_BASE);

      const deadline = Date.now() + 130_000;
      const poll = async () => {
        if (cancelled || Date.now() >= deadline || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
          if (!cancelled) setCompilerWaking(false);
          return;
        }
        try {
          const res = await fetchWithTimeout(`${COMPILER_BASE}/api/health`, {}, 12_000, controller.signal);
          if (cancelled) return;
          if ((res.ok || res.status === 503) && isJsonResponse(res)) {
            setCompilerWaking(false);
            return;
          }
        } catch {
          if (cancelled || controller.signal.aborted) return;
        }
        if (!cancelled) {
          pollTimer = window.setTimeout(poll, 4000);
        }
      };

      pollTimer = window.setTimeout(poll, 4000);
    };

    void wakeCompiler();

    return () => {
      cancelled = true;
      clearShowTimer();
      if (pollTimer !== null) window.clearTimeout(pollTimer);
      controller.abort();
    };
  }, []);

  useEffect(() => {
    localStorage.setItem('ardusim_split_pct', String(codePaneWidthPct));
  }, [codePaneWidthPct]);

  const handleSplitterPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    setResizingSplit(true);

    const onMove = (ev: PointerEvent) => {
      const rect = workspaceRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      setCodePaneWidthPct(Math.round(Math.min(58, Math.max(24, pct)) * 10) / 10);
    };
    const onUp = () => {
      setResizingSplit(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.lang = lang;
    localStorage.setItem('ardusim_theme', theme);
    localStorage.setItem('ardusim_lang', lang);
  }, [theme, lang]);

  // Sync tablet split-code panel when rotating iPad/tablet across portrait <-> landscape
  useEffect(() => {
    let lastWide = window.innerWidth >= 900;
    const onResize = () => {
      const w = window.innerWidth;
      const wide = w >= 900;
      if (w >= 720 && w < 1100 && wide !== lastWide) {
        setTabletShowCode(wide);
      }
      lastWide = wide;
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Auto-persist active workspace in localStorage so page refresh keeps current project
  useEffect(() => {
    const timer = window.setTimeout(() => {
      saveWorkspaceDraft(diagram, overrideHex, hasManualLayout);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [diagram, overrideHex, hasManualLayout]);

  useEffect(() => {
    const flushDraft = () => {
      saveWorkspaceDraft(
        latestDraftRef.current.diagram,
        latestDraftRef.current.overrideHex,
        latestDraftRef.current.hasManualLayout
      );
    };
    window.addEventListener('pagehide', flushDraft);
    window.addEventListener('beforeunload', flushDraft);
    return () => {
      window.removeEventListener('pagehide', flushDraft);
      window.removeEventListener('beforeunload', flushDraft);
    };
  }, []);

  useEffect(() => {
    listSavedProjects().then(setSavedProjects);
  }, []);

  // Optional Web Audio buzzer playback driven imperatively from worker snapshots (no root re-renders)
  const updateBuzzerAudio = useCallback((snap: SimSnapshot | null) => {
    const activeHz =
      runningRef.current && buzzerAudioEnabledRef.current && snap
        ? Math.max(0, ...Object.values(snap.buzzerHz ?? {}))
        : 0;

    if (activeHz >= 40 && activeHz <= 12000) {
      if (!audioRef.current) {
        const AudioCtx = window.AudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'square';
          gain.gain.value = 0.04;
          osc.connect(gain).connect(ctx.destination);
          osc.start();
          audioRef.current = { ctx, osc, gain };
        }
      }
      if (audioRef.current) {
        audioRef.current.osc.frequency.setValueAtTime(activeHz, audioRef.current.ctx.currentTime);
        audioRef.current.gain.gain.setValueAtTime(0.04, audioRef.current.ctx.currentTime);
      }
    } else if (audioRef.current) {
      audioRef.current.gain.gain.setValueAtTime(0, audioRef.current.ctx.currentTime);
    }
  }, []);

  useEffect(() => {
    updateBuzzerAudio(simSnapshotStore.getLatestSnapshot());
  }, [running, buzzerAudioEnabled, updateBuzzerAudio]);

  const clearInputHoldTimers = useCallback((resetState = false) => {
    for (const timer of buttonReleaseTimersRef.current.values()) clearTimeout(timer);
    buttonReleaseTimersRef.current.clear();
    buttonPressTimesRef.current.clear();
    for (const timer of keypadReleaseTimersRef.current.values()) clearTimeout(timer);
    keypadReleaseTimersRef.current.clear();
    keypadPressTimesRef.current.clear();
    if (resetState) {
      if (pressedButtonsRef.current.size > 0) {
        const empty = new Set<string>();
        pressedButtonsRef.current = empty;
        setPressedButtons(empty);
      }
      if (pressedKeypadKeysRef.current.size > 0) {
        const empty = new Set<string>();
        pressedKeypadKeysRef.current = empty;
        setPressedKeypadKeys(empty);
      }
    }
  }, []);

  useEffect(() => {
    return () => {
      clearInputHoldTimers(false);
      audioRef.current?.ctx.close().catch(() => {});
      audioRef.current = null;
    };
  }, [clearInputHoldTimers]);

  // Create Web Worker once and clean up on unmount
  useEffect(() => {
    const worker = new Worker(new URL('./workers/sim.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (e: MessageEvent<WorkerOutMessage>) => {
      const msg = e.data;
      if (msg.sessionId !== runSessionIdRef.current) return;
      if (msg.type === 'snapshot') {
        simSnapshotStore.push(msg.snapshot);
        updateBuzzerAudio(msg.snapshot);
      } else if (msg.type === 'serial') {
        setSerialOutputs((prev) => ({
          ...prev,
          [msg.mcuPartId]: ((prev[msg.mcuPartId] ?? '') + msg.text).slice(-16000),
        }));
      } else if (msg.type === 'error') {
        setRunning(false);
        simSnapshotStore.clear();
        updateBuzzerAudio(null);
        setStatusText(msg.message);
      }
    };
    worker.onerror = (err) => {
      runSessionIdRef.current++;
      setRunning(false);
      simSnapshotStore.clear();
      updateBuzzerAudio(null);
      setStatusText(err.message || 'Simulation worker crashed');
    };
    workerRef.current = worker;
    return () => {
      simSnapshotStore.clear();
      worker.terminate();
      workerRef.current = null;
    };
  }, [updateBuzzerAudio]);

  // Push structural circuit updates to running worker (button/keypad presses use the fast setInputs path)
  useEffect(() => {
    if (!running || !workerRef.current) return;
    const msg: WorkerInMessage = {
      type: 'updateCircuit',
      parts: diagram.parts,
      wires: diagram.wires,
      pressedButtons: Array.from(pressedButtonsRef.current),
      pressedKeypadKeys: Array.from(pressedKeypadKeysRef.current),
    };
    workerRef.current.postMessage(msg);
  }, [running, diagram.parts, diagram.wires]);

  const commitHistory = useCallback(
    (prevBoard: BoardId, prevParts: PartInstance[], prevWires: Wire[], prevManual = hasManualLayout) => {
      setUndoStack((stack) => [
        ...stack.slice(-39),
        { board: prevBoard, parts: prevParts, wires: prevWires, hasManualLayout: prevManual },
      ]);
      setRedoStack([]);
    },
    [hasManualLayout]
  );

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setRedoStack((r) => [
      ...r,
      { board: diagram.board, parts: diagram.parts, wires: diagram.wires, hasManualLayout },
    ]);
    setUndoStack((u) => u.slice(0, -1));
    setHasManualLayout(prev.hasManualLayout);
    setDiagram((d) => ({ ...d, board: prev.board, parts: prev.parts, wires: prev.wires }));
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setUndoStack((u) => [
      ...u,
      { board: diagram.board, parts: diagram.parts, wires: diagram.wires, hasManualLayout },
    ]);
    setRedoStack((r) => r.slice(0, -1));
    setHasManualLayout(next.hasManualLayout);
    setDiagram((d) => ({ ...d, board: next.board, parts: next.parts, wires: next.wires }));
  };

  const cancelPendingCompile = useCallback(() => {
    compileTokenRef.current++;
    compileAbortRef.current?.abort();
    compileAbortRef.current = null;
    setCompiling(false);
  }, []);

  const handleStop = useCallback(() => {
    cancelPendingCompile();
    runSessionIdRef.current++;
    clearInputHoldTimers(true);
    workerRef.current?.postMessage({ type: 'stop' } satisfies WorkerInMessage);
    setRunning(false);
    simSnapshotStore.clear();
    updateBuzzerAudio(null);
    setStatusText('');
  }, [cancelPendingCompile, clearInputHoldTimers, updateBuzzerAudio]);

  const mcuParts = useMemo(
    () => diagram.parts.filter((p) => isMcuBoardType(p.type)),
    [diagram.parts]
  );
  const primaryMcu = mcuParts[0] ?? null;
  const activeMcu = mcuParts.find((p) => p.id === activeMcuId) ?? primaryMcu;
  const activeBoardId: BoardId =
    activeMcu && isMcuBoardType(activeMcu.type) ? activeMcu.type : diagram.board;

  const getMcuSketch = useCallback(
    (mcu: PartInstance | null): string => {
      if (!mcu) return diagram.sketch;
      if (primaryMcu && mcu.id === primaryMcu.id) return diagram.sketch;
      return typeof mcu.props.sketch === 'string' ? mcu.props.sketch : '';
    },
    [diagram.sketch, primaryMcu]
  );

  const activeSketch = getMcuSketch(activeMcu);

  const updateActiveSketch = (nextSketch: string) => {
    setOverrideHex(null);
    if (!activeMcu || !primaryMcu || activeMcu.id === primaryMcu.id) {
      setDiagram((d) => ({ ...d, sketch: nextSketch }));
      return;
    }
    const targetId = activeMcu.id;
    setDiagram((d) => ({
      ...d,
      parts: d.parts.map((p) =>
        p.id === targetId ? { ...p, props: { ...p.props, sketch: nextSketch } } : p
      ),
    }));
  };

  const handleBoardSwitch = (nextBoard: BoardId) => {
    if (activeMcu && activeMcu.type === nextBoard) return;
    handleStop();
    commitHistory(diagram.board, diagram.parts, diagram.wires);
    const nextManifest = PART_MANIFEST_MAP.get(nextBoard);
    const validPins = new Set(nextManifest?.pins.map((p) => p.id) ?? []);

    const targetMcu = activeMcu;
    const mcuId = targetMcu?.id ?? 'mcu1';
    const nextParts = targetMcu
      ? diagram.parts.map((p) => (p.id === targetMcu.id ? { ...p, type: nextBoard } : p))
      : [createDefaultBoardPart(nextBoard), ...diagram.parts];

    // Keep wires whose endpoints remain valid on the new board, then re-tidy around new geometry
    const filteredWires = targetMcu
      ? diagram.wires.filter((w) => {
          if (w.from.partId === mcuId && !validPins.has(w.from.pinId)) return false;
          if (w.to.partId === mcuId && !validPins.has(w.to.pinId)) return false;
          return true;
        })
      : diagram.wires;
    const nextWires = autoTidyWires(nextParts, filteredWires, PART_MANIFEST_MAP);

    const isPrimary = !targetMcu || !primaryMcu || targetMcu.id === primaryMcu.id;
    setOverrideHex(null);
    setDiagram((d) => ({
      ...d,
      board: isPrimary ? nextBoard : d.board,
      parts: nextParts,
      wires: nextWires,
    }));
    setFitTrigger((n) => n + 1);
    const nextLabel =
      nextBoard === 'arduino-mega'
        ? t.boardMega
        : nextBoard === 'arduino-nano'
          ? t.boardNano
          : t.boardUno;
    showToast(t.boardSwitchedToast(nextLabel));
  };

  const handleAutoWire = () => {
    if (!activeMcu) return;
    const res = autoWireFromSketch(
      activeSketch,
      activeMcu,
      diagram.parts,
      diagram.wires,
      PART_MANIFEST_MAP
    );
    if (res.addedWires === 0) {
      showToast(
        (res.skippedWiredPins ?? 0) > 0 ? t.autoWireAlreadyWiredToast : t.autoWireEmptyToast
      );
      return;
    }
    commitHistory(diagram.board, diagram.parts, diagram.wires);
    setHasManualLayout(false);
    setDiagram((d) => ({ ...d, parts: res.parts, wires: res.wires }));
    setFitTrigger((n) => n + 1);
    showToast(t.autoWireToast(res.addedParts, res.addedWires));
  };

  const handleTidyWires = () => {
    if (hasManualLayout) {
      if (diagram.wires.length === 0) return;
      commitHistory(diagram.board, diagram.parts, diagram.wires);
      const tidiedWires = autoTidyWires(diagram.parts, diagram.wires, PART_MANIFEST_MAP);
      setDiagram((d) => ({ ...d, wires: tidiedWires }));
      showToast(t.wiresTidiedToast);
      return;
    }
    if (diagram.parts.length <= 1 && diagram.wires.length === 0) return;
    commitHistory(diagram.board, diagram.parts, diagram.wires);
    const tidied = autoTidyCircuit(diagram.parts, diagram.wires, PART_MANIFEST_MAP);
    setDiagram((d) => ({ ...d, parts: tidied.parts, wires: tidied.wires }));
    setFitTrigger((n) => n + 1);
    showToast(t.wiresTidiedToast);
  };

  const startWithMcus = useCallback(
    (mcus: MultiMcuBoardSpec[], statusLabel: string) => {
      const sessionId = ++runSessionIdRef.current;
      simSnapshotStore.clear();
      setCompileError(null);
      setSerialOutputs({});
      setRunning(true);
      setMode((m) => (m === 'delete' ? 'auto' : m));
      setStatusText(statusLabel);
      workerRef.current?.postMessage({
        type: 'start',
        sessionId,
        mcus,
        parts: diagram.parts,
        wires: diagram.wires,
        pressedButtons: Array.from(pressedButtonsRef.current),
        pressedKeypadKeys: Array.from(pressedKeypadKeysRef.current),
      } satisfies WorkerInMessage);
    },
    [diagram.parts, diagram.wires]
  );

  const handleRun = async () => {
    if (running) {
      handleStop();
      return;
    }
    if (compiling) return;

    const myToken = ++compileTokenRef.current;
    compileAbortRef.current?.abort();
    const abortCtrl = new AbortController();
    compileAbortRef.current = abortCtrl;

    const targets = mcuParts.length > 0 ? mcuParts : [createDefaultBoardPart(diagram.board)];
    setCompiling(true);
    setCompileError(null);
    setStatusText('');

    try {
      const compiled: MultiMcuBoardSpec[] = [];
      let totalMs = 0;
      let allCached = true;

      for (let i = 0; i < targets.length; i++) {
        if (compileTokenRef.current !== myToken) return;
        const mcu = targets[i];
        const board = isMcuBoardType(mcu.type) ? mcu.type : diagram.board;
        const rawSketch = getMcuSketch(mcu);
        const sketch = rawSketch.trim().length > 0 ? rawSketch : 'void setup() {}\nvoid loop() {}\n';

        if (i === 0 && overrideHex) {
          compiled.push({ partId: mcu.id, board, hex: overrideHex });
          continue;
        }

        const matchedTpl = STARTER_TEMPLATES.find(
          (tpl) =>
            tpl.precompiledHex &&
            tpl.diagram.board === board &&
            tpl.diagram.sketch.trim() === sketch.trim()
        );
        if (matchedTpl?.precompiledHex) {
          compiled.push({ partId: mcu.id, board, hex: matchedTpl.precompiledHex });
          continue;
        }

        const cachedHex = await getCachedHex(board, sketch);
        if (compileTokenRef.current !== myToken) return;
        if (cachedHex) {
          compiled.push({ partId: mcu.id, board, hex: cachedHex });
          continue;
        }

        const res = await compileWithWakeRetry(
          board,
          sketch,
          (sec) => {
            if (compileTokenRef.current === myToken) setStatusText(t.statusWaking(sec));
          },
          abortCtrl.signal
        );
        if (compileTokenRef.current !== myToken) return;
        setCompilerWaking(false);

        const data = await res.json();
        if (compileTokenRef.current !== myToken) return;
        if (!res.ok) {
          setActiveMcuId(mcu.id);
          setCompileError({
            message:
              targets.length > 1
                ? `[MCU ${i + 1}] ${data.error || t.statusCompileError}`
                : data.error || t.statusCompileError,
            logs: data.logs || '',
          });
          setStatusText(t.statusCompileError);
          setMobileTab('code');
          return;
        }

        await saveCachedHex(board, sketch, data.hex);
        if (compileTokenRef.current !== myToken) return;
        compiled.push({ partId: mcu.id, board, hex: data.hex });
        totalMs += data.durationMs ?? 0;
        if (!data.cached) allCached = false;
      }

      if (compileTokenRef.current !== myToken) return;
      const label = allCached ? t.statusOfflineCached : t.statusCompiled(totalMs, false);
      startWithMcus(compiled, label);
    } catch (err) {
      if (compileTokenRef.current !== myToken || (err instanceof DOMException && err.name === 'AbortError')) {
        return;
      }
      setCompileError({
        message: t.offlineNoCacheError,
        logs: '',
      });
      setStatusText(t.statusCompileError);
    } finally {
      if (compileTokenRef.current === myToken) {
        compileAbortRef.current = null;
        setCompiling(false);
      }
    }
  };

  const handleSelectPart = (id: string | null) => {
    setSelectedPartId(id);
    setSelectedWireId(null);
    const part = id ? diagram.parts.find((p) => p.id === id) : undefined;
    if (part && isMcuBoardType(part.type)) setActiveMcuId(part.id);
    if (!id) {
      setInspectorOpen(false);
    } else if (running || (part && isLiveInteractivePart(part.type))) {
      // Keep inspector closed so LivePartControlBar controls the part without covering wiring
      setInspectorOpen(false);
    } else if (isDesktopViewport()) {
      setInspectorOpen(true);
    }
  };

  const handleSelectWire = (id: string | null) => {
    setSelectedWireId(id);
    setSelectedPartId(null);
    if (!id) setInspectorOpen(false);
    else if (isDesktopViewport()) setInspectorOpen(true);
  };

  const insertPart = useCallback(
    (nextPart: PartInstance, toastLabel: string) => {
      commitHistory(diagram.board, diagram.parts, diagram.wires);
      setDiagram((d) => ({ ...d, parts: [...d.parts, nextPart] }));
      setSelectedPartId(nextPart.id);
      setSelectedWireId(null);
      if (isMcuBoardType(nextPart.type)) setActiveMcuId(nextPart.id);
      if (isDesktopViewport()) setInspectorOpen(true);
      showToast(toastLabel);
    },
    [commitHistory, diagram.board, diagram.parts, diagram.wires, showToast]
  );

  const handleAddPart = (type: string) => {
    const manifest = PART_MANIFEST_MAP.get(type);
    if (!manifest || isMcuBoardType(type)) return;
    const offset = (diagram.parts.length % 5) * 24;
    const baseX =
      diagram.parts.length === 0 ? 168 : activeBoardId === 'arduino-mega' ? 480 : 348;
    const nextPart: PartInstance = {
      id: makeId(type.replace(/[^a-z]/g, '').slice(0, 3) || 'p'),
      type,
      x: baseX + offset,
      y: 108 + offset,
      rotation: 0,
      props: structuredClone(manifest.defaultProps),
    };
    insertPart(nextPart, t.partAddedToast(manifest.name[lang]));
  };

  const findFreeCloneCoords = (partsList: PartInstance[], startX: number, startY: number): Point => {
    let x = Math.round(startX / 12) * 12;
    let y = Math.round(startY / 12) * 12;
    for (let i = 0; i < 8; i++) {
      const collides = partsList.some((p) => Math.hypot(p.x - x, p.y - y) < 12);
      if (!collides) break;
      x += 24;
      y += 24;
    }
    return { x, y };
  };

  const handleCopyPart = useCallback(
    (partId: string) => {
      const target = diagram.parts.find((p) => p.id === partId);
      if (!target) return;
      const manifest = PART_MANIFEST_MAP.get(target.type);
      if (!manifest) return;
      const clonedProps = structuredClone(target.props);
      if (isMcuBoardType(target.type)) {
        clonedProps.sketch = getMcuSketch(target);
      }
      setCopiedPart({
        type: target.type,
        rotation: isMcuBoardType(target.type) ? 0 : target.rotation,
        flipX: target.flipX,
        flipY: target.flipY,
        props: clonedProps,
        origin: { x: target.x, y: target.y },
      });
      pasteStepRef.current = 0;
      showToast(t.copiedToast(manifest.name[lang]));
    },
    [diagram.parts, getMcuSketch, lang, showToast, t]
  );

  const handlePastePart = useCallback(
    (worldPos?: Point) => {
      if (!copiedPart) return;
      const manifest = PART_MANIFEST_MAP.get(copiedPart.type);
      if (!manifest) return;
      const isMcu = isMcuBoardType(copiedPart.type);
      const stepDelta = isMcu ? 48 : 36;
      const pos = worldPos
        ? findFreeCloneCoords(
            diagram.parts,
            worldPos.x - manifest.width / 2,
            worldPos.y - manifest.height / 2
          )
        : (() => {
            pasteStepRef.current += 1;
            const delta = pasteStepRef.current * stepDelta;
            return findFreeCloneCoords(
              diagram.parts,
              copiedPart.origin.x + (isMcu ? manifest.width + 48 : delta),
              copiedPart.origin.y + (isMcu ? (pasteStepRef.current - 1) * 36 : delta)
            );
          })();
      const nextPart: PartInstance = {
        id: makeId(isMcu ? 'mcu' : copiedPart.type.replace(/[^a-z]/g, '').slice(0, 3) || 'p'),
        type: copiedPart.type,
        x: pos.x,
        y: pos.y,
        rotation: isMcu ? 0 : copiedPart.rotation,
        flipX: copiedPart.flipX,
        flipY: copiedPart.flipY,
        props: structuredClone(copiedPart.props),
      };
      insertPart(nextPart, t.pastedToast(manifest.name[lang]));
    },
    [copiedPart, diagram.parts, insertPart, lang, t]
  );

  const handleDuplicatePart = useCallback(
    (partId: string) => {
      const target = diagram.parts.find((p) => p.id === partId);
      if (!target) return;
      const manifest = PART_MANIFEST_MAP.get(target.type);
      if (!manifest) return;
      const isMcu = isMcuBoardType(target.type);
      const pos = findFreeCloneCoords(
        diagram.parts,
        isMcu ? target.x + manifest.width + 48 : target.x + 36,
        isMcu ? target.y : target.y + 36
      );
      const clonedProps = structuredClone(target.props);
      if (isMcu) {
        clonedProps.sketch = getMcuSketch(target);
      }
      const nextPart: PartInstance = {
        id: makeId(isMcu ? 'mcu' : target.type.replace(/[^a-z]/g, '').slice(0, 3) || 'p'),
        type: target.type,
        x: pos.x,
        y: pos.y,
        rotation: isMcu ? 0 : target.rotation,
        flipX: target.flipX,
        flipY: target.flipY,
        props: clonedProps,
      };
      insertPart(nextPart, t.duplicatedToast(manifest.name[lang]));
    },
    [diagram.parts, getMcuSketch, insertPart, lang, t]
  );

  // Desktop keyboard shortcuts for Copy / Paste / Duplicate (safely ignored inside editors/inputs)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (partPickerOpen || projectMenuOpen) return;
      const el = e.target;
      if (
        el instanceof HTMLElement &&
        (el.tagName === 'INPUT' ||
          el.tagName === 'TEXTAREA' ||
          el.tagName === 'SELECT' ||
          el.isContentEditable ||
          Boolean(el.closest('.cm-editor')))
      ) {
        return;
      }
      const key = e.key.toLowerCase();
      if (key === 'c' && selectedPartId) {
        const textSel = window.getSelection()?.toString();
        if (textSel) return;
        const target = diagram.parts.find((p) => p.id === selectedPartId);
        if (target) {
          e.preventDefault();
          handleCopyPart(selectedPartId);
        }
      } else if (key === 'v' && copiedPart) {
        e.preventDefault();
        handlePastePart();
      } else if (key === 'd' && selectedPartId) {
        const target = diagram.parts.find((p) => p.id === selectedPartId);
        if (target) {
          e.preventDefault();
          handleDuplicatePart(selectedPartId);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    copiedPart,
    diagram.parts,
    handleCopyPart,
    handleDuplicatePart,
    handlePastePart,
    partPickerOpen,
    projectMenuOpen,
    selectedPartId,
  ]);

  const retidyPartWires = (nextParts: PartInstance[], wires: Wire[], partId: string): Wire[] => {
    const preserve = new Set(
      wires.filter((w) => w.from.partId !== partId && w.to.partId !== partId).map((w) => w.id)
    );
    return autoTidyWires(nextParts, wires, PART_MANIFEST_MAP, preserve);
  };

  const handleMovePart = (
    partId: string,
    x: number,
    y: number,
    commit: boolean,
    recordHistory = false
  ) => {
    if (recordHistory) {
      commitHistory(diagram.board, diagram.parts, diagram.wires);
    }
    if (commit) {
      setHasManualLayout(true);
    }
    setDiagram((d) => {
      const nextParts = d.parts.map((p) => (p.id === partId ? { ...p, x, y } : p));
      if (!commit) {
        const nextWires = d.wires.map((w) =>
          w.from.partId === partId || w.to.partId === partId ? { ...w, waypoints: undefined } : w
        );
        return { ...d, parts: nextParts, wires: nextWires };
      }
      return { ...d, parts: nextParts, wires: retidyPartWires(nextParts, d.wires, partId) };
    });
  };

  const handleAddWire = (from: PinRef, to: PinRef, waypoints: Point[]) => {
    commitHistory(diagram.board, diagram.parts, diagram.wires);
    const { color: pickedColor, unifyWireIds } = pickWireColor(
      diagram.parts,
      diagram.wires,
      from,
      to,
      PART_MANIFEST_MAP
    );
    const unifySet = new Set(unifyWireIds);
    const existingSynced =
      unifySet.size > 0
        ? diagram.wires.map((w) => (unifySet.has(w.id) ? { ...w, color: pickedColor } : w))
        : diagram.wires;

    const wire: Wire = {
      id: makeId('w'),
      from,
      to,
      color: pickedColor,
      waypoints: waypoints.length > 0 ? waypoints : undefined,
    };
    const nextWires = [...existingSynced, wire];
    const finalWires =
      waypoints.length === 0
        ? autoTidyWires(
            diagram.parts,
            nextWires,
            PART_MANIFEST_MAP,
            new Set(existingSynced.map((w) => w.id))
          )
        : nextWires;
    setDiagram((d) => ({ ...d, wires: finalWires }));
    setSelectedWireId(wire.id);
    setSelectedPartId(null);
  };

  const handleUpdatePartProps = (partId: string, patch: Record<string, unknown>) => {
    setDiagram((d) => ({
      ...d,
      parts: d.parts.map((p) =>
        p.id === partId ? { ...p, props: { ...p.props, ...patch } } : p
      ),
    }));
  };

  const handleRotatePart = (partId: string) => {
    const target = diagram.parts.find((p) => p.id === partId);
    if (!target || isMcuBoardType(target.type)) return;
    commitHistory(diagram.board, diagram.parts, diagram.wires);
    setDiagram((d) => {
      const nextParts = d.parts.map((p) =>
        p.id === partId
          ? { ...p, rotation: (((p.rotation + 90) % 360) as PartInstance['rotation']) }
          : p
      );
      return { ...d, parts: nextParts, wires: retidyPartWires(nextParts, d.wires, partId) };
    });
  };

  const handleFlipPart = (partId: string, axis: 'x' | 'y') => {
    commitHistory(diagram.board, diagram.parts, diagram.wires);
    setDiagram((d) => {
      const nextParts = d.parts.map((p) => {
        if (p.id !== partId) return p;
        return axis === 'x' ? { ...p, flipX: !p.flipX } : { ...p, flipY: !p.flipY };
      });
      return { ...d, parts: nextParts, wires: retidyPartWires(nextParts, d.wires, partId) };
    });
  };

  const handleDeletePart = (partId: string) => {
    if (running) return;
    const target = diagram.parts.find((p) => p.id === partId);
    if (!target) return;
    const isMcu = isMcuBoardType(target.type);
    if (isMcu && mcuParts.length <= 1) return;
    if (isMcu && running) handleStop();
    commitHistory(diagram.board, diagram.parts, diagram.wires);
    setDiagram((d) => {
      const remaining = d.parts.filter((p) => p.id !== partId);
      const remainingWires = d.wires.filter((w) => w.from.partId !== partId && w.to.partId !== partId);
      if (isMcu && primaryMcu && partId === primaryMcu.id) {
        const nextPrimary = remaining.find((p) => isMcuBoardType(p.type));
        if (nextPrimary && isMcuBoardType(nextPrimary.type)) {
          const promotedSketch = typeof nextPrimary.props.sketch === 'string' ? nextPrimary.props.sketch : '';
          return {
            ...d,
            board: nextPrimary.type,
            sketch: promotedSketch,
            parts: remaining,
            wires: remainingWires,
          };
        }
      }
      return { ...d, parts: remaining, wires: remainingWires };
    });
    if (selectedPartId === partId) {
      setSelectedPartId(null);
      setInspectorOpen(false);
    }
    if (activeMcuId === partId) {
      setActiveMcuId(null);
    }
  };

  const handleDeleteWire = (wireId: string) => {
    if (running) return;
    commitHistory(diagram.board, diagram.parts, diagram.wires);
    setDiagram((d) => ({ ...d, wires: d.wires.filter((w) => w.id !== wireId) }));
    if (selectedWireId === wireId) {
      setSelectedWireId(null);
      setInspectorOpen(false);
    }
  };

  const handleUpdateWireColor = (wireId: string, color: string) => {
    commitHistory(diagram.board, diagram.parts, diagram.wires);
    setDiagram((d) => {
      const target = d.wires.find((w) => w.id === wireId);
      if (!target) return d;
      const net = buildNetlist(d.parts, d.wires, PART_MANIFEST_MAP);
      const targetNet = net.pinToNet.get(pinKey(target.from));
      return {
        ...d,
        wires: d.wires.map((w) => {
          const sameNet = targetNet !== undefined && net.pinToNet.get(pinKey(w.from)) === targetNet;
          return w.id === wireId || sameNet ? { ...w, color } : w;
        }),
      };
    });
  };

  const handleUpdateWireWaypoints = (
    wireId: string,
    waypoints: Point[] | undefined,
    recordHistory: boolean
  ) => {
    if (recordHistory) {
      commitHistory(diagram.board, diagram.parts, diagram.wires);
    }
    setDiagram((d) => ({
      ...d,
      wires: d.wires.map((w) =>
        w.id === wireId ? { ...w, waypoints: waypoints && waypoints.length > 0 ? waypoints : undefined } : w
      ),
    }));
  };

  const handleResetWireShape = (wireId: string) => {
    commitHistory(diagram.board, diagram.parts, diagram.wires);
    setDiagram((d) => {
      const preserve = new Set(d.wires.filter((w) => w.id !== wireId).map((w) => w.id));
      return { ...d, wires: autoTidyWires(d.parts, d.wires, PART_MANIFEST_MAP, preserve) };
    });
  };

  const postInputsToWorker = useCallback(() => {
    if (!runningRef.current || !workerRef.current) return;
    workerRef.current.postMessage({
      type: 'setInputs',
      pressedButtons: Array.from(pressedButtonsRef.current),
      pressedKeypadKeys: Array.from(pressedKeypadKeysRef.current),
    } satisfies WorkerInMessage);
  }, []);

  const handlePressButton = useCallback(
    (partId: string, pressed: boolean) => {
      const pending = buttonReleaseTimersRef.current.get(partId);
      if (pending !== undefined) {
        clearTimeout(pending);
        buttonReleaseTimersRef.current.delete(partId);
      }

      if (pressed) {
        buttonPressTimesRef.current.set(partId, performance.now());
        if (!pressedButtonsRef.current.has(partId)) {
          const next = new Set(pressedButtonsRef.current);
          next.add(partId);
          pressedButtonsRef.current = next;
          setPressedButtons(next);
          postInputsToWorker();
        }
        return;
      }

      const doRelease = () => {
        buttonReleaseTimersRef.current.delete(partId);
        buttonPressTimesRef.current.delete(partId);
        if (!pressedButtonsRef.current.has(partId)) return;
        const next = new Set(pressedButtonsRef.current);
        next.delete(partId);
        pressedButtonsRef.current = next;
        setPressedButtons(next);
        postInputsToWorker();
      };

      const elapsed = performance.now() - (buttonPressTimesRef.current.get(partId) ?? 0);
      if (runningRef.current && pressedButtonsRef.current.has(partId) && elapsed < MIN_INPUT_HOLD_MS) {
        buttonReleaseTimersRef.current.set(
          partId,
          setTimeout(doRelease, Math.ceil(MIN_INPUT_HOLD_MS - elapsed))
        );
      } else {
        doRelease();
      }
    },
    [postInputsToWorker]
  );

  const handlePressKeypadKey = useCallback(
    (partId: string, row: number, col: number, pressed: boolean) => {
      const token = `${partId}:${row}:${col}`;
      const pending = keypadReleaseTimersRef.current.get(token);
      if (pending !== undefined) {
        clearTimeout(pending);
        keypadReleaseTimersRef.current.delete(token);
      }

      if (pressed) {
        keypadPressTimesRef.current.set(token, performance.now());
        if (!pressedKeypadKeysRef.current.has(token)) {
          const next = new Set(pressedKeypadKeysRef.current);
          next.add(token);
          pressedKeypadKeysRef.current = next;
          setPressedKeypadKeys(next);
          postInputsToWorker();
        }
        return;
      }

      const doRelease = () => {
        keypadReleaseTimersRef.current.delete(token);
        keypadPressTimesRef.current.delete(token);
        if (!pressedKeypadKeysRef.current.has(token)) return;
        const next = new Set(pressedKeypadKeysRef.current);
        next.delete(token);
        pressedKeypadKeysRef.current = next;
        setPressedKeypadKeys(next);
        postInputsToWorker();
      };

      const elapsed = performance.now() - (keypadPressTimesRef.current.get(token) ?? 0);
      if (runningRef.current && pressedKeypadKeysRef.current.has(token) && elapsed < MIN_INPUT_HOLD_MS) {
        keypadReleaseTimersRef.current.set(
          token,
          setTimeout(doRelease, Math.ceil(MIN_INPUT_HOLD_MS - elapsed))
        );
      } else {
        doRelease();
      }
    },
    [postInputsToWorker]
  );

  const selectedPart = diagram.parts.find((p) => p.id === selectedPartId) ?? null;
  const selectedWire = diagram.wires.find((w) => w.id === selectedWireId) ?? null;
  const shortBoardName = (b: string) =>
    b === 'arduino-mega' ? 'Mega' : b === 'arduino-nano' ? 'Nano' : 'Uno';
  const boardDisplayName =
    activeBoardId === 'arduino-mega'
      ? t.boardMega
      : activeBoardId === 'arduino-nano'
        ? t.boardNano
        : t.boardUno;
  const activeMcuIdx = activeMcu ? mcuParts.findIndex((p) => p.id === activeMcu.id) : 0;
  const activeMcuTag =
    mcuParts.length > 1 && activeMcu
      ? `MCU ${activeMcuIdx + 1} · ${shortBoardName(activeMcu.type)}`
      : undefined;
  const activeSerialText = activeMcu ? (serialOutputs[activeMcu.id] ?? '') : '';
  const canDeleteSelectedPart = Boolean(
    !running && selectedPart && (!isMcuBoardType(selectedPart.type) || mcuParts.length > 1)
  );

  return (
    <div className="app-shell">
      {/* Top Workbench Header */}
      <header className="top-header">
        <div className="brand-group">
          <div className="brand-mark">
            <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
              <rect width="24" height="24" rx="5" fill="var(--primary)" />
              <circle cx="8" cy="9" r="2.3" fill="var(--accent)" stroke="var(--primary-fg)" strokeWidth="1.2" />
              <circle cx="16" cy="15" r="2.3" fill="var(--primary-fg)" />
              <path d="M10.3 9 H12 V15 H13.7" fill="none" stroke="var(--primary-fg)" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
            <span className="brand-text">{t.appName}</span>
          </div>

          <select
            className="select-input board-select"
            aria-label={t.boardLabel}
            value={activeBoardId}
            onChange={(e) => handleBoardSwitch(e.target.value as BoardId)}
          >
            <option value="arduino-uno">{t.boardUno}</option>
            <option value="arduino-nano">{t.boardNano}</option>
            <option value="arduino-mega">{t.boardMega}</option>
          </select>

          <span className="project-name-chip" title={diagram.name}>
            {diagram.name}
          </span>
        </div>

        <div className="header-actions">
          <button
            type="button"
            className="btn btn-compact"
            onClick={() => setProjectMenuOpen(true)}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M2 4.5C2 3.7 2.7 3 3.5 3H6.2L7.6 4.6H12.5C13.3 4.6 14 5.3 14 6.1V11.5C14 12.3 13.3 13 12.5 13H3.5C2.7 13 2 12.3 2 11.5V4.5Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
            </svg>
            <span>{t.fileMenu}</span>
          </button>

          <button
            type="button"
            className={`btn btn-compact tablet-only-btn ${tabletShowCode ? 'btn-active' : ''}`}
            onClick={() => setTabletShowCode((v) => !v)}
            aria-pressed={tabletShowCode}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M5.5 4.5L2 8L5.5 11.5M10.5 4.5L14 8L10.5 11.5M9 3L7 13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span>{t.tabCode}</span>
          </button>

          <button
            type="button"
            className={`btn btn-compact inspector-toggle-btn ${inspectorOpen ? 'btn-active' : ''}`}
            onClick={() => setInspectorOpen((v) => !v)}
            aria-pressed={inspectorOpen}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M3 4.5H13M3 8H13M3 11.5H13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              <circle cx="6" cy="4.5" r="1.5" fill="var(--bg-elevated)" stroke="currentColor" strokeWidth="1.4" />
              <circle cx="10.5" cy="8" r="1.5" fill="var(--bg-elevated)" stroke="currentColor" strokeWidth="1.4" />
              <circle cx="7" cy="11.5" r="1.5" fill="var(--bg-elevated)" stroke="currentColor" strokeWidth="1.4" />
            </svg>
            <span>{t.inspector}</span>
          </button>

          <button
            type="button"
            className={`btn btn-run ${running ? 'btn-accent' : 'btn-primary'}`}
            onClick={handleRun}
            disabled={compiling}
          >
            {running ? (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <rect x="3.5" y="3.5" width="9" height="9" rx="1.6" fill="currentColor" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M4.5 3L13 8L4.5 13V3Z" fill="currentColor" />
              </svg>
            )}
            <span>{compiling ? t.compiling : running ? t.stop : t.run}</span>
          </button>

          <button
            type="button"
            className="btn btn-compact header-secondary-btn"
            onClick={() => setLang((l) => (l === 'id' ? 'en' : 'id'))}
            aria-label="Toggle language ID/EN"
            title="ID / EN"
          >
            {lang.toUpperCase()}
          </button>

          <button
            type="button"
            className="btn btn-compact header-secondary-btn"
            onClick={() => setTheme((th) => (th === 'light' ? 'dark' : 'light'))}
            aria-label={theme === 'light' ? t.themeDark : t.themeLight}
            title={theme === 'light' ? t.themeDark : t.themeLight}
          >
            {theme === 'light' ? (
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M12.8 9.8A5.2 5.2 0 0 1 6.2 3.2A5.5 5.5 0 1 0 12.8 9.8Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
              </svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <circle cx="8" cy="8" r="2.8" stroke="currentColor" strokeWidth="1.5" />
                <path d="M8 2V3.3M8 12.7V14M2 8H3.3M12.7 8H14M3.8 3.8L4.7 4.7M11.3 11.3L12.2 12.2M12.2 3.8L11.3 4.7M4.7 11.3L3.8 12.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            )}
            <span className="theme-btn-label">{theme === 'light' ? 'Dark' : 'Light'}</span>
          </button>
        </div>
      </header>

      {/* Compact Live Status Telemetry Ribbon */}
      <div className={`status-strip ${compiling ? 'is-compiling' : ''}`}>
        <div className="status-left">
          <span
            className={`status-dot ${compileError ? 'error' : running ? 'running' : ''}`}
            aria-hidden="true"
          />
          <span className="status-board-tag">{boardDisplayName}</span>
          <span className="status-text" role="status" aria-live="polite">
            {compiling
              ? statusText || t.compiling
              : statusText || (running ? t.statusRunning : t.statusIdle)}
          </span>
          {compilerWaking && !compiling && (
            <span className="status-wake-pill" title={t.statusCompilerWaking}>
              <span className="status-wake-dot" aria-hidden="true" />
              <span>{t.statusCompilerWaking}</span>
            </span>
          )}
        </div>
        <div className="status-right">
          <span className="status-metric">{t.partsCount(diagram.parts.length)}</span>
          <span className="status-metric">{t.wiresCount(diagram.wires.length)}</span>
          <SimClock />
        </div>
      </div>

      {/* Main Responsive Workspace + Adaptive Bottom/Side-Rail Navigation */}
      <div className="shell-body">
        <main
          ref={workspaceRef}
          className={`workspace ${resizingSplit ? 'is-resizing' : ''}`}
          style={{ '--code-pane-width': `${codePaneWidthPct}%` } as React.CSSProperties}
        >
          <section
            className={`pane-code ${mobileTab === 'circuit' ? 'mobile-hidden' : ''} ${!tabletShowCode ? 'tablet-hidden' : ''}`}
            aria-label="Code and Serial workspace"
          >
            {mcuParts.length > 1 && (
              <div className="mcu-switcher-bar" role="tablist" aria-label={t.boardLabel}>
                {mcuParts.map((mcu, idx) => {
                  const isAct = activeMcu?.id === mcu.id;
                  return (
                    <button
                      key={mcu.id}
                      type="button"
                      role="tab"
                      aria-selected={isAct}
                      className={`mcu-tab-btn ${isAct ? 'is-active' : ''}`}
                      onClick={() => setActiveMcuId(mcu.id)}
                    >
                      MCU {idx + 1} ({shortBoardName(mcu.type)})
                    </button>
                  );
                })}
              </div>
            )}

            <div className={mobileTab === 'serial' ? 'mobile-hidden editor-container' : 'editor-container'}>
              <CodeEditor
                value={activeSketch}
                onChange={updateActiveSketch}
                theme={theme}
                compileError={compileError}
                t={t}
              />
            </div>

            <div
              className={`serial-pane-wrap ${mobileTab === 'code' ? 'mobile-hidden' : ''} ${mobileTab === 'serial' ? 'mobile-full' : ''}`}
            >
              <SerialMonitor
                output={activeSerialText}
                running={running}
                fullPane={mobileTab === 'serial'}
                boardTag={activeMcuTag}
                onClear={() => {
                  if (!activeMcu) return;
                  setSerialOutputs((prev) => ({ ...prev, [activeMcu.id]: '' }));
                }}
                onSend={(text) => {
                  if (!activeMcu) return;
                  workerRef.current?.postMessage({
                    type: 'serialInput',
                    mcuPartId: activeMcu.id,
                    text,
                  } satisfies WorkerInMessage);
                }}
                t={t}
              />
            </div>
          </section>

          <div
            className="pane-splitter"
            role="separator"
            aria-orientation="vertical"
            aria-label={t.resizeHandleLabel}
            aria-valuemin={24}
            aria-valuemax={58}
            aria-valuenow={Math.round(codePaneWidthPct)}
            tabIndex={0}
            title={t.resizeHandleLabel}
            onPointerDown={handleSplitterPointerDown}
            onDoubleClick={() => setCodePaneWidthPct(38)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') {
                e.preventDefault();
                setCodePaneWidthPct((v) => Math.max(24, v - 2));
              } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                setCodePaneWidthPct((v) => Math.min(58, v + 2));
              } else if (e.key === 'Home') {
                e.preventDefault();
                setCodePaneWidthPct(38);
              }
            }}
          >
            <span className="pane-splitter-grip" aria-hidden="true" />
          </div>

          <section
            className={`pane-canvas ${mobileTab !== 'circuit' ? 'mobile-hidden' : ''}`}
            aria-label={t.tabCircuit}
          >
            <CircuitCanvas
              parts={diagram.parts}
              wires={diagram.wires}
              running={running}
              mode={mode}
              onModeChange={setMode}
              selectedPartId={selectedPartId}
              selectedWireId={selectedWireId}
              onSelectPart={handleSelectPart}
              onSelectWire={handleSelectWire}
              onMovePart={handleMovePart}
              onRotatePart={handleRotatePart}
              onFlipPart={handleFlipPart}
              onAddWire={handleAddWire}
              onUpdateWireWaypoints={handleUpdateWireWaypoints}
              onDeleteWire={handleDeleteWire}
              onDeletePart={handleDeletePart}
              hasCopiedPart={Boolean(copiedPart)}
              onCopyPart={handleCopyPart}
              onPastePart={handlePastePart}
              onDuplicatePart={handleDuplicatePart}
              onPressButton={handlePressButton}
              onPressKeypadKey={handlePressKeypadKey}
              onUpdatePartProps={handleUpdatePartProps}
              pressedButtons={pressedButtons}
              pressedKeypadKeys={pressedKeypadKeys}
              canUndo={undoStack.length > 0}
              canRedo={redoStack.length > 0}
              onUndo={handleUndo}
              onRedo={handleRedo}
              onTidyWires={handleTidyWires}
              onAutoWire={handleAutoWire}
              canAutoWire={Boolean(activeMcu && activeSketch.trim().length > 0)}
              activeMcuId={activeMcu?.id ?? null}
              hasManualLayout={hasManualLayout}
              fitTrigger={fitTrigger}
              inspectorOpen={inspectorOpen}
              onOpenPartPicker={() => setPartPickerOpen(true)}
              onOpenFileMenu={() => setProjectMenuOpen(true)}
              onOpenInspector={() => setInspectorOpen(true)}
              lang={lang}
              t={t}
            />
          </section>

          {inspectorOpen && (
            <div
              className="inspector-backdrop"
              onClick={() => setInspectorOpen(false)}
              aria-hidden="true"
            />
          )}

          <aside
            className={`pane-inspector ${!inspectorOpen ? 'drawer-closed' : ''}`}
            aria-label={t.inspector}
          >
            <PartInspector
              open={inspectorOpen}
              running={running}
              selectedPart={selectedPart}
              selectedWire={selectedWire}
              pressedButtons={pressedButtons}
              pressedKeypadKeys={pressedKeypadKeys}
              buzzerAudioEnabled={buzzerAudioEnabled}
              onToggleBuzzerAudio={() => setBuzzerAudioEnabled((v) => !v)}
              onUpdatePartProps={handleUpdatePartProps}
              onRotatePart={handleRotatePart}
              onFlipPart={handleFlipPart}
              onDeletePart={handleDeletePart}
              canDeletePart={canDeleteSelectedPart}
              onUpdateWireColor={handleUpdateWireColor}
              onResetWireShape={handleResetWireShape}
              onDeleteWire={handleDeleteWire}
              onPressButton={handlePressButton}
              onPressKeypadKey={handlePressKeypadKey}
              onSendBluetooth={(partId, text) => {
                workerRef.current?.postMessage({
                  type: 'btInput',
                  partId,
                  text,
                } satisfies WorkerInMessage);
              }}
              onClearBluetooth={(partId) => {
                workerRef.current?.postMessage({
                  type: 'btClear',
                  partId,
                } satisfies WorkerInMessage);
              }}
              onCloseDrawer={() => setInspectorOpen(false)}
              lang={lang}
              t={t}
            />
          </aside>
        </main>

        <nav className="mobile-bottom-nav" aria-label="Mobile workspace tabs">
          <button
            type="button"
            className={`nav-tab-btn ${mobileTab === 'circuit' ? 'active' : ''}`}
            aria-current={mobileTab === 'circuit' ? 'page' : undefined}
            onClick={() => setMobileTab('circuit')}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="2" y="3" width="12" height="10" rx="2" stroke="currentColor" strokeWidth="1.4" />
              <circle cx="5.5" cy="8" r="1.4" fill="currentColor" />
              <circle cx="10.5" cy="8" r="1.4" fill="currentColor" />
              <path d="M6.9 8H9.1" stroke="currentColor" strokeWidth="1.4" />
            </svg>
            <span>{t.tabCircuit}</span>
          </button>
          <button
            type="button"
            className={`nav-tab-btn ${mobileTab === 'code' ? 'active' : ''}`}
            aria-current={mobileTab === 'code' ? 'page' : undefined}
            onClick={() => {
              setInspectorOpen(false);
              setMobileTab('code');
            }}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M5.5 4.5L2 8L5.5 11.5M10.5 4.5L14 8L10.5 11.5M9 3L7 13" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span>{t.tabCode}</span>
          </button>
          <button
            type="button"
            className={`nav-tab-btn ${mobileTab === 'serial' ? 'active' : ''}`}
            aria-current={mobileTab === 'serial' ? 'page' : undefined}
            onClick={() => {
              setInspectorOpen(false);
              setMobileTab('serial');
            }}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="2" y="3" width="12" height="10" rx="1.8" stroke="currentColor" strokeWidth="1.4" />
              <path d="M4.5 6.5L6.5 8L4.5 9.5M8 9.5H11.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span>{t.tabSerial}</span>
          </button>
        </nav>
      </div>

      <PartPickerSheet
        open={partPickerOpen}
        onClose={() => setPartPickerOpen(false)}
        onPickPart={handleAddPart}
        lang={lang}
        t={t}
      />

      <ProjectMenu
        open={projectMenuOpen}
        onClose={() => setProjectMenuOpen(false)}
        currentName={diagram.name}
        onRename={(name) => setDiagram((d) => ({ ...d, name }))}
        savedProjects={savedProjects}
        onNewBlank={() => {
          handleStop();
          setDiagram(createBlankDiagram(lang, diagram.board));
          setHasManualLayout(false);
          setOverrideHex(null);
          setUndoStack([]);
          setRedoStack([]);
          setSelectedPartId(null);
          setSelectedWireId(null);
          setActiveMcuId(null);
          setInspectorOpen(false);
          setCompileError(null);
          setSerialOutputs({});
          setFitTrigger((n) => n + 1);
        }}
        onSaveCurrent={async () => {
          const toSave: CircuitDiagram = {
            ...diagram,
            id: diagram.id.startsWith('tpl-') ? makeId('proj-') : diagram.id,
            updatedAt: Date.now(),
          };
          await saveProjectToDb(toSave);
          setDiagram(toSave);
          setSavedProjects(await listSavedProjects());
        }}
        onLoadDiagram={(loaded, precompiledHex) => {
          handleStop();
          const cloned = structuredClone(loaded);
          const cleanedWires = tidyUnroutedWires(cloned.parts, cloned.wires);
          setDiagram({ ...cloned, wires: cleanedWires });
          setHasManualLayout(false);
          setOverrideHex(precompiledHex ?? null);
          setUndoStack([]);
          setRedoStack([]);
          setSelectedPartId(null);
          setSelectedWireId(null);
          setActiveMcuId(null);
          setSerialOutputs({});
          setCompileError(null);
          setFitTrigger((n) => n + 1);
        }}
        onDeleteSaved={async (id) => {
          await deleteProjectFromDb(id);
          setSavedProjects(await listSavedProjects());
        }}
        onExportJson={() => {
          const slug = diagram.name.replace(/\s+/g, '-').toLowerCase() || 'ardusim';
          downloadText(`${slug}.json`, JSON.stringify(diagram, null, 2), 'application/json');
        }}
        onImportJson={(text) => {
          try {
            const parsed = JSON.parse(text) as Partial<CircuitDiagram>;
            const sanitized = sanitizeImportedDiagram(parsed);
            if (!sanitized) return false;
            handleStop();
            const board: BoardId = isMcuBoardType(String(parsed.board ?? ''))
              ? (parsed.board as BoardId)
              : 'arduino-uno';
            const cleanedWires = tidyUnroutedWires(sanitized.parts, sanitized.wires);
            setDiagram({
              version: 1,
              id: typeof parsed.id === 'string' && parsed.id ? parsed.id : makeId('proj-'),
              name:
                typeof parsed.name === 'string' && parsed.name.trim()
                  ? parsed.name
                  : lang === 'id'
                    ? 'Proyek Impor'
                    : 'Imported Project',
              board,
              parts: sanitized.parts,
              wires: cleanedWires,
              sketch: typeof parsed.sketch === 'string' ? parsed.sketch : '',
              updatedAt: Date.now(),
            });
            setHasManualLayout(false);
            setOverrideHex(null);
            setUndoStack([]);
            setRedoStack([]);
            setSelectedPartId(null);
            setSelectedWireId(null);
            setActiveMcuId(null);
            setSerialOutputs({});
            setCompileError(null);
            setFitTrigger((n) => n + 1);
            return true;
          } catch {
            return false;
          }
        }}
        onExportIno={() => {
          const slug = diagram.name.replace(/\s+/g, '-').toLowerCase() || 'sketch';
          downloadText(`${slug}.ino`, activeSketch, 'text/plain;charset=utf-8');
        }}
        onImportIno={(text) => {
          if (typeof text !== 'string' || text.trim().length === 0) return false;
          handleStop();
          updateActiveSketch(text);
          setCompileError(null);
          return true;
        }}
        onImportHex={(hex) => {
          try {
            parseIntelHex(hex, diagram.board === 'arduino-mega' ? 262144 : 32768);
            setOverrideHex(hex);
            return true;
          } catch {
            return false;
          }
        }}
        onExportImage={async (format) => {
          const slug = diagram.name.replace(/\s+/g, '-').toLowerCase() || 'ardusim';
          return exportWiringImage(format, slug);
        }}
        theme={theme}
        onToggleTheme={() => setTheme((th) => (th === 'light' ? 'dark' : 'light'))}
        onToggleLang={() => setLang((l) => (l === 'id' ? 'en' : 'id'))}
        lang={lang}
        t={t}
      />

      {toastMsg && (
        <div className="action-toast" role="status" aria-live="polite">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.6" />
            <path d="M5.4 8.2L7.2 10L10.8 6.2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>{toastMsg}</span>
        </div>
      )}
    </div>
  );
};
