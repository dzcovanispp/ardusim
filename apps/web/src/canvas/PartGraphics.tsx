import React, { useRef } from 'react';
import {
  CapacitanceUnit,
  DiodeModel,
  LedColor,
  PartInstance,
  PartManifest,
  ResistanceUnit,
  SimSnapshot,
  ldrLuxToOhms,
  resistanceToOhms,
} from '@ardusim/sim-core';
import { formatCapacitance, formatResistance, getResistorColorBands } from '@ardusim/parts';

interface PartGraphicsProps {
  part: PartInstance;
  manifest: PartManifest;
  snapshot: SimSnapshot | null;
  pressed: boolean;
  pressedKeypadKeys?: Set<string>;
  selected: boolean;
  boardBadge?: string;
  isActiveMcu?: boolean;
}

const LED_PALETTE: Record<LedColor, { off: string; on: string; glow: string }> = {
  red: { off: '#8B2626', on: '#FF3B30', glow: '#FF6B6B' },
  green: { off: '#1E6B3A', on: '#22C55E', glow: '#4ADE80' },
  yellow: { off: '#8A6D1B', on: '#FACC15', glow: '#FEF08A' },
  blue: { off: '#1D4E89', on: '#3B82F6', glow: '#93C5FD' },
  white: { off: '#8B9593', on: '#FFFFFF', glow: '#E2E8F0' },
};

const KEYPAD_LABELS = [
  ['1', '2', '3', 'A'],
  ['4', '5', '6', 'B'],
  ['7', '8', '9', 'C'],
  ['*', '0', '#', 'D'],
];

/** Converts 128x64 packed SSD1306 GDDRAM pages into compact SVG path rectangles. */
function buildOledPixelPath(buffer: number[]): string {
  const parts: string[] = [];
  for (let page = 0; page < 8; page++) {
    for (let x = 0; x < 128; x++) {
      const byte = buffer[page * 128 + x] ?? 0;
      if (byte === 0) continue;
      for (let bit = 0; bit < 8; bit++) {
        if (byte & (1 << bit)) {
          const y = page * 8 + bit;
          parts.push(`M${x} ${y}h1v1h-1z`);
        }
      }
    }
  }
  return parts.join('');
}

const PartGraphicsInner: React.FC<PartGraphicsProps> = ({
  part,
  manifest,
  snapshot,
  pressed,
  pressedKeypadKeys,
  selected,
  boardBadge,
  isActiveMcu,
}) => {
  const strokeSel = selected ? 'var(--primary)' : 'transparent';
  const boardLedOn = snapshot?.onboardLeds
    ? Boolean(snapshot.onboardLeds[part.id])
    : Boolean(snapshot?.onboardLed);
  const pwrLedFill = snapshot?.running ? '#22C55E' : '#14532D';
  const safeNum = (val: unknown, fb: number) => {
    const n = Number(val);
    return Number.isFinite(n) ? n : fb;
  };

  const renderMcuBadge = (x: number, y: number) =>
    boardBadge ? (
      <g>
        <rect
          x={x}
          y={y}
          width={38}
          height={14}
          rx={3}
          fill={isActiveMcu ? '#F59E0B' : '#0F172A'}
          stroke={isActiveMcu ? '#FEF3C7' : '#475569'}
          strokeWidth={0.9}
        />
        <text
          x={x + 19}
          y={y + 10}
          textAnchor="middle"
          fill={isActiveMcu ? '#111827' : '#F1F5F9'}
          fontSize={7.5}
          fontWeight={700}
          fontFamily="var(--font-mono)"
        >
          {boardBadge}
        </text>
      </g>
    ) : null;

  const oledState = part.type === 'oled-ssd1306' ? snapshot?.oledDisplays?.[part.id] : undefined;
  const oledRunning = Boolean(snapshot?.running);
  const oledCacheRef = useRef<{ rev: number | undefined; buf: number[] | null; path: string }>({
    rev: undefined,
    buf: null,
    path: '',
  });
  let oledPath = '';
  if (part.type === 'oled-ssd1306') {
    if (!oledState || !oledState.displayOn || !oledRunning) {
      oledCacheRef.current = { rev: undefined, buf: null, path: '' };
    } else {
      const sameRev =
        oledState.revision !== undefined
          ? oledCacheRef.current.rev === oledState.revision
          : oledCacheRef.current.buf === oledState.buffer;
      if (!sameRev) {
        oledCacheRef.current = {
          rev: oledState.revision,
          buf: oledState.buffer,
          path: buildOledPixelPath(oledState.buffer),
        };
      }
      oledPath = oledCacheRef.current.path;
    }
  }

  // --- MCU BOARDS ---
  if (part.type === 'arduino-uno') {
    const running = Boolean(snapshot?.running);
    const lOn = boardLedOn;
    return (
      <g>
        <rect
          x={10}
          y={4}
          width={262}
          height={188}
          rx={6}
          fill="#0B5F66"
          stroke={selected || isActiveMcu ? 'var(--accent)' : '#073F44'}
          strokeWidth={selected || isActiveMcu ? 2.5 : 1.5}
        />
        {renderMcuBadge(42, 168)}
        <rect x={0} y={32} width={34} height={42} rx={3} fill="#CBD5E1" stroke="#475569" strokeWidth={1.2} />
        <rect x={4} y={38} width={22} height={30} rx={2} fill="#94A3B8" />
        <rect x={2} y={132} width={36} height={32} rx={3} fill="#1E293B" stroke="#0F172A" strokeWidth={1.2} />
        <rect x={68} y={6} width={96} height={16} rx={2} fill="#141819" />
        <rect x={170} y={6} width={96} height={16} rx={2} fill="#141819" />
        <rect x={104} y={174} width={72} height={16} rx={2} fill="#141819" />
        <rect x={194} y={174} width={72} height={16} rx={2} fill="#141819" />
        <rect x={112} y={102} width={118} height={38} rx={3} fill="#1B2021" stroke="#334155" strokeWidth={1} />
        <circle cx={120} cy={121} r={3.5} fill="#334155" />
        <text x={171} y={124} textAnchor="middle" fill="#CBD5E1" fontSize={9.5} fontFamily="var(--font-mono)">
          ATMEGA328P
        </text>
        <text x={52} y={92} fill="#E6F4F1" fontSize={14} fontWeight={700} fontFamily="var(--font-sans)">
          UNO
        </text>
        <text x={52} y={106} fill="#99D6D0" fontSize={8.5} fontFamily="var(--font-mono)">
          16 MHz AVR
        </text>
        <g transform="translate(88, 52)">
          <circle cx={0} cy={0} r={4.5} fill={lOn ? '#F59E0B' : '#4A3D1C'} stroke="#0F172A" strokeWidth={0.8} />
          {lOn && <circle cx={0} cy={0} r={8.5} fill="#F59E0B" opacity={0.35} />}
          <text x={9} y={3} fill="#E6F4F1" fontSize={8} fontFamily="var(--font-mono)">L (13)</text>
        </g>
        <g transform="translate(154, 52)">
          <circle cx={0} cy={0} r={4.5} fill={running ? '#22C55E' : '#1E462C'} stroke="#0F172A" strokeWidth={0.8} />
          {running && <circle cx={0} cy={0} r={8} fill="#22C55E" opacity={0.3} />}
          <text x={9} y={3} fill="#E6F4F1" fontSize={8} fontFamily="var(--font-mono)">ON</text>
        </g>
        {manifest.pins.map((pin) => {
          const isTop = pin.y < 100;
          const shortLabel = pin.id
            .replace(/\.\d+$/, '')
            .replace('RESET', 'RST')
            .replace('AREF', 'REF');
          return (
            <g key={pin.id}>
              <rect x={pin.x - 3.5} y={pin.y - 3.5} width={7} height={7} rx={1} fill="#374151" stroke="#0B0F10" strokeWidth={0.8} />
              <g transform={`translate(${pin.x}, ${isTop ? pin.y + 10 : pin.y - 10}) rotate(-90)`}>
                <text
                  className="unflip-rot90"
                  x={0}
                  y={0}
                  textAnchor={isTop ? 'end' : 'start'}
                  dominantBaseline="central"
                  fill="#E2F2F0"
                  fontSize={6.8}
                  fontFamily="var(--font-mono)"
                >
                  {shortLabel}
                </text>
              </g>
            </g>
          );
        })}
      </g>
    );
  }

  if (part.type === 'arduino-nano') {
    const running = Boolean(snapshot?.running);
    const lOn = boardLedOn;
    return (
      <g>
        <rect
          x={14}
          y={4}
          width={206}
          height={88}
          rx={5}
          fill="#0B5F66"
          stroke={selected || isActiveMcu ? 'var(--accent)' : '#073F44'}
          strokeWidth={selected || isActiveMcu ? 2.5 : 1.5}
        />
        {renderMcuBadge(14, -16)}
        {/* Mini-USB connector */}
        <rect x={0} y={30} width={28} height={36} rx={3} fill="#CBD5E1" stroke="#475569" strokeWidth={1.2} />
        <rect x={4} y={35} width={18} height={26} rx={2} fill="#94A3B8" />
        {/* TQFP-32 rotated ATmega328P */}
        <g transform="translate(114, 48) rotate(45)">
          <rect x={-12} y={-12} width={24} height={24} rx={2} fill="#1B2021" stroke="#475569" strokeWidth={1} />
        </g>
        <text x={44} y={46} fill="#E6F4F1" fontSize={10.5} fontWeight={700}>NANO</text>
        <text x={44} y={56} fill="#99D6D0" fontSize={7} fontFamily="var(--font-mono)">328P</text>
        {/* Status LEDs */}
        <circle cx={150} cy={43} r={3.2} fill={lOn ? '#F59E0B' : '#4A3D1C'} />
        <text x={156} y={45.5} fill="#E6F4F1" fontSize={6.5} fontFamily="var(--font-mono)">L</text>
        <circle cx={150} cy={54} r={3.2} fill={running ? '#22C55E' : '#1E462C'} />
        <text x={156} y={56.5} fill="#E6F4F1" fontSize={6.5} fontFamily="var(--font-mono)">PWR</text>
        {/* Reset tactile switch */}
        <rect x={184} y={41} width={14} height={14} rx={2} fill="#E2E8F0" stroke="#475569" strokeWidth={1} />
        <circle cx={191} cy={48} r={4} fill="#F8FAFC" stroke="#64748B" strokeWidth={0.8} />
        {manifest.pins.map((pin) => {
          const isTop = pin.y < 48;
          const shortLabel = pin.id
            .replace(/\.\d+$/, '')
            .replace('RESET', 'RST')
            .replace('AREF', 'REF')
            .replace('3.3V', '3V3');
          return (
            <g key={pin.id}>
              <circle cx={pin.x} cy={pin.y} r={3.4} fill="#D4AF37" stroke="#0B0F10" strokeWidth={0.8} />
              <circle cx={pin.x} cy={pin.y} r={1.5} fill="#1E293B" />
              <g transform={`translate(${pin.x}, ${isTop ? pin.y + 7.5 : pin.y - 7.5}) rotate(-90)`}>
                <text
                  className="unflip-rot90"
                  x={0}
                  y={0}
                  textAnchor={isTop ? 'end' : 'start'}
                  dominantBaseline="central"
                  fill="#E2F2F0"
                  fontSize={5.8}
                  fontFamily="var(--font-mono)"
                >
                  {shortLabel}
                </text>
              </g>
            </g>
          );
        })}
      </g>
    );
  }

  if (part.type === 'arduino-mega') {
    const running = Boolean(snapshot?.running);
    const lOn = boardLedOn;
    return (
      <g>
        <rect
          x={10}
          y={4}
          width={418}
          height={208}
          rx={6}
          fill="#0B5F66"
          stroke={selected || isActiveMcu ? 'var(--accent)' : '#073F44'}
          strokeWidth={selected || isActiveMcu ? 2.5 : 1.5}
        />
        {renderMcuBadge(46, 184)}
        <rect x={0} y={32} width={34} height={42} rx={3} fill="#CBD5E1" stroke="#475569" strokeWidth={1.2} />
        <rect x={4} y={38} width={22} height={30} rx={2} fill="#94A3B8" />
        <rect x={2} y={148} width={36} height={32} rx={3} fill="#1E293B" stroke="#0F172A" strokeWidth={1.2} />
        {/* Header strips */}
        <rect x={64} y={6} width={96} height={16} rx={2} fill="#141819" />
        <rect x={168} y={6} width={96} height={16} rx={2} fill="#141819" />
        <rect x={272} y={6} width={96} height={16} rx={2} fill="#141819" />
        <rect x={90} y={194} width={72} height={16} rx={2} fill="#141819" />
        <rect x={170} y={194} width={96} height={16} rx={2} fill="#141819" />
        <rect x={272} y={194} width={96} height={16} rx={2} fill="#141819" />
        <rect x={397} y={12} width={28} height={192} rx={2} fill="#141819" />
        {/* ATmega2560 QFP-100 chip */}
        <rect x={224} y={76} width={64} height={64} rx={4} fill="#1B2021" stroke="#475569" strokeWidth={1.2} />
        <text x={256} y={106} textAnchor="middle" fill="#CBD5E1" fontSize={8.5} fontFamily="var(--font-mono)">
          ATMEGA
        </text>
        <text x={256} y={118} textAnchor="middle" fill="#CBD5E1" fontSize={8.5} fontFamily="var(--font-mono)">
          2560
        </text>
        <text x={50} y={96} fill="#E6F4F1" fontSize={14} fontWeight={700}>MEGA 2560</text>
        <text x={50} y={111} fill="#99D6D0" fontSize={8} fontFamily="var(--font-mono)">
          54 Digital | 16 Analog
        </text>
        <text x={50} y={123} fill="#99D6D0" fontSize={8} fontFamily="var(--font-mono)">
          4 UART | 16 MHz AVR
        </text>
        <g transform="translate(88, 62)">
          <circle cx={0} cy={0} r={4.2} fill={lOn ? '#F59E0B' : '#4A3D1C'} />
          {lOn && <circle cx={0} cy={0} r={8} fill="#F59E0B" opacity={0.35} />}
          <text x={9} y={3} fill="#E6F4F1" fontSize={8} fontFamily="var(--font-mono)">L (13)</text>
        </g>
        <g transform="translate(154, 62)">
          <circle cx={0} cy={0} r={4.2} fill={running ? '#22C55E' : '#1E462C'} />
          <text x={9} y={3} fill="#E6F4F1" fontSize={8} fontFamily="var(--font-mono)">ON</text>
        </g>
        {manifest.pins.map((pin) => {
          const isRight = pin.exitDir === 'right';
          const isTop = pin.y < 100 && !isRight;
          const shortLabel = pin.id
            .replace(/\.\d+$/, '')
            .replace('RESET', 'RST')
            .replace('AREF', 'REF');
          return (
            <g key={pin.id}>
              <rect x={pin.x - 3} y={pin.y - 3} width={6} height={6} rx={1} fill="#374151" stroke="#0B0F10" strokeWidth={0.7} />
              {!isRight ? (
                <g transform={`translate(${pin.x}, ${isTop ? pin.y + 10.5 : pin.y - 10.5}) rotate(-90)`}>
                  <text
                    className="unflip-rot90"
                    x={0}
                    y={0}
                    textAnchor={isTop ? 'end' : 'start'}
                    dominantBaseline="central"
                    fill="#E2F2F0"
                    fontSize={6.6}
                    fontFamily="var(--font-mono)"
                  >
                    {shortLabel}
                  </text>
                </g>
              ) : Number(pin.id) % 4 === 2 ? (
                <text x={392} y={pin.y + 3} textAnchor="end" fill="#E2F2F0" fontSize={6.5} fontFamily="var(--font-mono)">
                  {pin.id}
                </text>
              ) : null}
            </g>
          );
        })}
      </g>
    );
  }

  // --- BREADBOARD ---
  if (part.type === 'breadboard-half') {
    return (
      <g>
        <rect
          x={0}
          y={0}
          width={manifest.width}
          height={manifest.height}
          rx={6}
          fill="#FAF8F2"
          stroke={selected ? 'var(--primary)' : '#A8A29E'}
          strokeWidth={selected ? 2.5 : 1.5}
        />
        <line x1={18} y1={10} x2={378} y2={10} stroke="#DC2626" strokeWidth={1.6} />
        <line x1={18} y1={34} x2={378} y2={34} stroke="#2563EB" strokeWidth={1.6} />
        <line x1={18} y1={180} x2={378} y2={180} stroke="#DC2626" strokeWidth={1.6} />
        <line x1={18} y1={204} x2={378} y2={204} stroke="#2563EB" strokeWidth={1.6} />
        <text x={12} y={20} fill="#DC2626" fontSize={10} fontWeight={700}>+</text>
        <text x={13} y={31} fill="#2563EB" fontSize={11} fontWeight={700}>-</text>
        <text x={12} y={190} fill="#DC2626" fontSize={10} fontWeight={700}>+</text>
        <text x={13} y={201} fill="#2563EB" fontSize={11} fontWeight={700}>-</text>
        <rect x={14} y={103} width={368} height={8} rx={2} fill="#E7E2D8" stroke="#D6D0C4" strokeWidth={0.8} />
        {[1, 5, 10, 15, 20, 25, 30].map((col) => (
          <text key={col} x={24 + (col - 1) * 12} y={44} textAnchor="middle" fill="#57534E" fontSize={7.5} fontFamily="var(--font-mono)">
            {col}
          </text>
        ))}
        {manifest.pins.map((pin) => (
          <rect key={pin.id} x={pin.x - 2.3} y={pin.y - 2.3} width={4.6} height={4.6} rx={1} fill="#3F3F46" />
        ))}
      </g>
    );
  }

  // --- PASSIVES ---
  if (part.type === 'resistor') {
    const val = Number(part.props.value ?? 220);
    const unit = (part.props.unit as ResistanceUnit) ?? 'ohm';
    const [b1, b2, b3, b4] = getResistorColorBands(resistanceToOhms(val, unit));
    return (
      <g>
        {selected && <rect x={1} y={1} width={82} height={26} rx={5} fill="none" stroke={strokeSel} strokeWidth={2} />}
        <line x1={6} y1={14} x2={22} y2={14} stroke="#94A3B8" strokeWidth={2.6} strokeLinecap="round" />
        <line x1={62} y1={14} x2={78} y2={14} stroke="#94A3B8" strokeWidth={2.6} strokeLinecap="round" />
        <rect x={21} y={5} width={42} height={18} rx={6} fill="#E6CFA8" stroke="#8C6E45" strokeWidth={1.2} />
        <rect x={27} y={5.6} width={4.5} height={16.8} fill={b1} />
        <rect x={35} y={5.6} width={4.5} height={16.8} fill={b2} />
        <rect x={43} y={5.6} width={4.5} height={16.8} fill={b3} />
        <rect x={53} y={5.6} width={4} height={16.8} fill={b4} />
        <text x={42} y={-2} textAnchor="middle" fill="var(--text-primary)" fontSize={9.5} fontWeight={600} fontFamily="var(--font-mono)">
          {formatResistance(val, unit)}
        </text>
      </g>
    );
  }

  if (part.type === 'capacitor') {
    const val = Number(part.props.value ?? 100);
    const unit = (part.props.unit as CapacitanceUnit) ?? 'uf';
    const isElec = part.props.kind !== 'ceramic';
    const capV = snapshot?.capacitorVoltages?.[part.id];
    return (
      <g>
        {selected && <rect x={2} y={2} width={56} height={48} rx={6} fill="none" stroke={strokeSel} strokeWidth={2} />}
        <line x1={18} y1={32} x2={18} y2={48} stroke="#94A3B8" strokeWidth={2.4} />
        <line x1={42} y1={32} x2={42} y2={48} stroke="#94A3B8" strokeWidth={2.4} />
        {isElec ? (
          <>
            <rect x={11} y={6} width={38} height={28} rx={6} fill="#1E3A5F" stroke="#0F233D" strokeWidth={1.3} />
            <rect x={37} y={6.5} width={11} height={27} rx={3} fill="#CBD5E1" />
            <text x={42.5} y={23} textAnchor="middle" fill="#1E293B" fontSize={11} fontWeight={700}>-</text>
            <text x={20} y={23} textAnchor="middle" fill="#E2E8F0" fontSize={10} fontWeight={700}>+</text>
          </>
        ) : (
          <>
            <ellipse cx={30} cy={20} rx={17} ry={13} fill="#D97706" stroke="#92400E" strokeWidth={1.3} />
            <text x={30} y={23} textAnchor="middle" fill="#FFFBEB" fontSize={8.5} fontWeight={700} fontFamily="var(--font-mono)">CER</text>
          </>
        )}
        <text x={30} y={-2} textAnchor="middle" fill="var(--text-primary)" fontSize={9.5} fontWeight={600} fontFamily="var(--font-mono)">
          {formatCapacitance(val, unit)}
        </text>
        {capV !== undefined && snapshot?.running && (
          <text x={30} y={61} textAnchor="middle" fill="var(--primary)" fontSize={9} fontWeight={600} fontFamily="var(--font-mono)">
            {capV.toFixed(2)}V
          </text>
        )}
      </g>
    );
  }

  if (part.type === 'diode') {
    const model = (part.props.model as DiodeModel) ?? '1N4007';
    const conducting = Boolean(snapshot?.diodeConducting?.[part.id]);
    const bodyFill = model === 'zener' ? '#B45309' : model === '1N5819' ? '#334155' : '#18181B';
    return (
      <g>
        {selected && <rect x={1} y={1} width={82} height={26} rx={5} fill="none" stroke={strokeSel} strokeWidth={2} />}
        <line x1={6} y1={14} x2={22} y2={14} stroke="#94A3B8" strokeWidth={2.6} />
        <line x1={62} y1={14} x2={78} y2={14} stroke="#94A3B8" strokeWidth={2.6} />
        <rect x={21} y={5} width={42} height={18} rx={4} fill={bodyFill} stroke="#0F172A" strokeWidth={1.2} />
        <rect x={51} y={5.6} width={6} height={16.8} fill="#E2E8F0" />
        <path
          d="M31 14 H45 M41 10 L46 14 L41 18"
          fill="none"
          stroke={conducting ? '#4ADE80' : '#94A3B8'}
          strokeWidth={1.6}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <text x={42} y={-2} textAnchor="middle" fill="var(--text-primary)" fontSize={9} fontWeight={600} fontFamily="var(--font-mono)">
          {model === 'zener' ? `Z ${part.props.zenerVz ?? 3.3}V` : model}
        </text>
      </g>
    );
  }

  // --- SENSORS ---
  if (part.type === 'hc-sr04') {
    const cm = Number(part.props.distanceCm ?? 45);
    return (
      <g>
        <rect x={2} y={4} width={112} height={48} rx={5} fill="#1D4ED8" stroke={selected ? 'var(--accent)' : '#1E3A8A'} strokeWidth={selected ? 2.5 : 1.4} />
        {/* Twin transducer cans */}
        <circle cx={30} cy={28} r={17} fill="#E2E8F0" stroke="#475569" strokeWidth={2} />
        <circle cx={30} cy={28} r={11} fill="#334155" />
        <circle cx={86} cy={28} r={17} fill="#E2E8F0" stroke="#475569" strokeWidth={2} />
        <circle cx={86} cy={28} r={11} fill="#334155" />
        <text x={58} y={24} textAnchor="middle" fill="#EFF6FF" fontSize={7.5} fontWeight={700} fontFamily="var(--font-mono)">HC-SR04</text>
        <text x={58} y={37} textAnchor="middle" fill="#FDE047" fontSize={8.5} fontWeight={700} fontFamily="var(--font-mono)">{cm} cm</text>
        {manifest.pins.map((p) => (
          <line key={p.id} x1={p.x} y1={52} x2={p.x} y2={60} stroke="#CBD5E1" strokeWidth={2.4} />
        ))}
      </g>
    );
  }

  if (part.type === 'dht22') {
    const is11 = part.props.model === 'DHT11';
    const temp = Number(part.props.tempC ?? 27.5);
    const hum = Number(part.props.humidityPct ?? 60);
    return (
      <g>
        <rect
          x={6}
          y={4}
          width={56}
          height={56}
          rx={5}
          fill={is11 ? '#2563EB' : '#F8FAFC'}
          stroke={selected ? 'var(--primary)' : '#475569'}
          strokeWidth={selected ? 2.5 : 1.4}
        />
        {/* Sensor grille */}
        {[14, 22, 30, 38].map((y) => (
          <line key={y} x1={16} y1={y} x2={52} y2={y} stroke={is11 ? '#93C5FD' : '#CBD5E1'} strokeWidth={2.4} strokeDasharray="5 3" />
        ))}
        <text x={34} y={53} textAnchor="middle" fill={is11 ? '#FFFFFF' : '#0F172A'} fontSize={8} fontWeight={700} fontFamily="var(--font-mono)">
          {is11 ? 'DHT11' : 'DHT22'}
        </text>
        <text x={34} y={-3} textAnchor="middle" fill="var(--text-primary)" fontSize={8.5} fontWeight={600} fontFamily="var(--font-mono)">
          {temp.toFixed(1)}°C {Math.round(hum)}%
        </text>
        {manifest.pins.map((p) => (
          <line key={p.id} x1={p.x} y1={60} x2={p.x} y2={72} stroke="#94A3B8" strokeWidth={2.4} />
        ))}
      </g>
    );
  }

  if (part.type === 'pir') {
    const motion = Boolean(part.props.motion);
    return (
      <g>
        <rect x={6} y={4} width={60} height={54} rx={6} fill="#15803D" stroke={selected ? 'var(--accent)' : '#14532D'} strokeWidth={selected ? 2.5 : 1.4} />
        <circle cx={36} cy={31} r={20} fill={motion ? '#FEF08A' : '#F8FAFC'} stroke={motion ? '#D97706' : '#94A3B8'} strokeWidth={2} />
        <circle cx={36} cy={31} r={11} fill="none" stroke="#94A3B8" strokeWidth={1} strokeDasharray="3 2" />
        <text x={36} y={-3} textAnchor="middle" fill={motion ? 'var(--accent)' : 'var(--text-primary)'} fontSize={8.5} fontWeight={700} fontFamily="var(--font-mono)">
          PIR {motion ? 'ACTIVE' : 'IDLE'}
        </text>
        {manifest.pins.map((p) => (
          <line key={p.id} x1={p.x} y1={58} x2={p.x} y2={68} stroke="#94A3B8" strokeWidth={2.4} />
        ))}
      </g>
    );
  }

  if (part.type === 'ldr') {
    const lux = Number(part.props.lux ?? 300);
    const ohms = ldrLuxToOhms(lux);
    return (
      <g>
        {selected && <rect x={4} y={2} width={52} height={48} rx={6} fill="none" stroke={strokeSel} strokeWidth={2} />}
        <line x1={24} y1={34} x2={24} y2={52} stroke="#94A3B8" strokeWidth={2.4} />
        <line x1={36} y1={34} x2={36} y2={52} stroke="#94A3B8" strokeWidth={2.4} />
        <circle cx={30} cy={22} r={14} fill="#FDE68A" stroke="#92400E" strokeWidth={1.4} />
        <path d="M21 17 H39 M21 22 H39 M21 27 H39" stroke="#B91C1C" strokeWidth={2} strokeLinecap="round" />
        <text x={30} y={-2} textAnchor="middle" fill="var(--text-primary)" fontSize={8.5} fontWeight={600} fontFamily="var(--font-mono)">
          {lux}lx ({ohms >= 1000 ? `${(ohms / 1000).toFixed(1)}k` : ohms}Ω)
        </text>
      </g>
    );
  }

  if (part.type === 'lm35') {
    const temp = Number(part.props.tempC ?? 28);
    return (
      <g>
        {selected && <rect x={2} y={2} width={52} height={50} rx={6} fill="none" stroke={strokeSel} strokeWidth={2} />}
        {manifest.pins.map((p) => (
          <line key={p.id} x1={p.x} y1={36} x2={p.x} y2={54} stroke="#94A3B8" strokeWidth={2.4} />
        ))}
        <path d="M12 36 V14 Q28 6 44 14 V36 Z" fill="#1E293B" stroke="#0F172A" strokeWidth={1.3} />
        <text x={28} y={27} textAnchor="middle" fill="#E2E8F0" fontSize={8.5} fontWeight={700} fontFamily="var(--font-mono)">LM35</text>
        <text x={28} y={-2} textAnchor="middle" fill="var(--text-primary)" fontSize={8.5} fontWeight={600} fontFamily="var(--font-mono)">
          {temp}°C ({Math.round(temp * 10)}mV)
        </text>
      </g>
    );
  }

  if (part.type === 'mq2') {
    const gas = Number(part.props.gasPct ?? 18);
    const thresh = Number(part.props.thresholdPct ?? 50);
    const alarm = gas >= thresh;
    return (
      <g>
        <rect x={4} y={4} width={64} height={58} rx={5} fill="#1E3A8A" stroke={selected ? 'var(--accent)' : '#172554'} strokeWidth={selected ? 2.5 : 1.4} />
        <circle cx={36} cy={30} r={18} fill="#94A3B8" stroke="#475569" strokeWidth={2} />
        <circle cx={36} cy={30} r={12} fill="#CBD5E1" stroke="#64748B" strokeDasharray="2 2" />
        <circle cx={58} cy={52} r={3.5} fill={alarm ? '#EF4444' : '#334155'} />
        <text x={36} y={-3} textAnchor="middle" fill={alarm ? 'var(--danger)' : 'var(--text-primary)'} fontSize={8.5} fontWeight={700} fontFamily="var(--font-mono)">
          MQ-2 {gas}%
        </text>
        {manifest.pins.map((p) => (
          <line key={p.id} x1={p.x} y1={62} x2={p.x} y2={72} stroke="#94A3B8" strokeWidth={2.4} />
        ))}
      </g>
    );
  }

  if (part.type === 'ir-obstacle') {
    const distanceCm = Math.min(30, Math.max(2, safeNum(part.props.distanceCm, 20)));
    const thresholdCm = Math.min(30, Math.max(2, safeNum(part.props.thresholdCm, 10)));
    const detected = distanceCm <= thresholdCm;
    return (
      <g>
        <rect x={6} y={12} width={60} height={60} rx={5} fill="#1D4ED8" stroke={selected ? 'var(--accent)' : '#1E3A8A'} strokeWidth={selected ? 2.5 : 1.4} />
        {/* Twin IR emitter (dark) & receiver (clear) LEDs */}
        <circle cx={24} cy={12} r={6.5} fill="#1E293B" stroke="#0F172A" strokeWidth={1.2} />
        <circle cx={48} cy={12} r={6.5} fill="#E2E8F0" stroke="#64748B" strokeWidth={1.2} />
        {/* Blue trimpot */}
        <rect x={26} y={32} width={20} height={18} rx={2} fill="#0284C7" stroke="#0369A1" strokeWidth={1} />
        <circle cx={36} cy={41} r={5} fill="#E0F2FE" />
        {/* PWR + Obstacle LEDs */}
        <circle cx={14} cy={60} r={3} fill={pwrLedFill} />
        <circle cx={58} cy={60} r={3.5} fill={detected ? '#EF4444' : '#334155'} />
        <text x={36} y={-2} textAnchor="middle" fill={detected ? 'var(--danger)' : 'var(--text-primary)'} fontSize={8.5} fontWeight={700} fontFamily="var(--font-mono)">
          IR {distanceCm}cm
        </text>
        {manifest.pins.map((p) => (
          <line key={p.id} x1={p.x} y1={72} x2={p.x} y2={80} stroke="#94A3B8" strokeWidth={2.4} />
        ))}
      </g>
    );
  }

  if (part.type === 'soil-moisture') {
    const moisturePct = Math.min(100, Math.max(0, safeNum(part.props.moisturePct, 35)));
    const thresholdPct = Math.min(95, Math.max(5, safeNum(part.props.thresholdPct, 50)));
    const wet = moisturePct >= thresholdPct;
    const wetH = Math.round((moisturePct / 100) * 38);
    return (
      <g>
        {/* Comparator PCB */}
        <rect x={8} y={48} width={56} height={32} rx={4} fill="#1E40AF" stroke={selected ? 'var(--accent)' : '#172554'} strokeWidth={selected ? 2.5 : 1.3} />
        {/* Dual gold fork probe */}
        <rect x={18} y={6} width={11} height={42} rx={4} fill="#B45309" stroke="#F59E0B" strokeWidth={1.2} />
        <rect x={43} y={6} width={11} height={42} rx={4} fill="#B45309" stroke="#F59E0B" strokeWidth={1.2} />
        {wetH > 0 && (
          <>
            <rect x={18} y={48 - wetH} width={11} height={wetH} rx={2} fill="#0EA5E9" opacity={0.45} />
            <rect x={43} y={48 - wetH} width={11} height={wetH} rx={2} fill="#0EA5E9" opacity={0.45} />
          </>
        )}
        <circle cx={16} cy={70} r={2.8} fill={pwrLedFill} />
        <circle cx={56} cy={70} r={3.2} fill={wet ? '#10B981' : '#334155'} />
        <text x={36} y={-2} textAnchor="middle" fill={wet ? 'var(--primary)' : 'var(--text-primary)'} fontSize={8.5} fontWeight={700} fontFamily="var(--font-mono)">
          SOIL {moisturePct}%
        </text>
        {manifest.pins.map((p) => (
          <line key={p.id} x1={p.x} y1={80} x2={p.x} y2={88} stroke="#94A3B8" strokeWidth={2.4} />
        ))}
      </g>
    );
  }

  if (part.type === 'water-level') {
    const levelPct = Math.min(100, Math.max(0, safeNum(part.props.levelPct, 25)));
    const fillH = Math.round((levelPct / 100) * 56);
    return (
      <g>
        <rect x={6} y={6} width={48} height={74} rx={4} fill="#B91C1C" stroke={selected ? 'var(--accent)' : '#7F1D1D'} strokeWidth={selected ? 2.5 : 1.4} />
        {/* Parallel exposed copper sense traces */}
        {[14, 21, 28, 35, 42].map((tx) => (
          <line key={tx} x1={tx} y1={14} x2={tx} y2={70} stroke="#F59E0B" strokeWidth={2} />
        ))}
        {/* Translucent rising water overlay */}
        {fillH > 0 && (
          <rect x={8} y={70 - fillH} width={44} height={fillH} rx={2} fill="#06B6D4" opacity={0.5} />
        )}
        <circle cx={13} cy={74} r={2.5} fill={pwrLedFill} />
        <text x={30} y={-2} textAnchor="middle" fill="var(--primary)" fontSize={8.5} fontWeight={700} fontFamily="var(--font-mono)">
          H2O {levelPct}%
        </text>
        {manifest.pins.map((p) => (
          <line key={p.id} x1={p.x} y1={80} x2={p.x} y2={88} stroke="#94A3B8" strokeWidth={2.4} />
        ))}
      </g>
    );
  }

  if (part.type === 'rain-sensor') {
    const rainPct = Math.min(100, Math.max(0, safeNum(part.props.rainPct, 0)));
    const thresholdPct = Math.min(95, Math.max(5, safeNum(part.props.thresholdPct, 40)));
    const raining = rainPct >= thresholdPct;
    const dropCount = Math.round((rainPct / 100) * 6);
    const dropCoords: Array<[number, number]> = [[20, 18], [42, 22], [64, 18], [28, 34], [54, 34], [40, 44]];
    return (
      <g>
        {/* Rain sensing plate */}
        <rect x={8} y={6} width={68} height={46} rx={4} fill="#1E293B" stroke={selected ? 'var(--accent)' : '#0F172A'} strokeWidth={selected ? 2.5 : 1.4} />
        {[14, 22, 30, 38, 46, 54, 62, 70].map((rx) => (
          <line key={rx} x1={rx} y1={12} x2={rx} y2={46} stroke="#CBD5E1" strokeWidth={2} />
        ))}
        {/* Progressive water droplets */}
        {dropCoords.slice(0, dropCount).map(([cx, cy], idx) => (
          <circle key={idx} cx={cx} cy={cy} r={4.2} fill="#38BDF8" opacity={0.85} />
        ))}
        {/* Blue comparator strip */}
        <rect x={12} y={54} width={60} height={26} rx={3} fill="#1D4ED8" stroke="#1E3A8A" strokeWidth={1.2} />
        <circle cx={20} cy={67} r={2.8} fill={pwrLedFill} />
        <circle cx={64} cy={67} r={3.2} fill={raining ? '#38BDF8' : '#334155'} />
        <text x={42} y={-2} textAnchor="middle" fill={raining ? 'var(--primary)' : 'var(--text-primary)'} fontSize={8.5} fontWeight={700} fontFamily="var(--font-mono)">
          RAIN {rainPct}%
        </text>
        {manifest.pins.map((p) => (
          <line key={p.id} x1={p.x} y1={80} x2={p.x} y2={88} stroke="#94A3B8" strokeWidth={2.4} />
        ))}
      </g>
    );
  }

  // --- DISPLAYS ---
  if (part.type === 'lcd-1602-i2c') {
    const lcd = snapshot?.lcdDisplays?.[part.id];
    const isBlue = part.props.color === 'blue';
    const lit = Boolean(snapshot?.running && lcd?.backlight);
    const screenBg = isBlue ? (lit ? '#1D4ED8' : '#1E293B') : lit ? '#84CC16' : '#3F6212';
    const screenFg = isBlue ? '#F8FAFC' : '#1A2E05';
    const row0 = snapshot?.running && lcd ? lcd.rows[0] : 'LCD 16x2 I2C    ';
    const row1 = snapshot?.running && lcd ? lcd.rows[1] : `Addr 0x${Number(part.props.i2cAddress ?? 0x27).toString(16).toUpperCase()}       `;
    return (
      <g>
        <rect x={14} y={4} width={178} height={84} rx={5} fill="#166534" stroke={selected ? 'var(--accent)' : '#14532D'} strokeWidth={selected ? 2.5 : 1.5} />
        <rect x={24} y={16} width={158} height={58} rx={3} fill="#0F172A" />
        <g className="unflip-display">
          <rect x={30} y={22} width={146} height={46} rx={2} fill={screenBg} />
          <text x={36} y={40} fill={screenFg} fontSize={12} fontWeight={600} fontFamily="var(--font-mono)" xmlSpace="preserve">
            {row0}
          </text>
          <text x={36} y={59} fill={screenFg} fontSize={12} fontWeight={600} fontFamily="var(--font-mono)" xmlSpace="preserve">
            {row1}
          </text>
        </g>
        {manifest.pins.map((p) => (
          <g key={p.id}>
            <line x1={6} y1={p.y} x2={16} y2={p.y} stroke="#CBD5E1" strokeWidth={2.4} />
            <text x={18} y={p.y + 3} fill="#DCFCE7" fontSize={6.5} fontFamily="var(--font-mono)">{p.label}</text>
          </g>
        ))}
      </g>
    );
  }

  if (part.type === 'oled-ssd1306') {
    const oled = snapshot?.oledDisplays?.[part.id];
    const displayOn = Boolean(snapshot?.running && oled?.displayOn);
    const inv = Boolean(oled?.inverted);
    return (
      <g>
        <rect x={4} y={14} width={148} height={90} rx={5} fill="#1E3A8A" stroke={selected ? 'var(--accent)' : '#172554'} strokeWidth={selected ? 2.5 : 1.5} />
        <rect x={12} y={28} width={132} height={68} rx={2} fill="#020617" stroke="#334155" strokeWidth={1} />
        <g className="unflip-display">
          <rect x={14} y={30} width={128} height={64} fill={inv && displayOn ? '#38BDF8' : '#020617'} />
          {displayOn && oledPath ? (
            <g transform="translate(14, 30)">
              <path d={oledPath} fill={inv ? '#020617' : '#38BDF8'} />
            </g>
          ) : (
            <text x={78} y={65} textAnchor="middle" fill="#64748B" fontSize={9} fontFamily="var(--font-mono)">
              OLED 128x64
            </text>
          )}
        </g>
        {manifest.pins.map((p) => (
          <g key={p.id}>
            <line x1={p.x} y1={6} x2={p.x} y2={16} stroke="#CBD5E1" strokeWidth={2.2} />
            <text x={p.x} y={24} textAnchor="middle" fill="#DBEAFE" fontSize={6} fontFamily="var(--font-mono)">{p.label}</text>
          </g>
        ))}
      </g>
    );
  }

  if (part.type === 'seven-seg') {
    const segs = snapshot?.running ? (snapshot.sevenSegStates?.[part.id] ?? {}) : {};
    const segFill = (k: string) => ((segs[k] ?? 0) > 0.1 ? '#EF4444' : '#334155');
    return (
      <g>
        <rect x={6} y={14} width={60} height={68} rx={4} fill="#18181B" stroke={selected ? 'var(--primary)' : '#3F3F46'} strokeWidth={selected ? 2.5 : 1.4} />
        <g className="unflip-display">
          {/* Classic 7 segments: a, b, c, d, e, f, g, dp */}
          <rect x={22} y={22} width={24} height={5} rx={2} fill={segFill('a')} />
          <rect x={46} y={27} width={5} height={19} rx={2} fill={segFill('b')} />
          <rect x={46} y={50} width={5} height={19} rx={2} fill={segFill('c')} />
          <rect x={22} y={69} width={24} height={5} rx={2} fill={segFill('d')} />
          <rect x={17} y={50} width={5} height={19} rx={2} fill={segFill('e')} />
          <rect x={17} y={27} width={5} height={19} rx={2} fill={segFill('f')} />
          <rect x={22} y={45.5} width={24} height={5} rx={2} fill={segFill('g')} />
          <circle cx={56} cy={71} r={3} fill={segFill('dp')} />
        </g>
        {manifest.pins.map((p) => (
          <line key={p.id} x1={p.x} y1={p.y < 50 ? 6 : 82} x2={p.x} y2={p.y < 50 ? 14 : 90} stroke="#94A3B8" strokeWidth={2.2} />
        ))}
      </g>
    );
  }

  // --- OUTPUTS & MOTORS ---
  if (part.type === 'led') {
    const color = (part.props.color as LedColor) ?? 'red';
    const pal = LED_PALETTE[color] ?? LED_PALETTE.red;
    const ledState = snapshot?.ledStates?.[part.id];
    const brightness = snapshot?.running ? (ledState?.brightness ?? 0) : 0;
    const overcurrent = Boolean(snapshot?.running && ledState?.overcurrent);
    return (
      <g>
        {selected && <rect x={2} y={2} width={40} height={54} rx={6} fill="none" stroke={strokeSel} strokeWidth={2} />}
        {brightness > 0.05 && (
          <circle cx={22} cy={22} r={18 + brightness * 6} fill={pal.glow} opacity={0.18 + brightness * 0.35} />
        )}
        <line x1={16} y1={36} x2={16} y2={54} stroke="#94A3B8" strokeWidth={2.4} />
        <line x1={28} y1={36} x2={28} y2={54} stroke="#94A3B8" strokeWidth={2.4} />
        <path
          d="M11 35 V21 A11 11 0 0 1 33 21 V35 Z"
          fill={brightness > 0.05 ? pal.on : pal.off}
          stroke="#1E293B"
          strokeWidth={1.2}
          opacity={brightness > 0.05 ? 0.55 + brightness * 0.45 : 0.9}
        />
        <rect x={9} y={33} width={26} height={5} rx={1.5} fill={brightness > 0.05 ? pal.on : pal.off} stroke="#1E293B" strokeWidth={1} />
        <text x={11} y={49} fill="var(--text-muted)" fontSize={8} fontWeight={700}>+</text>
        <text x={31} y={49} fill="var(--text-muted)" fontSize={8} fontWeight={700}>-</text>
        {overcurrent && (
          <g transform="translate(34, 8)">
            <circle cx={0} cy={0} r={8} fill="#B42318" />
            <text x={0} y={3.5} textAnchor="middle" fill="#FFFFFF" fontSize={11} fontWeight={700}>!</text>
          </g>
        )}
      </g>
    );
  }

  if (part.type === 'rgb-led') {
    const rgb = snapshot?.running ? (snapshot.rgbLedStates?.[part.id] ?? { r: 0, g: 0, b: 0 }) : { r: 0, g: 0, b: 0 };
    const lit = rgb.r + rgb.g + rgb.b > 0.05;
    const fill = lit
      ? `rgb(${Math.round(rgb.r * 255)}, ${Math.round(rgb.g * 255)}, ${Math.round(rgb.b * 255)})`
      : '#CBD5E1';
    return (
      <g>
        {selected && <rect x={2} y={2} width={56} height={56} rx={6} fill="none" stroke={strokeSel} strokeWidth={2} />}
        {lit && <circle cx={30} cy={22} r={22} fill={fill} opacity={0.35} />}
        {manifest.pins.map((p) => (
          <line key={p.id} x1={p.x} y1={38} x2={p.x} y2={56} stroke="#94A3B8" strokeWidth={2.2} />
        ))}
        <path d="M16 37 V22 A14 14 0 0 1 44 22 V37 Z" fill={fill} stroke="#334155" strokeWidth={1.3} />
        <text x={30} y={-2} textAnchor="middle" fill="var(--text-primary)" fontSize={8.5} fontWeight={600} fontFamily="var(--font-mono)">RGB</text>
      </g>
    );
  }

  if (part.type === 'buzzer') {
    const hz = snapshot?.running ? (snapshot.buzzerHz?.[part.id] ?? 0) : 0;
    return (
      <g>
        {selected && <rect x={2} y={2} width={56} height={58} rx={6} fill="none" stroke={strokeSel} strokeWidth={2} />}
        <line x1={24} y1={46} x2={24} y2={60} stroke="#94A3B8" strokeWidth={2.4} />
        <line x1={36} y1={46} x2={36} y2={60} stroke="#94A3B8" strokeWidth={2.4} />
        <circle cx={30} cy={28} r={20} fill="#18181B" stroke="#3F3F46" strokeWidth={1.5} />
        <circle cx={30} cy={28} r={6} fill="#334155" stroke="#64748B" strokeWidth={1} />
        {hz > 20 && (
          <>
            <circle cx={30} cy={28} r={24} fill="none" stroke="var(--accent)" strokeWidth={1.5} strokeDasharray="4 4" />
            <text x={30} y={-2} textAnchor="middle" fill="var(--accent)" fontSize={8.5} fontWeight={700} fontFamily="var(--font-mono)">
              {hz} Hz
            </text>
          </>
        )}
        <text x={18} y={20} fill="#E2E8F0" fontSize={8} fontWeight={700}>+</text>
      </g>
    );
  }

  if (part.type === 'relay') {
    const on = Boolean(snapshot?.running && snapshot.relayEnergized?.[part.id]);
    return (
      <g>
        <rect x={12} y={4} width={68} height={64} rx={5} fill="#0F766E" stroke={selected ? 'var(--accent)' : '#115E59'} strokeWidth={selected ? 2.5 : 1.5} />
        <rect x={26} y={12} width={40} height={48} rx={3} fill="#2563EB" stroke="#1E40AF" strokeWidth={1.2} />
        <text x={46} y={30} textAnchor="middle" fill="#EFF6FF" fontSize={7.5} fontWeight={700} fontFamily="var(--font-mono)">5V RELAY</text>
        <circle cx={20} cy={14} r={3.5} fill={on ? '#22C55E' : '#14532D'} />
        {/* Live SPDT switch schematic inside relay body */}
        <line x1={34} y1={46} x2={56} y2={on ? 38 : 52} stroke="#FDE047" strokeWidth={2} strokeLinecap="round" />
        <circle cx={34} cy={46} r={2} fill="#FDE047" />
        <circle cx={58} cy={38} r={2} fill="#BFDBFE" />
        <circle cx={58} cy={52} r={2} fill="#BFDBFE" />
        {manifest.pins.map((p) => (
          <line key={p.id} x1={p.x < 45 ? 6 : 80} y1={p.y} x2={p.x < 45 ? 14 : 86} y2={p.y} stroke="#CBD5E1" strokeWidth={2.4} />
        ))}
      </g>
    );
  }

  if (part.type === 'servo') {
    const angle = snapshot?.running ? (snapshot.servoAngles?.[part.id] ?? 90) : 90;
    return (
      <g>
        <rect x={8} y={14} width={80} height={46} rx={5} fill="#2563EB" stroke={selected ? 'var(--accent)' : '#1E3A8A'} strokeWidth={selected ? 2.5 : 1.5} />
        <rect x={2} y={24} width={92} height={10} rx={2} fill="#1D4ED8" />
        {/* Rotating servo horn centered at (34, 37) */}
        <circle cx={34} cy={37} r={13} fill="#1E40AF" stroke="#93C5FD" strokeWidth={1} />
        <g transform={`rotate(${angle - 90} 34 37)`}>
          <rect x={30} y={12} width={8} height={29} rx={4} fill="#F8FAFC" stroke="#475569" strokeWidth={1.1} />
          <circle cx={34} cy={37} r={3.5} fill="#334155" />
        </g>
        <text x={68} y={40} textAnchor="middle" fill="#EFF6FF" fontSize={9.5} fontWeight={700} fontFamily="var(--font-mono)">
          {angle}°
        </text>
        {manifest.pins.map((p) => (
          <line key={p.id} x1={p.x} y1={60} x2={p.x} y2={72} stroke={p.id === 'VCC' ? '#DC2626' : p.id === 'SIG' ? '#D97706' : '#334155'} strokeWidth={2.6} />
        ))}
      </g>
    );
  }

  if (part.type === 'servo-360') {
    const s360 = snapshot?.running ? snapshot.servo360States?.[part.id] : undefined;
    const angleDeg = s360?.angleDeg ?? 0;
    const rpm = s360?.rpm ?? 0;
    const dirLabel = s360?.direction === 'cw' ? 'CW' : s360?.direction === 'ccw' ? 'CCW' : 'STOP';
    return (
      <g>
        <rect x={8} y={14} width={80} height={46} rx={5} fill="#0F172A" stroke={selected ? 'var(--accent)' : '#334155'} strokeWidth={selected ? 2.5 : 1.5} />
        <rect x={2} y={24} width={92} height={10} rx={2} fill="#1E293B" />
        {/* Continuous 360° spoked wheel rotor centered at (34, 37) */}
        <circle cx={34} cy={37} r={17} fill="#1E293B" stroke="#38BDF8" strokeWidth={1.5} />
        <g transform={`rotate(${angleDeg} 34 37)`}>
          <line x1={34} y1={22} x2={34} y2={52} stroke="#F8FAFC" strokeWidth={2.6} strokeLinecap="round" />
          <line x1={19} y1={37} x2={49} y2={37} stroke="#94A3B8" strokeWidth={2.2} strokeLinecap="round" />
          <circle cx={34} cy={24} r={2.2} fill="#F59E0B" />
          <circle cx={34} cy={37} r={4} fill="#0F6660" stroke="#F8FAFC" strokeWidth={1} />
        </g>
        <text x={69} y={34} textAnchor="middle" fill="#38BDF8" fontSize={8} fontWeight={700} fontFamily="var(--font-mono)">
          {dirLabel}
        </text>
        <text x={69} y={45} textAnchor="middle" fill="#F8FAFC" fontSize={7.5} fontWeight={600} fontFamily="var(--font-mono)">
          {Math.abs(rpm)} RPM
        </text>
        {manifest.pins.map((p) => (
          <line key={p.id} x1={p.x} y1={60} x2={p.x} y2={72} stroke={p.id === 'VCC' ? '#DC2626' : p.id === 'SIG' ? '#D97706' : '#334155'} strokeWidth={2.6} />
        ))}
      </g>
    );
  }

  if (part.type === 'dc-motor') {
    const motor = snapshot?.running ? (snapshot.motorStates?.[part.id] ?? { voltage: 0, rpm: 0 }) : { voltage: 0, rpm: 0 };
    const spinAngle = ((snapshot?.timeMs ?? 0) * motor.rpm * 0.006) % 360;
    return (
      <g>
        {selected && <rect x={2} y={2} width={80} height={70} rx={6} fill="none" stroke={strokeSel} strokeWidth={2} />}
        <line x1={30} y1={56} x2={30} y2={72} stroke="#DC2626" strokeWidth={2.5} />
        <line x1={54} y1={56} x2={54} y2={72} stroke="#334155" strokeWidth={2.5} />
        <circle cx={42} cy={34} r={24} fill="#CBD5E1" stroke="#475569" strokeWidth={1.8} />
        <g transform={`rotate(${spinAngle} 42 34)`}>
          <rect x={39} y={14} width={6} height={40} rx={3} fill="#0F6660" />
          <rect x={22} y={31} width={40} height={6} rx={3} fill="#0F6660" />
        </g>
        <circle cx={42} cy={34} r={7} fill="#334155" />
        <text x={42} y={-2} textAnchor="middle" fill="var(--text-primary)" fontSize={8.5} fontWeight={600} fontFamily="var(--font-mono)">
          {motor.rpm !== 0 ? `${motor.rpm} RPM (${motor.voltage.toFixed(1)}V)` : 'DC Motor'}
        </text>
      </g>
    );
  }

  // --- INPUTS ---
  if (part.type === 'pushbutton') {
    const active = pressed || Boolean(part.props.locked);
    return (
      <g>
        {selected && <rect x={1} y={1} width={54} height={54} rx={6} fill="none" stroke={strokeSel} strokeWidth={2} />}
        <rect x={7} y={7} width={6} height={10} rx={1} fill="#94A3B8" />
        <rect x={43} y={7} width={6} height={10} rx={1} fill="#94A3B8" />
        <rect x={7} y={39} width={6} height={10} rx={1} fill="#94A3B8" />
        <rect x={43} y={39} width={6} height={10} rx={1} fill="#94A3B8" />
        <rect x={10} y={10} width={36} height={36} rx={4} fill="#CBD5E1" stroke="#475569" strokeWidth={1.4} />
        <circle
          cx={28}
          cy={28}
          r={active ? 10.5 : 12}
          fill={active ? '#0F6660' : '#334155'}
          stroke={active ? '#2DD4BF' : '#0F172A'}
          strokeWidth={1.6}
        />
        {Boolean(part.props.locked) && (
          <text x={28} y={64} textAnchor="middle" fill="var(--accent)" fontSize={8} fontWeight={700} fontFamily="var(--font-mono)">
            HOLD
          </text>
        )}
      </g>
    );
  }

  if (part.type === 'potentiometer') {
    const pos = Math.min(1, Math.max(0, Number(part.props.position ?? 0.5)));
    const val = Number(part.props.value ?? 10);
    const unit = (part.props.unit as ResistanceUnit) ?? 'kohm';
    const angleDeg = -135 + pos * 270;
    return (
      <g>
        {selected && <rect x={2} y={2} width={60} height={64} rx={6} fill="none" stroke={strokeSel} strokeWidth={2} />}
        <line x1={20} y1={52} x2={20} y2={64} stroke="#94A3B8" strokeWidth={2.4} />
        <line x1={32} y1={52} x2={32} y2={64} stroke="#94A3B8" strokeWidth={2.4} />
        <line x1={44} y1={52} x2={44} y2={64} stroke="#94A3B8" strokeWidth={2.4} />
        <rect x={10} y={8} width={44} height={44} rx={6} fill="#1E40AF" stroke="#1E3A8A" strokeWidth={1.4} />
        <circle cx={32} cy={30} r={15} fill="#F8FAFC" stroke="#334155" strokeWidth={1.4} />
        <g transform={`rotate(${angleDeg} 32 30)`}>
          <line x1={32} y1={30} x2={32} y2={17} stroke="#0F6660" strokeWidth={3} strokeLinecap="round" />
        </g>
        <text x={32} y={-2} textAnchor="middle" fill="var(--text-primary)" fontSize={9} fontWeight={600} fontFamily="var(--font-mono)">
          {formatResistance(val, unit)} ({Math.round(pos * 100)}%)
        </text>
      </g>
    );
  }

  if (part.type === 'keypad-4x4') {
    return (
      <g>
        <rect x={4} y={4} width={108} height={112} rx={6} fill="#1F2937" stroke={selected ? 'var(--accent)' : '#111827'} strokeWidth={selected ? 2.5 : 1.5} />
        {KEYPAD_LABELS.map((row, r) =>
          row.map((label, c) => {
            const token = `${part.id}:${r}:${c}`;
            const isDown = Boolean(pressedKeypadKeys?.has(token) || part.props.activeKey === `${r}:${c}`);
            const isColA = c === 3;
            const fill = isDown ? '#F59E0B' : isColA ? '#B91C1C' : '#2563EB';
            return (
              <g key={label} transform={`translate(${12 + c * 24}, ${12 + r * 24})`}>
                <rect width={20} height={20} rx={3} fill={fill} stroke="#0F172A" strokeWidth={0.8} />
                <text x={10} y={14} textAnchor="middle" fill="#FFFFFF" fontSize={10} fontWeight={700} fontFamily="var(--font-mono)">
                  {label}
                </text>
              </g>
            );
          })
        )}
        {manifest.pins.map((p) => (
          <line key={p.id} x1={p.x} y1={116} x2={p.x} y2={126} stroke="#94A3B8" strokeWidth={2.2} />
        ))}
      </g>
    );
  }

  // --- PHASE 3 COMPONENTS ---
  if (part.type === 'ds3231-rtc') {
    const rtcTime = snapshot?.running ? snapshot.rtcTimes?.[part.id] : undefined;
    return (
      <g>
        <rect x={14} y={4} width={66} height={64} rx={5} fill="#1E3A8A" stroke={selected ? 'var(--accent)' : '#172554'} strokeWidth={selected ? 2.5 : 1.4} />
        <circle cx={48} cy={36} r={19} fill="#CBD5E1" stroke="#475569" strokeWidth={1.6} />
        <text x={48} y={35} textAnchor="middle" fill="#1E293B" fontSize={7.5} fontWeight={700} fontFamily="var(--font-mono)">CR2032</text>
        <text x={48} y={45} textAnchor="middle" fill="#334155" fontSize={7} fontFamily="var(--font-mono)">DS3231</text>
        {rtcTime && (
          <text x={48} y={-2} textAnchor="middle" fill="var(--primary)" fontSize={8.5} fontWeight={700} fontFamily="var(--font-mono)">
            {rtcTime}
          </text>
        )}
        {manifest.pins.map((p) => (
          <line key={p.id} x1={6} y1={p.y} x2={16} y2={p.y} stroke="#CBD5E1" strokeWidth={2.2} />
        ))}
      </g>
    );
  }

  if (part.type === 'mpu6050') {
    const pitch = Number(part.props.pitchDeg ?? 0);
    const roll = Number(part.props.rollDeg ?? 0);
    const dotX = 44 + Math.max(-14, Math.min(14, (roll / 90) * 14));
    const dotY = 30 + Math.max(-12, Math.min(12, (pitch / 90) * 12));
    return (
      <g>
        <rect x={6} y={4} width={76} height={52} rx={5} fill="#1D4ED8" stroke={selected ? 'var(--accent)' : '#1E3A8A'} strokeWidth={selected ? 2.5 : 1.4} />
        <rect x={24} y={14} width={40} height={32} rx={3} fill="#0F172A" stroke="#60A5FA" strokeWidth={1} />
        <line x1={28} y1={30} x2={60} y2={30} stroke="#334155" strokeWidth={0.8} />
        <line x1={44} y1={18} x2={44} y2={42} stroke="#334155" strokeWidth={0.8} />
        <circle cx={dotX} cy={dotY} r={3.5} fill="#2DD4BF" />
        <text x={44} y={-2} textAnchor="middle" fill="var(--text-primary)" fontSize={8.5} fontWeight={600} fontFamily="var(--font-mono)">
          MPU6050 P:{pitch}° R:{roll}°
        </text>
        {manifest.pins.map((p) => (
          <line key={p.id} x1={p.x} y1={56} x2={p.x} y2={64} stroke="#CBD5E1" strokeWidth={2.2} />
        ))}
      </g>
    );
  }

  if (part.type === 'max7219') {
    const mat = snapshot?.running ? snapshot.max7219Displays?.[part.id] : undefined;
    const rows = mat?.active ? mat.rows : [0, 0, 0, 0, 0, 0, 0, 0];
    return (
      <g>
        <rect x={14} y={6} width={94} height={98} rx={5} fill="#18181B" stroke={selected ? 'var(--accent)' : '#3F3F46'} strokeWidth={selected ? 2.5 : 1.4} />
        <g className="unflip-display">
          {rows.map((rowByte, r) =>
            Array.from({ length: 8 }, (_, c) => {
              const on = Boolean(rowByte & (1 << (7 - c)));
              return (
                <circle
                  key={`${r}-${c}`}
                  cx={24 + c * 10.5}
                  cy={18 + r * 10.5}
                  r={3.8}
                  fill={on ? '#EF4444' : '#334155'}
                />
              );
            })
          )}
        </g>
        <text x={61} y={-2} textAnchor="middle" fill="var(--text-primary)" fontSize={8.5} fontWeight={600} fontFamily="var(--font-mono)">
          MAX7219 8x8
        </text>
        {manifest.pins.map((p) => (
          <line key={p.id} x1={6} y1={p.y} x2={16} y2={p.y} stroke="#CBD5E1" strokeWidth={2.2} />
        ))}
      </g>
    );
  }

  if (part.type === 'neopixel-strip') {
    const pixels = snapshot?.running ? snapshot.neoPixelStrips?.[part.id] : undefined;
    return (
      <g>
        <rect x={14} y={4} width={174} height={36} rx={5} fill="#18181B" stroke={selected ? 'var(--accent)' : '#3F3F46'} strokeWidth={selected ? 2.5 : 1.4} />
        {Array.from({ length: 8 }, (_, i) => {
          const [r, g, b] = pixels?.[i] ?? [0, 0, 0];
          const lit = r + g + b > 10;
          const color = lit ? `rgb(${r}, ${g}, ${b})` : '#334155';
          const cx = 28 + i * 21;
          return (
            <g key={i}>
              {lit && <circle cx={cx} cy={22} r={10} fill={color} opacity={0.35} />}
              <rect x={cx - 7} y={15} width={14} height={14} rx={2} fill="#E2E8F0" stroke="#475569" strokeWidth={0.8} />
              <circle cx={cx} cy={22} r={5.2} fill={color} />
            </g>
          );
        })}
        <text x={101} y={-2} textAnchor="middle" fill="var(--text-primary)" fontSize={8.5} fontWeight={600} fontFamily="var(--font-mono)">
          NeoPixel WS2812B (8)
        </text>
        {manifest.pins.map((p) => (
          <line key={p.id} x1={6} y1={p.y} x2={16} y2={p.y} stroke={p.id === 'VCC' ? '#DC2626' : p.id === 'DIN' ? '#22C55E' : '#64748B'} strokeWidth={2.2} />
        ))}
      </g>
    );
  }

  if (part.type === 'rfid-rc522') {
    const cardPresent = Boolean(part.props.cardPresent);
    const uid = String(part.props.uid ?? 'DEADBEEF').toUpperCase();
    return (
      <g>
        <rect x={6} y={4} width={96} height={98} rx={6} fill="#1D4ED8" stroke={selected ? 'var(--accent)' : '#1E3A8A'} strokeWidth={selected ? 2.5 : 1.5} />
        {/* Antenna coil rings */}
        <rect x={16} y={14} width={76} height={54} rx={6} fill="none" stroke="#93C5FD" strokeWidth={1.6} />
        <rect x={22} y={20} width={64} height={42} rx={4} fill="none" stroke="#93C5FD" strokeWidth={1.2} />
        <text x={54} y={40} textAnchor="middle" fill="#EFF6FF" fontSize={9.5} fontWeight={700} fontFamily="var(--font-mono)">RC522</text>
        <text x={54} y={53} textAnchor="middle" fill="#BFDBFE" fontSize={7.5} fontFamily="var(--font-mono)">13.56 MHz</text>
        {/* Virtual RFID card badge when placed on reader */}
        {cardPresent && (
          <g>
            <rect x={18} y={66} width={72} height={26} rx={4} fill="#F8FAFC" stroke="#F59E0B" strokeWidth={1.8} />
            <text x={54} y={82} textAnchor="middle" fill="#0F172A" fontSize={8} fontWeight={700} fontFamily="var(--font-mono)">
              {uid.slice(0, 8)}
            </text>
          </g>
        )}
        {manifest.pins.map((p) => (
          <line key={p.id} x1={p.x} y1={102} x2={p.x} y2={112} stroke="#CBD5E1" strokeWidth={2.2} />
        ))}
      </g>
    );
  }

  if (part.type === 'stepper') {
    const st = snapshot?.running ? snapshot.stepperStates?.[part.id] : undefined;
    const angle = st?.angleDeg ?? 0;
    const steps = st?.steps ?? 0;
    return (
      <g>
        <rect x={12} y={8} width={72} height={70} rx={6} fill="#334155" stroke={selected ? 'var(--accent)' : '#1E293B'} strokeWidth={selected ? 2.5 : 1.5} />
        <circle cx={48} cy={43} r={25} fill="#CBD5E1" stroke="#475569" strokeWidth={1.6} />
        <g transform={`rotate(${angle} 48 43)`}>
          <line x1={48} y1={43} x2={48} y2={21} stroke="#0F6660" strokeWidth={3.2} strokeLinecap="round" />
          <circle cx={48} cy={22} r={2.5} fill="#F59E0B" />
        </g>
        <circle cx={48} cy={43} r={5} fill="#1E293B" />
        <text x={48} y={-1} textAnchor="middle" fill="var(--text-primary)" fontSize={8.5} fontWeight={600} fontFamily="var(--font-mono)">
          Stepper {Math.round(angle)}° ({steps})
        </text>
        {manifest.pins.map((p) => (
          <line key={p.id} x1={p.x} y1={78} x2={p.x} y2={88} stroke="#94A3B8" strokeWidth={2.2} />
        ))}
      </g>
    );
  }

  if (part.type === 'gps-neo6m') {
    const lat = Number(part.props.lat ?? -6.2088);
    const lon = Number(part.props.lon ?? 106.8456);
    return (
      <g>
        <rect x={6} y={4} width={84} height={58} rx={5} fill="#1E3A8A" stroke={selected ? 'var(--accent)' : '#172554'} strokeWidth={selected ? 2.5 : 1.4} />
        <rect x={16} y={12} width={38} height={38} rx={3} fill="#D6D3D1" stroke="#78716C" strokeWidth={1.2} />
        <circle cx={35} cy={31} r={4} fill="#A8A29E" />
        <circle cx={72} cy={22} r={4} fill={snapshot?.running ? '#22C55E' : '#14532D'} />
        <text x={72} y={42} textAnchor="middle" fill="#DBEAFE" fontSize={8} fontWeight={700} fontFamily="var(--font-mono)">GPS</text>
        <text x={48} y={-2} textAnchor="middle" fill="var(--text-primary)" fontSize={8} fontWeight={600} fontFamily="var(--font-mono)">
          {lat.toFixed(2)}, {lon.toFixed(2)}
        </text>
        {manifest.pins.map((p) => (
          <line key={p.id} x1={p.x} y1={62} x2={p.x} y2={72} stroke="#CBD5E1" strokeWidth={2.2} />
        ))}
      </g>
    );
  }

  if (part.type === 'hc-05') {
    const hasLog = Boolean(snapshot?.bluetoothLogs?.[part.id]);
    return (
      <g>
        <rect x={6} y={4} width={84} height={54} rx={5} fill="#0F766E" stroke={selected ? 'var(--accent)' : '#115E59'} strokeWidth={selected ? 2.5 : 1.4} />
        <rect x={14} y={10} width={52} height={42} rx={3} fill="#1E40AF" />
        {/* Gold PCB trace antenna zigzag */}
        <path d="M70 14 H82 V22 H72 V30 H82 V38 H72" fill="none" stroke="#F59E0B" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
        <circle cx={24} cy={20} r={3.5} fill={snapshot?.running ? (hasLog ? '#38BDF8' : '#EF4444') : '#1E293B'} />
        <text x={40} y={36} textAnchor="middle" fill="#EFF6FF" fontSize={9} fontWeight={700} fontFamily="var(--font-mono)">HC-05</text>
        <text x={40} y={46} textAnchor="middle" fill="#BFDBFE" fontSize={7} fontFamily="var(--font-mono)">BT 9600</text>
        {manifest.pins.map((p) => (
          <line key={p.id} x1={p.x} y1={58} x2={p.x} y2={68} stroke="#CBD5E1" strokeWidth={2.2} />
        ))}
      </g>
    );
  }

  if (part.type === 'l298n') {
    const drv = snapshot?.running ? snapshot.l298nStates?.[part.id] : undefined;
    const powered = Boolean(drv?.powered);
    return (
      <g>
        {/* Classic Red L298N PCB */}
        <rect
          x={12}
          y={6}
          width={108}
          height={102}
          rx={5}
          fill="#B91C1C"
          stroke={selected ? 'var(--accent)' : '#7F1D1D'}
          strokeWidth={selected ? 2.5 : 1.5}
        />
        {/* Mounting holes */}
        <circle cx={19} cy={13} r={2.4} fill="#FDE68A" stroke="#7F1D1D" strokeWidth={0.7} />
        <circle cx={113} cy={13} r={2.4} fill="#FDE68A" stroke="#7F1D1D" strokeWidth={0.7} />
        <circle cx={19} cy={101} r={2.4} fill="#FDE68A" stroke="#7F1D1D" strokeWidth={0.7} />
        <circle cx={113} cy={101} r={2.4} fill="#FDE68A" stroke="#7F1D1D" strokeWidth={0.7} />
        {/* Tall black aluminum finned heatsink */}
        <rect x={42} y={12} width={48} height={36} rx={3} fill="#18181B" stroke="#3F3F46" strokeWidth={1.1} />
        {[48, 55, 62, 69, 76, 83].map((fx) => (
          <line key={fx} x1={fx} y1={14} x2={fx} y2={46} stroke="#3F3F46" strokeWidth={1.3} />
        ))}
        {/* Blue 2-way motor screw terminals (Left OUT1/2 & Right OUT3/4) */}
        <rect x={8} y={28} width={18} height={36} rx={2} fill="#1D4ED8" stroke="#1E3A8A" strokeWidth={1} />
        <circle cx={17} cy={36} r={3.5} fill="#CBD5E1" stroke="#475569" strokeWidth={0.8} />
        <circle cx={17} cy={56} r={3.5} fill="#CBD5E1" stroke="#475569" strokeWidth={0.8} />
        <rect x={106} y={28} width={18} height={36} rx={2} fill="#1D4ED8" stroke="#1E3A8A" strokeWidth={1} />
        <circle cx={115} cy={36} r={3.5} fill="#CBD5E1" stroke="#475569" strokeWidth={0.8} />
        <circle cx={115} cy={56} r={3.5} fill="#CBD5E1" stroke="#475569" strokeWidth={0.8} />
        {/* Blue 3-way power terminal (12V / GND / 5V) */}
        <rect x={11} y={92} width={35} height={18} rx={2} fill="#1D4ED8" stroke="#1E3A8A" strokeWidth={1} />
        {/* Logic pin header strip */}
        <rect x={53} y={98} width={70} height={11} rx={1.5} fill="#18181B" />
        {/* Status LED & label */}
        <circle cx={34} cy={62} r={3.5} fill={powered ? '#EF4444' : '#450A0A'} stroke="#FCA5A5" strokeWidth={0.6} />
        {powered && <circle cx={34} cy={62} r={6.5} fill="#EF4444" opacity={0.35} />}
        <text x={66} y={62} textAnchor="middle" fill="#FEF2F2" fontSize={10} fontWeight={700} fontFamily="var(--font-mono)">
          L298N
        </text>
        <text x={66} y={73} textAnchor="middle" fill="#FECACA" fontSize={6.8} fontFamily="var(--font-mono)">
          {drv ? `A:${drv.outA.toFixed(1)}V B:${drv.outB.toFixed(1)}V` : 'DUAL H-BRIDGE'}
        </text>
        {/* Crisp vertical bottom pin labels */}
        {manifest.pins
          .filter((p) => p.exitDir === 'down')
          .map((p) => (
            <g key={p.id}>
              <line x1={p.x} y1={108} x2={p.x} y2={118} stroke="#CBD5E1" strokeWidth={2.2} />
              <g transform={`translate(${p.x}, 90) rotate(-90)`}>
                <text className="unflip-rot90" x={0} y={0} textAnchor="start" dominantBaseline="central" fill="#FEE2E2" fontSize={5.8} fontFamily="var(--font-mono)">
                  {p.id}
                </text>
              </g>
            </g>
          ))}
        {manifest.pins
          .filter((p) => p.exitDir === 'left' || p.exitDir === 'right')
          .map((p) => (
            <line
              key={p.id}
              x1={p.exitDir === 'left' ? 6 : 124}
              y1={p.y}
              x2={p.exitDir === 'left' ? 10 : 126}
              y2={p.y}
              stroke="#CBD5E1"
              strokeWidth={2.4}
            />
          ))}
      </g>
    );
  }

  if (part.type === 'buck-lm2596' || part.type === 'boost-mt3608') {
    const isBuck = part.type === 'buck-lm2596';
    const st = snapshot?.running ? snapshot.converterStates?.[part.id] : undefined;
    const targetV = Number(part.props.targetVoltage ?? (isBuck ? 5.0 : 12.0));
    const w = manifest.width;
    const h = manifest.height;
    return (
      <g>
        <rect
          x={10}
          y={4}
          width={w - 20}
          height={h - 8}
          rx={5}
          fill={isBuck ? '#1D4ED8' : '#1E3A8A'}
          stroke={selected ? 'var(--accent)' : '#172554'}
          strokeWidth={selected ? 2.5 : 1.5}
        />
        {/* Inductor coil */}
        <rect x={22} y={14} width={22} height={22} rx={3} fill="#1E293B" stroke="#64748B" strokeWidth={1} />
        <text x={33} y={28} textAnchor="middle" fill="#CBD5E1" fontSize={7} fontFamily="var(--font-mono)">
          {isBuck ? '330' : '220'}
        </text>
        {/* Blue multi-turn trimmer potentiometer with brass screw */}
        <rect x={54} y={14} width={16} height={22} rx={2} fill="#2563EB" stroke="#93C5FD" strokeWidth={0.9} />
        <circle cx={62} cy={20} r={3.6} fill="#F59E0B" stroke="#78350F" strokeWidth={0.7} />
        <line x1={60} y1={20} x2={64} y2={20} stroke="#78350F" strokeWidth={0.9} />
        {/* Electrolytic filter capacitor */}
        <circle cx={88} cy={25} r={9.5} fill="#CBD5E1" stroke="#475569" strokeWidth={1} />
        <path d="M 88 15.5 A 9.5 9.5 0 0 1 88 34.5 Z" fill="#1E293B" />
        {/* Power indicator LED */}
        <circle cx={w - 20} cy={14} r={3} fill={st?.active ? '#22C55E' : '#14532D'} />
        <text x={w / 2} y={48} textAnchor="middle" fill="#EFF6FF" fontSize={8} fontWeight={700} fontFamily="var(--font-mono)">
          {isBuck ? 'LM2596 BUCK' : 'MT3608 BOOST'}
        </text>
        <text x={w / 2} y={58} textAnchor="middle" fill="#BFDBFE" fontSize={7} fontFamily="var(--font-mono)">
          {st ? `${st.vin.toFixed(1)}V -> ${st.vout.toFixed(1)}V` : `SET ${targetV.toFixed(1)}V`}
        </text>
        {/* Solder pad pins */}
        {manifest.pins.map((p) => {
          const isLeft = p.exitDir === 'left';
          return (
            <g key={p.id}>
              <circle cx={isLeft ? 14 : w - 14} cy={p.y} r={4} fill="#F59E0B" stroke="#1E293B" strokeWidth={0.8} />
              <line x1={isLeft ? 6 : w - 10} y1={p.y} x2={isLeft ? 10 : w - 6} y2={p.y} stroke="#CBD5E1" strokeWidth={2.2} />
            </g>
          );
        })}
      </g>
    );
  }

  if (part.type === 'battery-18650') {
    const cells = Math.min(3, Math.max(1, Math.round(Number(part.props.cells ?? 1))));
    const volts = Number(part.props.voltage ?? Math.round(cells * 3.7 * 10) / 10);
    const cellH = cells === 1 ? 30 : cells === 2 ? 19 : 13;
    const gap = 3;
    const totalH = cells * cellH + (cells - 1) * gap;
    const startY = (manifest.height - totalH) / 2;
    return (
      <g>
        {/* Black 18650 holder housing */}
        <rect
          x={6}
          y={4}
          width={96}
          height={56}
          rx={5}
          fill="#1F2937"
          stroke={selected ? 'var(--accent)' : '#111827'}
          strokeWidth={selected ? 2.5 : 1.5}
        />
        {Array.from({ length: cells }).map((_, i) => {
          const cy = startY + i * (cellH + gap);
          return (
            <g key={i}>
              <rect x={12} y={cy} width={80} height={cellH} rx={4} fill="#0EA5E9" stroke="#0369A1" strokeWidth={1} />
              <rect x={92} y={cy + cellH * 0.25} width={4} height={cellH * 0.5} rx={1} fill="#E2E8F0" />
            </g>
          );
        })}
        <text x={52} y={30} textAnchor="middle" fill="#F8FAFC" fontSize={8.5} fontWeight={700} fontFamily="var(--font-mono)">
          18650 {cells}S
        </text>
        <text x={52} y={42} textAnchor="middle" fill="#E0F2FE" fontSize={8} fontWeight={600} fontFamily="var(--font-mono)">
          {volts.toFixed(1)}V
        </text>
        <line x1={102} y1={20} x2={110} y2={20} stroke="#EF4444" strokeWidth={2.6} strokeLinecap="round" />
        <line x1={102} y1={44} x2={110} y2={44} stroke="#111827" strokeWidth={2.6} strokeLinecap="round" />
        <text x={97} y={18} textAnchor="end" fill="#FCA5A5" fontSize={8} fontWeight={700}>+</text>
        <text x={97} y={47} textAnchor="end" fill="#CBD5E1" fontSize={8} fontWeight={700}>-</text>
      </g>
    );
  }

  if (part.type === 'battery-lipo-3s') {
    const volts = Number(part.props.voltage ?? 11.1);
    return (
      <g>
        {/* Classic FPV 3S LiPo brick pack */}
        <rect
          x={6}
          y={4}
          width={102}
          height={60}
          rx={6}
          fill="#18181B"
          stroke={selected ? 'var(--accent)' : '#09090B'}
          strokeWidth={selected ? 2.5 : 1.5}
        />
        {/* Signature yellow/amber pack stripe */}
        <rect x={6} y={11} width={102} height={11} fill="#F59E0B" />
        <text x={57} y={19} textAnchor="middle" fill="#18181B" fontSize={7.8} fontWeight={800} fontFamily="var(--font-mono)">
          LiPo 3S 45C
        </text>
        <text x={57} y={39} textAnchor="middle" fill="#F8FAFC" fontSize={11} fontWeight={700} fontFamily="var(--font-mono)">
          {volts.toFixed(1)}V
        </text>
        <text x={57} y={52} textAnchor="middle" fill="#A1A1AA" fontSize={7} fontFamily="var(--font-mono)">
          1300mAh 3-Cell
        </text>
        {/* XT60 red/black leads */}
        <line x1={108} y1={22} x2={118} y2={22} stroke="#DC2626" strokeWidth={3} strokeLinecap="round" />
        <line x1={108} y1={46} x2={118} y2={46} stroke="#334155" strokeWidth={3} strokeLinecap="round" />
        <text x={103} y={25} textAnchor="end" fill="#FCA5A5" fontSize={8.5} fontWeight={700}>+</text>
        <text x={103} y={49} textAnchor="end" fill="#CBD5E1" fontSize={8.5} fontWeight={700}>-</text>
      </g>
    );
  }

  return <rect x={0} y={0} width={manifest.width} height={manifest.height} fill="#64748B" rx={4} />;
};

const SEVEN_SEG_KEYS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'dp'] as const;

function arePartGraphicsPropsEqual(prev: PartGraphicsProps, next: PartGraphicsProps): boolean {
  if (
    prev.part !== next.part ||
    prev.manifest !== next.manifest ||
    prev.selected !== next.selected ||
    prev.pressed !== next.pressed ||
    prev.boardBadge !== next.boardBadge ||
    prev.isActiveMcu !== next.isActiveMcu
  ) {
    return false;
  }

  const type = next.part.type;
  const id = next.part.id;

  if (type === 'keypad-4x4' && prev.pressedKeypadKeys !== next.pressedKeypadKeys) {
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        const token = `${id}:${r}:${c}`;
        if (Boolean(prev.pressedKeypadKeys?.has(token)) !== Boolean(next.pressedKeypadKeys?.has(token))) {
          return false;
        }
      }
    }
  }

  if (prev.snapshot === next.snapshot) return true;

  const pSnap = prev.snapshot;
  const nSnap = next.snapshot;
  const pRun = Boolean(pSnap?.running);
  const nRun = Boolean(nSnap?.running);

  switch (type) {
    // Purely static wrt simulation snapshot (visuals depend only on part.props / pressed / selected)
    case 'breadboard-half':
    case 'resistor':
    case 'hc-sr04':
    case 'dht22':
    case 'pir':
    case 'ldr':
    case 'lm35':
    case 'mq2':
    case 'potentiometer':
    case 'pushbutton':
    case 'keypad-4x4':
    case 'mpu6050':
    case 'rfid-rc522':
    case 'battery-18650':
    case 'battery-lipo-3s':
      return true;

    // Power LED / running indicator only
    case 'ir-obstacle':
    case 'soil-moisture':
    case 'water-level':
    case 'rain-sensor':
    case 'gps-neo6m':
      return pRun === nRun;

    case 'arduino-uno':
    case 'arduino-nano':
    case 'arduino-mega': {
      const pLed = pSnap?.onboardLeds ? Boolean(pSnap.onboardLeds[id]) : Boolean(pSnap?.onboardLed);
      const nLed = nSnap?.onboardLeds ? Boolean(nSnap.onboardLeds[id]) : Boolean(nSnap?.onboardLed);
      return pRun === nRun && pLed === nLed;
    }

    case 'capacitor': {
      const pV = pRun ? pSnap?.capacitorVoltages?.[id] : undefined;
      const nV = nRun ? nSnap?.capacitorVoltages?.[id] : undefined;
      if (pRun !== nRun) return false;
      if (pV === undefined || nV === undefined) return pV === nV;
      return pV.toFixed(2) === nV.toFixed(2);
    }

    case 'diode':
      return Boolean(pSnap?.diodeConducting?.[id]) === Boolean(nSnap?.diodeConducting?.[id]);

    case 'lcd-1602-i2c': {
      if (pRun !== nRun) return false;
      const pL = pSnap?.lcdDisplays?.[id];
      const nL = nSnap?.lcdDisplays?.[id];
      return (
        Boolean(pL?.backlight) === Boolean(nL?.backlight) &&
        pL?.rows[0] === nL?.rows[0] &&
        pL?.rows[1] === nL?.rows[1]
      );
    }

    case 'oled-ssd1306': {
      if (pRun !== nRun) return false;
      const pO = pSnap?.oledDisplays?.[id];
      const nO = nSnap?.oledDisplays?.[id];
      return (
        Boolean(pO?.displayOn) === Boolean(nO?.displayOn) &&
        Boolean(pO?.inverted) === Boolean(nO?.inverted) &&
        pO?.revision === nO?.revision
      );
    }

    case 'seven-seg': {
      if (pRun !== nRun) return false;
      const pS = pRun ? pSnap?.sevenSegStates?.[id] : undefined;
      const nS = nRun ? nSnap?.sevenSegStates?.[id] : undefined;
      for (const k of SEVEN_SEG_KEYS) {
        if (((pS?.[k] ?? 0) > 0.1) !== ((nS?.[k] ?? 0) > 0.1)) return false;
      }
      return true;
    }

    case 'led': {
      if (pRun !== nRun) return false;
      const pL = pRun ? pSnap?.ledStates?.[id] : undefined;
      const nL = nRun ? nSnap?.ledStates?.[id] : undefined;
      const pB = pL?.brightness ?? 0;
      const nB = nL?.brightness ?? 0;
      return Math.abs(pB - nB) < 0.005 && Boolean(pL?.overcurrent) === Boolean(nL?.overcurrent);
    }

    case 'rgb-led': {
      if (pRun !== nRun) return false;
      const pC = pRun ? pSnap?.rgbLedStates?.[id] : undefined;
      const nC = nRun ? nSnap?.rgbLedStates?.[id] : undefined;
      return (
        Math.round((pC?.r ?? 0) * 255) === Math.round((nC?.r ?? 0) * 255) &&
        Math.round((pC?.g ?? 0) * 255) === Math.round((nC?.g ?? 0) * 255) &&
        Math.round((pC?.b ?? 0) * 255) === Math.round((nC?.b ?? 0) * 255)
      );
    }

    case 'buzzer':
      return (pRun ? (pSnap?.buzzerHz?.[id] ?? 0) : 0) === (nRun ? (nSnap?.buzzerHz?.[id] ?? 0) : 0);

    case 'relay':
      return Boolean(pRun && pSnap?.relayEnergized?.[id]) === Boolean(nRun && nSnap?.relayEnergized?.[id]);

    case 'servo':
      return (pRun ? (pSnap?.servoAngles?.[id] ?? 90) : 90) === (nRun ? (nSnap?.servoAngles?.[id] ?? 90) : 90);

    case 'servo-360': {
      if (pRun !== nRun) return false;
      const pS = pRun ? pSnap?.servo360States?.[id] : undefined;
      const nS = nRun ? nSnap?.servo360States?.[id] : undefined;
      return pS?.angleDeg === nS?.angleDeg && pS?.rpm === nS?.rpm && pS?.direction === nS?.direction;
    }

    case 'dc-motor': {
      if (pRun !== nRun) return false;
      const pM = pRun ? pSnap?.motorStates?.[id] : undefined;
      const nM = nRun ? nSnap?.motorStates?.[id] : undefined;
      const pRpm = pM?.rpm ?? 0;
      const nRpm = nM?.rpm ?? 0;
      if (pRpm !== nRpm || (pM?.voltage ?? 0).toFixed(1) !== (nM?.voltage ?? 0).toFixed(1)) {
        return false;
      }
      return nRpm === 0 ? true : (pSnap?.timeMs ?? 0) === (nSnap?.timeMs ?? 0);
    }

    case 'ds3231-rtc':
      return (pRun ? pSnap?.rtcTimes?.[id] : undefined) === (nRun ? nSnap?.rtcTimes?.[id] : undefined);

    case 'max7219': {
      if (pRun !== nRun) return false;
      const pM = pRun ? pSnap?.max7219Displays?.[id] : undefined;
      const nM = nRun ? nSnap?.max7219Displays?.[id] : undefined;
      const pAct = Boolean(pM?.active);
      const nAct = Boolean(nM?.active);
      if (pAct !== nAct) return false;
      if (!nAct) return true;
      for (let i = 0; i < 8; i++) {
        if ((pM?.rows[i] ?? 0) !== (nM?.rows[i] ?? 0)) return false;
      }
      return true;
    }

    case 'neopixel-strip': {
      if (pRun !== nRun) return false;
      const pP = pRun ? pSnap?.neoPixelStrips?.[id] : undefined;
      const nP = nRun ? nSnap?.neoPixelStrips?.[id] : undefined;
      if (!pP && !nP) return true;
      for (let i = 0; i < 8; i++) {
        const a = pP?.[i];
        const b = nP?.[i];
        if ((a?.[0] ?? 0) !== (b?.[0] ?? 0) || (a?.[1] ?? 0) !== (b?.[1] ?? 0) || (a?.[2] ?? 0) !== (b?.[2] ?? 0)) {
          return false;
        }
      }
      return true;
    }

    case 'stepper': {
      if (pRun !== nRun) return false;
      const pSt = pRun ? pSnap?.stepperStates?.[id] : undefined;
      const nSt = nRun ? nSnap?.stepperStates?.[id] : undefined;
      return pSt?.angleDeg === nSt?.angleDeg && pSt?.steps === nSt?.steps;
    }

    case 'hc-05':
      return pRun === nRun && Boolean(pSnap?.bluetoothLogs?.[id]) === Boolean(nSnap?.bluetoothLogs?.[id]);

    case 'l298n': {
      if (pRun !== nRun) return false;
      const pD = pRun ? pSnap?.l298nStates?.[id] : undefined;
      const nD = nRun ? nSnap?.l298nStates?.[id] : undefined;
      return (
        Boolean(pD?.powered) === Boolean(nD?.powered) &&
        pD?.outA.toFixed(1) === nD?.outA.toFixed(1) &&
        pD?.outB.toFixed(1) === nD?.outB.toFixed(1)
      );
    }

    case 'buck-lm2596':
    case 'boost-mt3608': {
      if (pRun !== nRun) return false;
      const pC = pRun ? pSnap?.converterStates?.[id] : undefined;
      const nC = nRun ? nSnap?.converterStates?.[id] : undefined;
      return (
        Boolean(pC?.active) === Boolean(nC?.active) &&
        pC?.vin.toFixed(1) === nC?.vin.toFixed(1) &&
        pC?.vout.toFixed(1) === nC?.vout.toFixed(1)
      );
    }

    default:
      return false;
  }
}

export const PartGraphics = React.memo(PartGraphicsInner, arePartGraphicsPropsEqual);
