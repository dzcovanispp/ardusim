import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PartInstance } from '@ardusim/sim-core';
import { PART_MANIFEST_MAP } from '@ardusim/parts';
import type { Lang, Messages } from '../i18n/messages';
import { ActionIcon } from '../components/ActionIcon';
import { useSimSnapshot } from '../sim/simSnapshotStore';

export const LIVE_INTERACTIVE_PART_TYPES = new Set<string>([
  // Inputs (3)
  'pushbutton',
  'potentiometer',
  'keypad-4x4',
  // Sensors (10)
  'hc-sr04',
  'dht22',
  'pir',
  'ldr',
  'lm35',
  'mq2',
  'ir-obstacle',
  'soil-moisture',
  'water-level',
  'rain-sensor',
  // Interactive modules (3)
  'rfid-rc522',
  'mpu6050',
  'hc-05',
]);

export function isLiveInteractivePart(type: string): boolean {
  return LIVE_INTERACTIVE_PART_TYPES.has(type);
}

const KEYPAD_ROWS = [
  ['1', '2', '3', 'A'],
  ['4', '5', '6', 'B'],
  ['7', '8', '9', 'C'],
  ['*', '0', '#', 'D'],
] as const;

const KEYPAD_FLAT: Array<{ label: string; r: number; c: number }> = KEYPAD_ROWS.flatMap((row, r) =>
  row.map((label, c) => ({ label, r, c }))
);

export interface LiveAnchorRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  wireClearBottom: number;
  hasUpPins: boolean;
}

export interface LivePartControlBarProps {
  part: PartInstance;
  running: boolean;
  lang: Lang;
  t: Messages;
  pressedButtons: Set<string>;
  pressedKeypadKeys: Set<string>;
  onPressButton: (partId: string, pressed: boolean) => void;
  onPressKeypadKey: (partId: string, row: number, col: number, pressed: boolean) => void;
  onUpdatePartProps: (partId: string, patch: Record<string, unknown>) => void;
  onOpenInspector: () => void;
  onClose: () => void;
  anchorRect: LiveAnchorRect | null;
  stageSize: { width: number; height: number };
}

const DESKTOP_MQ = '(min-width: 1100px) and (min-height: 541px)';

function useIsDesktopStage(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia(DESKTOP_MQ).matches : true
  );
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia(DESKTOP_MQ);
    const onChange = () => setIsDesktop(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return isDesktop;
}

/** Isolated 30 Hz subscriber ONLY mounted when an hc-05 module is selected. */
const Hc05LiveBadge: React.FC<{ partId: string; running: boolean; t: Messages }> = React.memo(
  ({ partId, running, t }) => {
    const snapshot = useSimSnapshot(running);
    const log = snapshot?.bluetoothLogs?.[partId] ?? '';
    const lineCount = log ? log.trim().split('\n').filter(Boolean).length : 0;
    return (
      <span className={`live-control-badge ${running ? 'is-active' : ''}`}>
        {running ? `${lineCount} ${t.btMessages}` : t.statusIdle}
      </span>
    );
  }
);

const LivePartControlBarInner: React.FC<LivePartControlBarProps> = ({
  part,
  running,
  lang,
  t,
  pressedButtons,
  pressedKeypadKeys,
  onPressButton,
  onPressKeypadKey,
  onUpdatePartProps,
  onOpenInspector,
  onClose,
  anchorRect,
  stageSize,
}) => {
  const isDesktop = useIsDesktopStage();
  const barRef = useRef<HTMLDivElement | null>(null);
  const [keypadExpanded, setKeypadExpanded] = useState(false);
  const [anchorPos, setAnchorPos] = useState<{ left: number; top: number } | null>(null);

  // Track active captured pointers for pushbutton & keypad so unmount/cancel always releases cleanly
  const activeButtonPointerRef = useRef<number | null>(null);
  const activeKeypadPointersRef = useRef<Map<string, { r: number; c: number; pointerId: number }>>(
    new Map()
  );

  // Reset keypad expand state when switching parts
  useEffect(() => {
    setKeypadExpanded(false);
  }, [part.id]);

  // Cleanup any held press if component unmounts or part changes while pressed
  useEffect(() => {
    const partId = part.id;
    return () => {
      if (activeButtonPointerRef.current !== null) {
        activeButtonPointerRef.current = null;
        onPressButton(partId, false);
      }
      if (activeKeypadPointersRef.current.size > 0) {
        for (const entry of activeKeypadPointersRef.current.values()) {
          onPressKeypadKey(partId, entry.r, entry.c, false);
        }
        activeKeypadPointersRef.current.clear();
      }
    };
  }, [part.id, onPressButton, onPressKeypadKey]);

  // Smart Anchored placement on desktop:
  // 1) Below component + pin/wire clearance -> 2) Above component (if no upward pins & fits) -> 3) Bottom-center dock
  useLayoutEffect(() => {
    if (!isDesktop || !anchorRect || !barRef.current || stageSize.width <= 0 || stageSize.height <= 0) {
      setAnchorPos(null);
      return;
    }
    const rect = barRef.current.getBoundingClientRect();
    const barW = rect.width || 300;
    const barH = rect.height || 76;
    const margin = 12;
    const gap = 14;
    const topHudClearance = 64;

    const centerX = (anchorRect.left + anchorRect.right) / 2;
    const clampedLeft = Math.max(
      margin,
      Math.min(centerX - barW / 2, stageSize.width - barW - margin)
    );

    const belowTop = anchorRect.wireClearBottom + gap;
    if (belowTop + barH <= stageSize.height - margin) {
      setAnchorPos({ left: Math.round(clampedLeft), top: Math.round(belowTop) });
      return;
    }

    const aboveTop = anchorRect.top - gap - barH;
    if (!anchorRect.hasUpPins && aboveTop >= topHudClearance) {
      setAnchorPos({ left: Math.round(clampedLeft), top: Math.round(aboveTop) });
      return;
    }

    // Fallback to bottom-center dock inside .canvas-viewport
    setAnchorPos(null);
  }, [isDesktop, anchorRect, stageSize.width, stageSize.height, part.type, keypadExpanded]);

  const manifest = PART_MANIFEST_MAP.get(part.type);
  const partLabel = manifest ? manifest.name[lang] : part.type;
  const props = part.props ?? {};

  const stopBubble = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  // Pushbutton pointer handlers (fast setInputs + MIN_INPUT_HOLD_MS via onPressButton)
  const handleButtonDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (activeButtonPointerRef.current !== null) return;
    activeButtonPointerRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without capture
    }
    onPressButton(part.id, true);
  };

  const handleButtonRelease = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (activeButtonPointerRef.current !== e.pointerId) return;
    activeButtonPointerRef.current = null;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
    }
    onPressButton(part.id, false);
  };

  // Keypad pointer handlers (fast setInputs + MIN_INPUT_HOLD_MS via onPressKeypadKey)
  const handleKeypadDown = (r: number, c: number) => (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const keyId = `${r}:${c}`;
    if (activeKeypadPointersRef.current.has(keyId)) return;
    activeKeypadPointersRef.current.set(keyId, { r, c, pointerId: e.pointerId });
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    onPressKeypadKey(part.id, r, c, true);
  };

  const handleKeypadRelease = (r: number, c: number) => (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const keyId = `${r}:${c}`;
    const active = activeKeypadPointersRef.current.get(keyId);
    if (!active || active.pointerId !== e.pointerId) return;
    activeKeypadPointersRef.current.delete(keyId);
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
    }
    onPressKeypadKey(part.id, r, c, false);
  };

  const renderControlBody = () => {
    switch (part.type) {
      case 'pushbutton': {
        const locked = Boolean(props.locked);
        const pressed = pressedButtons.has(part.id) || locked;
        return (
          <div className="live-control-row">
            <button
              type="button"
              className={`live-tactile-btn live-tactile-btn--primary ${pressed ? 'is-pressed' : ''}`}
              onPointerDown={handleButtonDown}
              onPointerUp={handleButtonRelease}
              onPointerCancel={handleButtonRelease}
              onLostPointerCapture={handleButtonRelease}
            >
              {t.buttonPress}
            </button>
            <button
              type="button"
              className={`live-tactile-btn ${locked ? 'is-active' : ''}`}
              aria-pressed={locked}
              onClick={() => onUpdatePartProps(part.id, { locked: !locked })}
            >
              {t.buttonLatch}
            </button>
            <span className={`live-control-badge ${pressed ? 'is-active' : ''}`}>
              {pressed ? t.buttonPressed : t.buttonReleased}
            </span>
          </div>
        );
      }

      case 'potentiometer': {
        const pct = Math.round(Number(props.position ?? 0.5) * 100);
        return (
          <div className="live-control-slider-row">
            <input
              type="range"
              className="live-range"
              aria-label={t.potPositionLabel}
              min={0}
              max={100}
              step={1}
              value={pct}
              onChange={(e) => onUpdatePartProps(part.id, { position: Number(e.target.value) / 100 })}
            />
            <span className="live-control-readout">{pct}%</span>
          </div>
        );
      }

      case 'keypad-4x4': {
        const showGrid = isDesktop || keypadExpanded;
        if (showGrid) {
          return (
            <div className="live-keypad-grid">
              {KEYPAD_FLAT.map(({ label, r, c }) => {
                const isDown = pressedKeypadKeys.has(`${part.id}:${r}:${c}`);
                return (
                  <button
                    key={label}
                    type="button"
                    className={`live-keypad-key ${isDown ? 'is-pressed' : ''}`}
                    onPointerDown={handleKeypadDown(r, c)}
                    onPointerUp={handleKeypadRelease(r, c)}
                    onPointerCancel={handleKeypadRelease(r, c)}
                    onLostPointerCapture={handleKeypadRelease(r, c)}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          );
        }
        return (
          <div className="live-keypad-strip">
            {KEYPAD_FLAT.map(({ label, r, c }) => {
              const isDown = pressedKeypadKeys.has(`${part.id}:${r}:${c}`);
              return (
                <button
                  key={label}
                  type="button"
                  className={`live-keypad-key ${isDown ? 'is-pressed' : ''}`}
                  onPointerDown={handleKeypadDown(r, c)}
                  onPointerUp={handleKeypadRelease(r, c)}
                  onPointerCancel={handleKeypadRelease(r, c)}
                  onLostPointerCapture={handleKeypadRelease(r, c)}
                >
                  {label}
                </button>
              );
            })}
          </div>
        );
      }

      case 'hc-sr04': {
        const val = Number(props.distanceCm ?? 45);
        return (
          <div className="live-control-slider-row">
            <input
              type="range"
              className="live-range"
              aria-label={t.distanceLabel}
              min={2}
              max={400}
              step={1}
              value={val}
              onChange={(e) => onUpdatePartProps(part.id, { distanceCm: Number(e.target.value) })}
            />
            <span className="live-control-readout">{val} cm</span>
          </div>
        );
      }

      case 'dht22': {
        const temp = Number(props.tempC ?? 27.5);
        const hum = Number(props.humidityPct ?? 60);
        return (
          <div className="live-control-dual">
            <div className="live-control-slider-row">
              <span className="live-mini-label">T</span>
              <input
                type="range"
                className="live-range"
                aria-label={t.tempLabel}
                min={-10}
                max={60}
                step={0.5}
                value={temp}
                onChange={(e) => onUpdatePartProps(part.id, { tempC: Number(e.target.value) })}
              />
              <span className="live-control-readout">{temp.toFixed(1)}°C</span>
            </div>
            <div className="live-control-slider-row">
              <span className="live-mini-label">RH</span>
              <input
                type="range"
                className="live-range"
                aria-label={t.humidityLabel}
                min={0}
                max={100}
                step={1}
                value={hum}
                onChange={(e) => onUpdatePartProps(part.id, { humidityPct: Number(e.target.value) })}
              />
              <span className="live-control-readout">{hum}%</span>
            </div>
          </div>
        );
      }

      case 'pir': {
        const motion = Boolean(props.motion);
        return (
          <div className="live-control-row">
            <button
              type="button"
              className={`live-tactile-btn live-tactile-btn--primary ${motion ? 'is-active' : ''}`}
              aria-pressed={motion}
              onClick={() => onUpdatePartProps(part.id, { motion: !motion })}
            >
              {motion ? t.pirDetected : t.pirClear}
            </button>
          </div>
        );
      }

      case 'ldr': {
        const lux = Number(props.lux ?? 300);
        return (
          <div className="live-control-slider-row">
            <input
              type="range"
              className="live-range"
              aria-label={t.ldrLuxLabel}
              min={5}
              max={1000}
              step={5}
              value={lux}
              onChange={(e) => onUpdatePartProps(part.id, { lux: Number(e.target.value) })}
            />
            <span className="live-control-readout">{lux} lux</span>
          </div>
        );
      }

      case 'lm35': {
        const temp = Number(props.tempC ?? 28);
        return (
          <div className="live-control-slider-row">
            <input
              type="range"
              className="live-range"
              aria-label={t.tempLabel}
              min={0}
              max={150}
              step={1}
              value={temp}
              onChange={(e) => onUpdatePartProps(part.id, { tempC: Number(e.target.value) })}
            />
            <span className="live-control-readout">
              {temp}°C · {(temp * 0.01).toFixed(2)}V
            </span>
          </div>
        );
      }

      case 'mq2': {
        const gas = Number(props.gasPct ?? 18);
        const th = Number(props.thresholdPct ?? 50);
        const active = gas >= th;
        return (
          <div className="live-control-slider-row">
            <input
              type="range"
              className="live-range"
              aria-label={t.gasLevelLabel}
              min={0}
              max={100}
              step={1}
              value={gas}
              onChange={(e) => onUpdatePartProps(part.id, { gasPct: Number(e.target.value) })}
            />
            <span className="live-control-readout">{gas}%</span>
            <span className={`live-control-badge ${active ? 'is-warn' : ''}`}>
              {active ? 'DO:LOW' : 'DO:HIGH'}
            </span>
          </div>
        );
      }

      case 'ir-obstacle': {
        const dist = Number(props.distanceCm ?? 20);
        const th = Number(props.thresholdCm ?? 10);
        const detected = dist <= th;
        return (
          <div className="live-control-slider-row">
            <input
              type="range"
              className="live-range"
              aria-label={t.irDistanceLabel}
              min={2}
              max={30}
              step={1}
              value={dist}
              onChange={(e) => onUpdatePartProps(part.id, { distanceCm: Number(e.target.value) })}
            />
            <span className="live-control-readout">{dist} cm</span>
            <span className={`live-control-badge ${detected ? 'is-active' : ''}`}>
              {detected ? t.irDetected : t.irClear}
            </span>
          </div>
        );
      }

      case 'soil-moisture': {
        const moist = Number(props.moisturePct ?? 35);
        const th = Number(props.thresholdPct ?? 50);
        const wet = moist >= th;
        return (
          <div className="live-control-slider-row">
            <input
              type="range"
              className="live-range"
              aria-label={t.soilMoistureLabel}
              min={0}
              max={100}
              step={1}
              value={moist}
              onChange={(e) => onUpdatePartProps(part.id, { moisturePct: Number(e.target.value) })}
            />
            <span className="live-control-readout">{moist}%</span>
            <span className={`live-control-badge ${wet ? 'is-active' : ''}`}>
              {wet ? t.soilWet : t.soilDry}
            </span>
          </div>
        );
      }

      case 'water-level': {
        const level = Number(props.levelPct ?? 25);
        return (
          <div className="live-control-slider-row">
            <input
              type="range"
              className="live-range"
              aria-label={t.waterLevelLabel}
              min={0}
              max={100}
              step={1}
              value={level}
              onChange={(e) => onUpdatePartProps(part.id, { levelPct: Number(e.target.value) })}
            />
            <span className="live-control-readout">
              {level}% · {((level / 100) * 4.5).toFixed(1)}V
            </span>
          </div>
        );
      }

      case 'rain-sensor': {
        const rain = Number(props.rainPct ?? 0);
        const th = Number(props.thresholdPct ?? 40);
        const detected = rain >= th;
        return (
          <div className="live-control-slider-row">
            <input
              type="range"
              className="live-range"
              aria-label={t.rainIntensityLabel}
              min={0}
              max={100}
              step={1}
              value={rain}
              onChange={(e) => onUpdatePartProps(part.id, { rainPct: Number(e.target.value) })}
            />
            <span className="live-control-readout">{rain}%</span>
            <span className={`live-control-badge ${detected ? 'is-active' : ''}`}>
              {detected ? t.rainDetected : t.rainDry}
            </span>
          </div>
        );
      }

      case 'rfid-rc522': {
        const present = Boolean(props.cardPresent);
        const uid = String(props.uid ?? 'DEADBEEF');
        return (
          <div className="live-control-row">
            <button
              type="button"
              className={`live-tactile-btn live-tactile-btn--primary ${present ? 'is-active' : ''}`}
              aria-pressed={present}
              onClick={() => onUpdatePartProps(part.id, { cardPresent: !present })}
            >
              {present ? t.rfidRemoveCard : t.rfidTapCard}
            </button>
            <span className="live-control-readout">UID {uid}</span>
          </div>
        );
      }

      case 'mpu6050': {
        const pitch = Number(props.pitchDeg ?? 0);
        const roll = Number(props.rollDeg ?? 0);
        return (
          <div className="live-control-dual">
            <div className="live-control-slider-row">
              <span className="live-mini-label">P</span>
              <input
                type="range"
                className="live-range"
                aria-label={t.pitchLabel}
                min={-90}
                max={90}
                step={1}
                value={pitch}
                onChange={(e) => onUpdatePartProps(part.id, { pitchDeg: Number(e.target.value) })}
              />
              <span className="live-control-readout">{pitch}°</span>
            </div>
            <div className="live-control-slider-row">
              <span className="live-mini-label">R</span>
              <input
                type="range"
                className="live-range"
                aria-label={t.rollLabel}
                min={-90}
                max={90}
                step={1}
                value={roll}
                onChange={(e) => onUpdatePartProps(part.id, { rollDeg: Number(e.target.value) })}
              />
              <span className="live-control-readout">{roll}°</span>
              <button
                type="button"
                className="live-icon-btn live-reset-btn"
                title={t.resetZero}
                aria-label={t.resetZero}
                onClick={() => onUpdatePartProps(part.id, { pitchDeg: 0, rollDeg: 0 })}
              >
                0°
              </button>
            </div>
          </div>
        );
      }

      case 'hc-05': {
        return (
          <div className="live-control-row">
            <button
              type="button"
              className="live-tactile-btn live-tactile-btn--primary"
              onClick={onOpenInspector}
            >
              <ActionIcon name="bluetooth" size={15} />
              <span>{t.openBtTerminal}</span>
            </button>
            <Hc05LiveBadge partId={part.id} running={running} t={t} />
          </div>
        );
      }

      default:
        return null;
    }
  };

  const modeClass = isDesktop
    ? anchorPos
      ? 'live-control-bar--anchored'
      : 'live-control-bar--dock'
    : 'live-control-bar--mobile';

  const inlineStyle: React.CSSProperties | undefined =
    isDesktop && anchorPos ? { left: anchorPos.left, top: anchorPos.top } : undefined;

  return (
    <div
      ref={barRef}
      className={`live-control-bar ${modeClass} ${part.type === 'keypad-4x4' && keypadExpanded ? 'is-expanded' : ''}`}
      style={inlineStyle}
      data-export-ignore="true"
      role="region"
      aria-label={`${partLabel} — ${t.liveControlLabel}`}
      onPointerDown={stopBubble}
      onMouseDown={stopBubble}
      onWheel={stopBubble}
    >
      <div className="live-control-header">
        <span className="live-control-title">{partLabel}</span>
        <div className="live-control-actions">
          {part.type === 'keypad-4x4' && !isDesktop && (
            <button
              type="button"
              className={`live-icon-btn ${keypadExpanded ? 'is-active' : ''}`}
              aria-pressed={keypadExpanded}
              aria-label={keypadExpanded ? t.keypadCompact : t.keypadExpand}
              title={keypadExpanded ? t.keypadCompact : t.keypadExpand}
              onClick={() => setKeypadExpanded((prev) => !prev)}
            >
              <ActionIcon name="grid" size={15} />
            </button>
          )}
          <button
            type="button"
            className="live-icon-btn"
            aria-label={t.inspector}
            title={t.inspector}
            onClick={onOpenInspector}
          >
            <ActionIcon name="sliders" size={15} />
          </button>
          <button
            type="button"
            className="live-icon-btn"
            aria-label={t.closeControl}
            title={t.closeControl}
            onClick={onClose}
          >
            <ActionIcon name="close" size={15} />
          </button>
        </div>
      </div>
      <div className="live-control-body">{renderControlBody()}</div>
    </div>
  );
};

export const LivePartControlBar = React.memo(LivePartControlBarInner);
