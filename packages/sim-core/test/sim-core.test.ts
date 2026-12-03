import assert from 'node:assert/strict';
import test from 'node:test';
import { CPU } from 'avr8js';
import {
  autoTidyCircuit,
  autoTidyWires,
  autoWireFromSketch,
  AvrSimulator,
  buildNetlist,
  buildNmeaSentence,
  ContinuousServoDevice,
  getPinWorldPosition,
  I2CBusRouter,
  I2CDevice,
  Mfrc522Device,
  Max7219Matrix,
  moveWireCorner,
  moveWireSegment,
  MultiMcuSimulator,
  parseIntelHex,
  PassiveCircuitSolver,
  pickWireColor,
  rotateExitDir,
  routeWire,
  WIRE_COLOR_GND,
  WIRE_COLOR_POWER,
  PartInstance,
  PartManifest,
  Wire,
} from '../src/index.js';
import { AVRTWI, twiConfig } from 'avr8js';

const testManifests = new Map<string, PartManifest>([
  [
    'arduino-uno',
    {
      type: 'arduino-uno',
      category: 'mcu',
      width: 276,
      height: 196,
      name: { id: 'Arduino Uno', en: 'Arduino Uno' },
      defaultProps: {},
      pins: [
        { id: '5V', label: '5V', x: 100, y: 180, type: 'power', fixedVoltage: 5.0 },
        { id: 'GND.1', label: 'GND', x: 80, y: 14, type: 'gnd', fixedVoltage: 0 },
        { id: 'GND.2', label: 'GND', x: 120, y: 180, type: 'gnd', fixedVoltage: 0 },
        { id: 'GND.3', label: 'GND', x: 132, y: 180, type: 'gnd', fixedVoltage: 0 },
        { id: '13', label: 'D13', x: 110, y: 14, type: 'digital', avrPort: 'B', avrBit: 5 },
      ],
    },
  ],
  [
    'breadboard-half',
    {
      type: 'breadboard-half',
      category: 'breadboard',
      width: 396,
      height: 214,
      name: { id: 'BB', en: 'BB' },
      defaultProps: {},
      pins: [
        { id: 'a1', label: 'a1', x: 24, y: 50, type: 'breadboard' },
        { id: 'e1', label: 'e1', x: 24, y: 98, type: 'breadboard' },
        { id: 'f1', label: 'f1', x: 24, y: 116, type: 'breadboard' },
        { id: 'tp1', label: '+1', x: 36, y: 16, type: 'power' },
        { id: 'tp25', label: '+25', x: 372, y: 16, type: 'power' },
      ],
    },
  ],
  [
    'resistor',
    {
      type: 'resistor',
      category: 'passive',
      width: 84,
      height: 28,
      name: { id: 'R', en: 'R' },
      defaultProps: { value: 220, unit: 'ohm' },
      pins: [
        { id: '1', label: '1', x: 6, y: 14, type: 'passive' },
        { id: '2', label: '2', x: 78, y: 14, type: 'passive' },
      ],
    },
  ],
  [
    'led',
    {
      type: 'led',
      category: 'output',
      width: 44,
      height: 58,
      name: { id: 'LED', en: 'LED' },
      defaultProps: { color: 'red' },
      pins: [
        { id: 'A', label: 'A', x: 16, y: 54, type: 'passive' },
        { id: 'C', label: 'C', x: 28, y: 54, type: 'passive' },
      ],
    },
  ],
  [
    'diode',
    {
      type: 'diode',
      category: 'passive',
      width: 84,
      height: 28,
      name: { id: 'D', en: 'D' },
      defaultProps: { model: '1N4007', vf: 0.7 },
      pins: [
        { id: 'A', label: 'A', x: 6, y: 14, type: 'passive' },
        { id: 'C', label: 'C', x: 78, y: 14, type: 'passive' },
      ],
    },
  ],
  [
    'capacitor',
    {
      type: 'capacitor',
      category: 'passive',
      width: 60,
      height: 52,
      name: { id: 'C', en: 'C' },
      defaultProps: { value: 100, unit: 'uf', kind: 'electrolytic' },
      pins: [
        { id: '1', label: '+', x: 18, y: 48, type: 'passive' },
        { id: '2', label: '-', x: 42, y: 48, type: 'passive' },
      ],
    },
  ],
]);

test('parseIntelHex parses valid records and rejects bad checksum', () => {
  // 2 bytes (0x0C, 0x94 => word 0x940C) at 0x0000: checksum = (-(0x02+0x00+0x00+0x00+0x0C+0x94)) & 0xFF = 0x5E
  const validHex = ':020000000C945E\n:00000001FF\n';
  const words = parseIntelHex(validHex);
  assert.equal(words[0], 0x940c);

  assert.throws(() => parseIntelHex(':020000000C9400\n:00000001FF\n'), /checksum/i);
  assert.throws(() => parseIntelHex(':020000000C945E\n'), /EOF/i);
});

test('buildNetlist merges breadboard strips and isolates across trench', () => {
  const parts: PartInstance[] = [{ id: 'bb1', type: 'breadboard-half', x: 0, y: 0, rotation: 0, props: {} }];
  const net = buildNetlist(parts, [], testManifests);
  assert.equal(net.pinToNet.get('bb1:a1'), net.pinToNet.get('bb1:e1'));
  assert.notEqual(net.pinToNet.get('bb1:a1'), net.pinToNet.get('bb1:f1'));
  assert.equal(net.pinToNet.get('bb1:tp1'), net.pinToNet.get('bb1:tp25'));
});

test('routeWire creates strictly orthogonal segments from start to end', () => {
  const pts = routeWire({ x: 10, y: 20 }, { x: 140, y: 95 }, { startExit: 'up', endExit: 'down' });
  assert.deepEqual(pts[0], { x: 10, y: 20 });
  assert.deepEqual(pts[pts.length - 1], { x: 140, y: 95 });
  for (let i = 1; i < pts.length; i++) {
    const dx = Math.abs(pts[i].x - pts[i - 1].x);
    const dy = Math.abs(pts[i].y - pts[i - 1].y);
    assert.ok(dx < 0.01 || dy < 0.01, `Non-orthogonal segment ${i}: dx=${dx}, dy=${dy}`);
  }
});

test('PassiveCircuitSolver computes resistor voltage divider accurately', () => {
  const parts: PartInstance[] = [
    { id: 'u1', type: 'arduino-uno', x: 0, y: 0, rotation: 0, props: {} },
    { id: 'r1', type: 'resistor', x: 0, y: 0, rotation: 0, props: { value: 10, unit: 'kohm' } },
    { id: 'r2', type: 'resistor', x: 0, y: 0, rotation: 0, props: { value: 10, unit: 'kohm' } },
  ];
  const wires: Wire[] = [
    { id: 'w1', from: { partId: 'u1', pinId: '5V' }, to: { partId: 'r1', pinId: '1' }, color: '#c00' },
    { id: 'w2', from: { partId: 'r1', pinId: '2' }, to: { partId: 'r2', pinId: '1' }, color: '#0a0' },
    { id: 'w3', from: { partId: 'r2', pinId: '2' }, to: { partId: 'u1', pinId: 'GND.1' }, color: '#222' },
  ];
  const net = buildNetlist(parts, wires, testManifests);
  const solver = new PassiveCircuitSolver();
  const out = solver.solve(parts, testManifests, net, [], 0.01);
  const midNet = net.pinToNet.get('r1:2')!;
  const vMid = out.netVoltages.get(midNet)!;
  assert.ok(Math.abs(vMid - 2.5) < 0.05, `Expected ~2.5V divider midpoint, got ${vMid}V`);
});

test('PassiveCircuitSolver detects LED current with resistor and flags overcurrent without resistor', () => {
  const solver = new PassiveCircuitSolver();
  // Safe circuit: 5V -> 220 ohm -> LED -> GND (~13mA)
  const safeParts: PartInstance[] = [
    { id: 'u1', type: 'arduino-uno', x: 0, y: 0, rotation: 0, props: {} },
    { id: 'r1', type: 'resistor', x: 0, y: 0, rotation: 0, props: { value: 220, unit: 'ohm' } },
    { id: 'l1', type: 'led', x: 0, y: 0, rotation: 0, props: { color: 'red' } },
  ];
  const safeWires: Wire[] = [
    { id: 'w1', from: { partId: 'u1', pinId: '5V' }, to: { partId: 'r1', pinId: '1' }, color: '#c00' },
    { id: 'w2', from: { partId: 'r1', pinId: '2' }, to: { partId: 'l1', pinId: 'A' }, color: '#c00' },
    { id: 'w3', from: { partId: 'l1', pinId: 'C' }, to: { partId: 'u1', pinId: 'GND.1' }, color: '#222' },
  ];
  const safeOut = solver.solve(safeParts, testManifests, buildNetlist(safeParts, safeWires, testManifests), [], 0.01);
  assert.ok(safeOut.ledStates.l1.brightness > 0.7);
  assert.equal(safeOut.ledStates.l1.overcurrent, false);

  // Direct short: 5V -> LED -> GND without resistor (>30mA => overcurrent warning)
  const unsafeParts: PartInstance[] = [safeParts[0], safeParts[2]];
  const unsafeWires: Wire[] = [
    { id: 'w1', from: { partId: 'u1', pinId: '5V' }, to: { partId: 'l1', pinId: 'A' }, color: '#c00' },
    { id: 'w2', from: { partId: 'l1', pinId: 'C' }, to: { partId: 'u1', pinId: 'GND.1' }, color: '#222' },
  ];
  const unsafeOut = solver.solve(unsafeParts, testManifests, buildNetlist(unsafeParts, unsafeWires, testManifests), [], 0.01);
  assert.equal(unsafeOut.ledStates.l1.overcurrent, true);
  assert.ok(unsafeOut.warnings.some((w) => w.code === 'LED_OVERCURRENT'));
});

test('PassiveCircuitSolver models diode forward drop, reverse blocking, and RC capacitor charging', () => {
  const solver = new PassiveCircuitSolver();
  // Forward diode: 5V -> 1N4007 (0.7V) -> 1k ohm -> GND => cathode ~4.3V
  const fwdParts: PartInstance[] = [
    { id: 'u1', type: 'arduino-uno', x: 0, y: 0, rotation: 0, props: {} },
    { id: 'd1', type: 'diode', x: 0, y: 0, rotation: 0, props: { model: '1N4007', vf: 0.7 } },
    { id: 'r1', type: 'resistor', x: 0, y: 0, rotation: 0, props: { value: 1, unit: 'kohm' } },
  ];
  const fwdWires: Wire[] = [
    { id: 'w1', from: { partId: 'u1', pinId: '5V' }, to: { partId: 'd1', pinId: 'A' }, color: '#c00' },
    { id: 'w2', from: { partId: 'd1', pinId: 'C' }, to: { partId: 'r1', pinId: '1' }, color: '#c00' },
    { id: 'w3', from: { partId: 'r1', pinId: '2' }, to: { partId: 'u1', pinId: 'GND.1' }, color: '#222' },
  ];
  const fwdNet = buildNetlist(fwdParts, fwdWires, testManifests);
  const fwdOut = solver.solve(fwdParts, testManifests, fwdNet, [], 0.01);
  assert.equal(fwdOut.diodeConducting.d1, true);
  const vCathode = fwdOut.netVoltages.get(fwdNet.pinToNet.get('d1:C')!)!;
  assert.ok(vCathode > 4.1 && vCathode < 4.45, `Expected ~4.3V after Si diode, got ${vCathode}V`);

  // Reverse diode: 5V -> Cathode, Anode -> 1k -> GND => blocked (~0V at anode)
  const revWires: Wire[] = [
    { id: 'w1', from: { partId: 'u1', pinId: '5V' }, to: { partId: 'd1', pinId: 'C' }, color: '#c00' },
    { id: 'w2', from: { partId: 'd1', pinId: 'A' }, to: { partId: 'r1', pinId: '1' }, color: '#c00' },
    { id: 'w3', from: { partId: 'r1', pinId: '2' }, to: { partId: 'u1', pinId: 'GND.1' }, color: '#222' },
  ];
  const revNet = buildNetlist(fwdParts, revWires, testManifests);
  const revOut = solver.solve(fwdParts, testManifests, revNet, [], 0.01);
  assert.equal(revOut.diodeConducting.d1, false);
  const vAnode = revOut.netVoltages.get(revNet.pinToNet.get('d1:A')!)!;
  assert.ok(vAnode < 0.05, `Expected ~0V when diode reverse-biased, got ${vAnode}V`);

  // RC circuit: 5V -> 10k ohm -> 100uF cap -> GND (tau = 1.0s). After 100 steps of 10ms = 1.0s => ~3.16V (63.2% of 5V)
  solver.reset();
  const rcParts: PartInstance[] = [
    { id: 'u1', type: 'arduino-uno', x: 0, y: 0, rotation: 0, props: {} },
    { id: 'r1', type: 'resistor', x: 0, y: 0, rotation: 0, props: { value: 10, unit: 'kohm' } },
    { id: 'c1', type: 'capacitor', x: 0, y: 0, rotation: 0, props: { value: 100, unit: 'uf', kind: 'electrolytic' } },
  ];
  const rcWires: Wire[] = [
    { id: 'w1', from: { partId: 'u1', pinId: '5V' }, to: { partId: 'r1', pinId: '1' }, color: '#c00' },
    { id: 'w2', from: { partId: 'r1', pinId: '2' }, to: { partId: 'c1', pinId: '1' }, color: '#c00' },
    { id: 'w3', from: { partId: 'c1', pinId: '2' }, to: { partId: 'u1', pinId: 'GND.1' }, color: '#222' },
  ];
  const rcNet = buildNetlist(rcParts, rcWires, testManifests);
  let lastCapV = 0;
  for (let i = 0; i < 100; i++) {
    const out = solver.solve(rcParts, testManifests, rcNet, [], 0.01);
    lastCapV = out.capacitorVoltages.c1;
  }
  assert.ok(lastCapV > 3.0 && lastCapV < 3.35, `Expected ~3.16V at 1 tau, got ${lastCapV}V`);
});

test('autoTidyWires routes around component obstacles with strictly orthogonal paths and channel separation', () => {
  const parts: PartInstance[] = [
    { id: 'u1', type: 'arduino-uno', x: 48, y: 120, rotation: 0, props: {} },
    { id: 'r1', type: 'resistor', x: 384, y: 120, rotation: 0, props: { value: 220, unit: 'ohm' } },
    { id: 'l1', type: 'led', x: 384, y: 240, rotation: 0, props: { color: 'red' } },
  ];
  const wires: Wire[] = [
    { id: 'w1', from: { partId: 'u1', pinId: '13' }, to: { partId: 'r1', pinId: '1' }, color: '#c00' },
    { id: 'w2', from: { partId: 'u1', pinId: 'GND.1' }, to: { partId: 'l1', pinId: 'C' }, color: '#000' },
    { id: 'w3', from: { partId: 'u1', pinId: '5V' }, to: { partId: 'r1', pinId: '2' }, color: '#0a0' },
  ];

  const tidied = autoTidyWires(parts, wires, testManifests);
  assert.equal(tidied.length, 3);
  for (const w of tidied) {
    assert.ok(Array.isArray(w.waypoints) && w.waypoints.length >= 1, `Expected computed waypoints on ${w.id}`);
    // Verify consecutive waypoints stay strictly orthogonal
    for (let i = 1; i < w.waypoints!.length; i++) {
      const dx = Math.abs(w.waypoints![i].x - w.waypoints![i - 1].x);
      const dy = Math.abs(w.waypoints![i].y - w.waypoints![i - 1].y);
      assert.ok(dx < 0.5 || dy < 0.5, `Non-orthogonal tidied wire ${w.id} segment ${i}`);
    }
  }
});

test('autoTidyWires exits pins straight with board clearance and separates parallel wires', () => {
  const unoManifest = testManifests.get('arduino-uno')!;
  const unoWithExit: PartManifest = {
    ...unoManifest,
    pins: [
      { id: '13', label: 'D13', x: 74, y: 14, type: 'digital', exitDir: 'up', avrPort: 'B', avrBit: 5 },
      { id: '12', label: 'D12', x: 86, y: 14, type: 'digital', exitDir: 'up', avrPort: 'B', avrBit: 4 },
      { id: '11', label: 'D11', x: 98, y: 14, type: 'digital', exitDir: 'up', avrPort: 'B', avrBit: 3 },
    ],
  };
  const ledManifest = testManifests.get('led')!;
  const ledWithExit: PartManifest = {
    ...ledManifest,
    pins: [
      { id: 'A', label: 'A', x: 16, y: 54, type: 'passive', exitDir: 'down' },
      { id: 'C', label: 'C', x: 28, y: 54, type: 'passive', exitDir: 'down' },
    ],
  };
  const manifests = new Map<string, PartManifest>([
    ['arduino-uno', unoWithExit],
    ['led', ledWithExit],
  ]);

  const parts: PartInstance[] = [
    { id: 'u1', type: 'arduino-uno', x: 48, y: 168, rotation: 0, props: {} },
    { id: 'l1', type: 'led', x: 408, y: 84, rotation: 0, props: { color: 'red' } },
    { id: 'l2', type: 'led', x: 480, y: 84, rotation: 0, props: { color: 'green' } },
  ];
  const wires: Wire[] = [
    { id: 'w1', from: { partId: 'u1', pinId: '13' }, to: { partId: 'l1', pinId: 'A' }, color: '#c00' },
    { id: 'w2', from: { partId: 'u1', pinId: '12' }, to: { partId: 'l2', pinId: 'A' }, color: '#0a0' },
  ];

  const tidied = autoTidyWires(parts, wires, manifests);
  const horizTrunks: number[] = [];

  for (const w of tidied) {
    const startPin = unoWithExit.pins.find((p) => p.id === w.from.pinId)!;
    const endPin = ledWithExit.pins.find((p) => p.id === w.to.pinId)!;
    const endPart = parts.find((p) => p.id === w.to.partId)!;
    const startWorld = { x: parts[0].x + startPin.x, y: parts[0].y + startPin.y };
    const endWorld = { x: endPart.x + endPin.x, y: endPart.y + endPin.y };
    const full = routeWire(startWorld, endWorld, { waypoints: w.waypoints, startExit: 'up', endExit: 'down' });

    // First segment must go straight UP from pin with zero X kink and clear board top edge (y=168)
    assert.equal(full[1].x, startWorld.x, `${w.id} should leave pin dead-straight vertically`);
    assert.ok(full[1].y <= parts[0].y - 12, `${w.id} should clear board edge by at least 12px, got y=${full[1].y}`);

    // Collect horizontal trunk Y coordinates above board
    for (let i = 1; i < full.length; i++) {
      if (Math.abs(full[i].y - full[i - 1].y) < 0.5 && Math.abs(full[i].x - full[i - 1].x) > 40) {
        horizTrunks.push(full[i].y);
      }
    }
  }

  assert.ok(horizTrunks.length >= 2, 'Expected distinct horizontal trunks for both wires');
  assert.ok(
    Math.abs(horizTrunks[0] - horizTrunks[1]) >= 12,
    `Parallel horizontal trunks must be separated by >=12px, got ${horizTrunks.join(', ')}`
  );
});

test('getPinWorldPosition and rotateExitDir honor flipX and flipY with rotation', () => {
  const manifest = { width: 100, height: 60 };
  const pin = { x: 20, y: 10 }; // dx = -30, dy = -20 around center (50, 30)

  assert.deepEqual(
    getPinWorldPosition({ x: 0, y: 0, rotation: 0, flipX: true }, manifest, pin),
    { x: 80, y: 10 }
  );
  assert.deepEqual(
    getPinWorldPosition({ x: 0, y: 0, rotation: 0, flipY: true }, manifest, pin),
    { x: 20, y: 50 }
  );
  // Rotate 90 CW: (rx, ry) = (20, -30); then flipX -> (-20, -30) => (30, 0)
  assert.deepEqual(
    getPinWorldPosition({ x: 0, y: 0, rotation: 90, flipX: true }, manifest, pin),
    { x: 30, y: 0 }
  );

  assert.equal(rotateExitDir('left', 0, true, false), 'right');
  assert.equal(rotateExitDir('up', 0, false, true), 'down');
  // 'up' rotated 90 CW -> 'right', then flipX -> 'left'
  assert.equal(rotateExitDir('up', 90, true, false), 'left');
});

test('autoTidyCircuit arranges overlapping components without collisions and routes clean wires', () => {
  // Deliberately stack all parts on top of each other at (100, 100)
  const messyParts: PartInstance[] = [
    { id: 'u1', type: 'arduino-uno', x: 100, y: 100, rotation: 0, props: {} },
    { id: 'r1', type: 'resistor', x: 100, y: 100, rotation: 0, props: { value: 220, unit: 'ohm' } },
    { id: 'l1', type: 'led', x: 100, y: 100, rotation: 0, props: { color: 'red' } },
    { id: 'd1', type: 'diode', x: 100, y: 100, rotation: 90, props: { model: '1N4007', vf: 0.7 } },
    { id: 'c1', type: 'capacitor', x: 100, y: 100, rotation: 0, props: { value: 100, unit: 'uf', kind: 'electrolytic' } },
  ];
  const wires: Wire[] = [
    { id: 'w1', from: { partId: 'u1', pinId: '13' }, to: { partId: 'r1', pinId: '1' }, color: '#c00' },
    { id: 'w2', from: { partId: 'r1', pinId: '2' }, to: { partId: 'l1', pinId: 'A' }, color: '#c00' },
    { id: 'w3', from: { partId: 'l1', pinId: 'C' }, to: { partId: 'u1', pinId: 'GND.1' }, color: '#000' },
    { id: 'w4', from: { partId: 'u1', pinId: '5V' }, to: { partId: 'd1', pinId: 'A' }, color: '#0a0' },
    { id: 'w5', from: { partId: 'd1', pinId: 'C' }, to: { partId: 'c1', pinId: '1' }, color: '#0a0' },
  ];

  const { parts, wires: tidiedWires } = autoTidyCircuit(messyParts, wires, testManifests);
  assert.equal(parts.length, messyParts.length);
  assert.equal(tidiedWires.length, wires.length);

  // Verify zero bounding-box overlaps (accounting for 90-degree rotation on d1)
  const rects = parts.map((p) => {
    const m = testManifests.get(p.type)!;
    const cx = p.x + m.width / 2;
    const cy = p.y + m.height / 2;
    const rot = p.rotation === 90 || p.rotation === 270;
    const w = rot ? m.height : m.width;
    const h = rot ? m.width : m.height;
    return { id: p.id, x1: cx - w / 2, y1: cy - h / 2, x2: cx + w / 2, y2: cy + h / 2 };
  });
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i];
      const b = rects[j];
      const overlaps = a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
      assert.equal(overlaps, false, `Parts ${a.id} and ${b.id} must not overlap after autoTidyCircuit`);
    }
  }
});

test('moveWireCorner and moveWireSegment reshape wires while keeping strict orthogonality', () => {
  const basePts = [
    { x: 60, y: 24 },
    { x: 60, y: 96 },
    { x: 204, y: 96 },
    { x: 204, y: 156 },
  ];

  // Slide middle horizontal segment downward to y=120
  const slidWp = moveWireSegment(basePts, 1, 132, 120);
  const slidFull = [basePts[0], ...slidWp, basePts[basePts.length - 1]];
  assert.deepEqual(slidWp, [
    { x: 60, y: 120 },
    { x: 204, y: 120 },
  ]);
  for (let i = 1; i < slidFull.length; i++) {
    assert.ok(
      Math.abs(slidFull[i].x - slidFull[i - 1].x) < 0.5 ||
        Math.abs(slidFull[i].y - slidFull[i - 1].y) < 0.5
    );
  }

  // Pull first pin-connected segment sideways to create a clean new orthogonal jog
  const jogWp = moveWireSegment(basePts, 0, 96, 60);
  const jogFull = [basePts[0], ...jogWp, basePts[basePts.length - 1]];
  assert.ok(jogWp.length >= 3, 'Expected new orthogonal bend points on pin-attached segment');
  for (let i = 1; i < jogFull.length; i++) {
    assert.ok(
      Math.abs(jogFull[i].x - jogFull[i - 1].x) < 0.5 ||
        Math.abs(jogFull[i].y - jogFull[i - 1].y) < 0.5,
      `Non-orthogonal segment ${i}`
    );
  }

  // Drag corner 1 to (84, 72) and verify orthogonality is preserved
  const cornerWp = moveWireCorner(basePts, 1, 84, 72);
  const cornerFull = [basePts[0], ...cornerWp, basePts[basePts.length - 1]];
  for (let i = 1; i < cornerFull.length; i++) {
    assert.ok(
      Math.abs(cornerFull[i].x - cornerFull[i - 1].x) < 0.5 ||
        Math.abs(cornerFull[i].y - cornerFull[i - 1].y) < 0.5,
      `Non-orthogonal corner drag segment ${i}`
    );
  }
});

test('PassiveCircuitSolver simulates 18650 (1S/2S/3S), LiPo 3S, Buck, Boost, and L298N H-bridge', () => {
  const powerManifests = new Map<string, PartManifest>(testManifests);
  powerManifests.set('battery-18650', {
    type: 'battery-18650',
    category: 'power',
    width: 116,
    height: 64,
    name: { id: '18650', en: '18650' },
    defaultProps: { cells: 1, voltage: 3.7 },
    pins: [
      { id: '+', label: '+', x: 110, y: 20, type: 'power' },
      { id: '-', label: '-', x: 110, y: 44, type: 'gnd' },
    ],
  });
  powerManifests.set('battery-lipo-3s', {
    type: 'battery-lipo-3s',
    category: 'power',
    width: 124,
    height: 68,
    name: { id: 'LiPo 3S', en: 'LiPo 3S' },
    defaultProps: { voltage: 11.1 },
    pins: [
      { id: '+', label: '+', x: 118, y: 22, type: 'power' },
      { id: '-', label: '-', x: 118, y: 46, type: 'gnd' },
    ],
  });
  powerManifests.set('buck-lm2596', {
    type: 'buck-lm2596',
    category: 'power',
    width: 124,
    height: 68,
    name: { id: 'Buck', en: 'Buck' },
    defaultProps: { targetVoltage: 5.0 },
    pins: [
      { id: 'IN+', label: 'IN+', x: 6, y: 22, type: 'power' },
      { id: 'IN-', label: 'IN-', x: 6, y: 46, type: 'gnd' },
      { id: 'OUT+', label: 'OUT+', x: 118, y: 22, type: 'power' },
      { id: 'OUT-', label: 'OUT-', x: 118, y: 46, type: 'gnd' },
    ],
  });
  powerManifests.set('boost-mt3608', {
    type: 'boost-mt3608',
    category: 'power',
    width: 116,
    height: 64,
    name: { id: 'Boost', en: 'Boost' },
    defaultProps: { targetVoltage: 12.0 },
    pins: [
      { id: 'IN+', label: 'IN+', x: 6, y: 20, type: 'power' },
      { id: 'IN-', label: 'IN-', x: 6, y: 44, type: 'gnd' },
      { id: 'OUT+', label: 'OUT+', x: 110, y: 20, type: 'power' },
      { id: 'OUT-', label: 'OUT-', x: 110, y: 44, type: 'gnd' },
    ],
  });
  powerManifests.set('l298n', {
    type: 'l298n',
    category: 'motor',
    width: 132,
    height: 124,
    name: { id: 'L298N', en: 'L298N' },
    defaultProps: { reg5vEnabled: true },
    pins: [
      { id: 'OUT1', label: 'OUT1', x: 6, y: 36, type: 'passive' },
      { id: 'OUT2', label: 'OUT2', x: 6, y: 56, type: 'passive' },
      { id: 'OUT3', label: 'OUT3', x: 126, y: 36, type: 'passive' },
      { id: 'OUT4', label: 'OUT4', x: 126, y: 56, type: 'passive' },
      { id: '12V', label: '12V', x: 16, y: 118, type: 'power' },
      { id: 'GND', label: 'GND', x: 28, y: 118, type: 'gnd' },
      { id: '5V', label: '5V', x: 40, y: 118, type: 'power' },
      { id: 'ENA', label: 'ENA', x: 58, y: 118, type: 'digital' },
      { id: 'IN1', label: 'IN1', x: 70, y: 118, type: 'digital' },
      { id: 'IN2', label: 'IN2', x: 82, y: 118, type: 'digital' },
      { id: 'IN3', label: 'IN3', x: 94, y: 118, type: 'digital' },
      { id: 'IN4', label: 'IN4', x: 106, y: 118, type: 'digital' },
      { id: 'ENB', label: 'ENB', x: 118, y: 118, type: 'digital' },
    ],
  });
  powerManifests.set('dc-motor', {
    type: 'dc-motor',
    category: 'motor',
    width: 84,
    height: 76,
    name: { id: 'DC Motor', en: 'DC Motor' },
    defaultProps: {},
    pins: [
      { id: '+', label: '+', x: 30, y: 72, type: 'passive' },
      { id: '-', label: '-', x: 54, y: 72, type: 'passive' },
    ],
  });

  const solver = new PassiveCircuitSolver();

  // 1. LiPo 3S (11.1V) -> Buck LM2596 (5V) -> 1k load
  const buckParts: PartInstance[] = [
    { id: 'lipo1', type: 'battery-lipo-3s', x: 0, y: 0, rotation: 0, props: { voltage: 11.1 } },
    { id: 'buck1', type: 'buck-lm2596', x: 0, y: 0, rotation: 0, props: { targetVoltage: 5.0 } },
    { id: 'r1', type: 'resistor', x: 0, y: 0, rotation: 0, props: { value: 1, unit: 'kohm' } },
  ];
  const buckWires: Wire[] = [
    { id: 'w1', from: { partId: 'lipo1', pinId: '+' }, to: { partId: 'buck1', pinId: 'IN+' }, color: '#c00' },
    { id: 'w2', from: { partId: 'lipo1', pinId: '-' }, to: { partId: 'buck1', pinId: 'IN-' }, color: '#000' },
    { id: 'w3', from: { partId: 'buck1', pinId: 'OUT+' }, to: { partId: 'r1', pinId: '1' }, color: '#c00' },
    { id: 'w4', from: { partId: 'buck1', pinId: 'OUT-' }, to: { partId: 'r1', pinId: '2' }, color: '#000' },
  ];
  const buckNet = buildNetlist(buckParts, buckWires, powerManifests);
  const buckOut = solver.solve(buckParts, powerManifests, buckNet, [], 0.01);
  assert.equal(buckOut.converterStates.buck1.active, true);
  assert.ok(Math.abs(buckOut.converterStates.buck1.vin - 11.1) < 0.15);
  assert.ok(Math.abs(buckOut.converterStates.buck1.vout - 5.0) < 0.1);

  // 2. 18650 1S (3.7V) -> Boost MT3608 (12V) -> L298N -> DC Motor with 50% PWM on ENA
  const boostParts: PartInstance[] = [
    { id: 'u1', type: 'arduino-uno', x: 0, y: 0, rotation: 0, props: {} },
    { id: 'b1', type: 'battery-18650', x: 0, y: 0, rotation: 0, props: { cells: 1, voltage: 3.7 } },
    { id: 'boost1', type: 'boost-mt3608', x: 0, y: 0, rotation: 0, props: { targetVoltage: 12.0 } },
    { id: 'drv1', type: 'l298n', x: 0, y: 0, rotation: 0, props: { reg5vEnabled: true } },
    { id: 'm1', type: 'dc-motor', x: 0, y: 0, rotation: 0, props: {} },
  ];
  const boostWires: Wire[] = [
    { id: 'w1', from: { partId: 'b1', pinId: '+' }, to: { partId: 'boost1', pinId: 'IN+' }, color: '#c00' },
    { id: 'w2', from: { partId: 'b1', pinId: '-' }, to: { partId: 'boost1', pinId: 'IN-' }, color: '#000' },
    { id: 'w3', from: { partId: 'boost1', pinId: 'OUT-' }, to: { partId: 'u1', pinId: 'GND.1' }, color: '#000' },
    { id: 'w4', from: { partId: 'boost1', pinId: 'OUT+' }, to: { partId: 'drv1', pinId: '12V' }, color: '#c00' },
    { id: 'w5', from: { partId: 'u1', pinId: 'GND.2' }, to: { partId: 'drv1', pinId: 'GND' }, color: '#000' },
    { id: 'w6', from: { partId: 'u1', pinId: '5V' }, to: { partId: 'drv1', pinId: 'IN1' }, color: '#0a0' },
    { id: 'w7', from: { partId: 'u1', pinId: 'GND.3' }, to: { partId: 'drv1', pinId: 'IN2' }, color: '#000' },
    { id: 'w8', from: { partId: 'u1', pinId: '13' }, to: { partId: 'drv1', pinId: 'ENA' }, color: '#00c' },
    { id: 'w9', from: { partId: 'drv1', pinId: 'OUT1' }, to: { partId: 'm1', pinId: '+' }, color: '#c00' },
    { id: 'w10', from: { partId: 'drv1', pinId: 'OUT2' }, to: { partId: 'm1', pinId: '-' }, color: '#000' },
  ];
  const boostNet = buildNetlist(boostParts, boostWires, powerManifests);
  const boostOut = solver.solve(
    boostParts,
    powerManifests,
    boostNet,
    [{ pinKey: 'u1:13', mode: 'OUTPUT_HIGH', outputVoltage: 2.5 }], // 50% PWM duty
    0.01
  );
  assert.equal(boostOut.converterStates.boost1.active, true);
  assert.ok(Math.abs(boostOut.converterStates.boost1.vout - 12.0) < 0.15);
  assert.equal(boostOut.l298nStates.drv1.powered, true);
  // (12V - 1.4V drop) * 50% duty = 5.3V across motor
  assert.ok(boostOut.motorStates.m1.voltage > 4.6 && boostOut.motorStates.m1.voltage < 5.7, `Got motor V=${boostOut.motorStates.m1.voltage}`);
  assert.ok(boostOut.motorStates.m1.rpm > 200);
});

test('pickWireColor assigns distinct colors per signal net and reuses the same color on the same net', () => {
  const parts: PartInstance[] = [
    { id: 'u1', type: 'arduino-uno', x: 0, y: 0, rotation: 0, props: {} },
    { id: 'bb1', type: 'breadboard-half', x: 0, y: 0, rotation: 0, props: {} },
    { id: 'r1', type: 'resistor', x: 0, y: 0, rotation: 0, props: { value: 220, unit: 'ohm' } },
    { id: 'l1', type: 'led', x: 0, y: 0, rotation: 0, props: { color: 'red' } },
  ];
  const wires: Wire[] = [];

  // 1. GND wire -> charcoal black
  const gndPick = pickWireColor(parts, wires, { partId: 'u1', pinId: 'GND.1' }, { partId: 'l1', pinId: 'C' }, testManifests);
  assert.equal(gndPick.color, WIRE_COLOR_GND);
  wires.push({ id: 'w1', from: { partId: 'u1', pinId: 'GND.1' }, to: { partId: 'l1', pinId: 'C' }, color: gndPick.color });

  // 2. 5V wire -> red
  const pwrPick = pickWireColor(parts, wires, { partId: 'u1', pinId: '5V' }, { partId: 'bb1', pinId: 'tp1' }, testManifests);
  assert.equal(pwrPick.color, WIRE_COLOR_POWER);
  wires.push({ id: 'w2', from: { partId: 'u1', pinId: '5V' }, to: { partId: 'bb1', pinId: 'tp1' }, color: pwrPick.color });

  // 3. First signal net (D13 -> bb1:a1) -> distinct color A
  const sigA1 = pickWireColor(parts, wires, { partId: 'u1', pinId: '13' }, { partId: 'bb1', pinId: 'a1' }, testManifests);
  assert.notEqual(sigA1.color, WIRE_COLOR_GND);
  assert.notEqual(sigA1.color, WIRE_COLOR_POWER);
  wires.push({ id: 'w3', from: { partId: 'u1', pinId: '13' }, to: { partId: 'bb1', pinId: 'a1' }, color: sigA1.color });

  // 4. Same electrical net via breadboard strip (bb1:e1 -> r1:1) -> MUST match color A!
  const sigA2 = pickWireColor(parts, wires, { partId: 'bb1', pinId: 'e1' }, { partId: 'r1', pinId: '1' }, testManifests);
  assert.equal(sigA2.color, sigA1.color);
  wires.push({ id: 'w4', from: { partId: 'bb1', pinId: 'e1' }, to: { partId: 'r1', pinId: '1' }, color: sigA2.color });

  // 5. Different electrical net across resistor (r1:2 -> l1:A) -> MUST get a different color B!
  const sigB = pickWireColor(parts, wires, { partId: 'r1', pinId: '2' }, { partId: 'l1', pinId: 'A' }, testManifests);
  assert.notEqual(sigB.color, sigA1.color);
  assert.notEqual(sigB.color, WIRE_COLOR_GND);
  assert.notEqual(sigB.color, WIRE_COLOR_POWER);
});

test('autoTidyWires routes aligned pins dead-straight (0 bends) and avoids collinear overlap on parallel wires', () => {
  const m = new Map<string, PartManifest>([
    [
      'resistor',
      {
        type: 'resistor',
        category: 'passive',
        width: 84,
        height: 28,
        name: { id: 'R', en: 'R' },
        defaultProps: {},
        pins: [
          { id: '1', label: '1', x: 6, y: 14, type: 'passive', exitDir: 'left' },
          { id: '2', label: '2', x: 78, y: 14, type: 'passive', exitDir: 'right' },
        ],
      },
    ],
  ]);

  // Two horizontally aligned resistors -> pin 2 of r1 faces pin 1 of r2 on exact same Y
  const parts: PartInstance[] = [
    { id: 'r1', type: 'resistor', x: 48, y: 120, rotation: 0, props: {} },
    { id: 'r2', type: 'resistor', x: 180, y: 120, rotation: 0, props: {} },
  ];
  const wires: Wire[] = [
    { id: 'w1', from: { partId: 'r1', pinId: '2' }, to: { partId: 'r2', pinId: '1' }, color: '#2563EB' },
  ];
  const tidied = autoTidyWires(parts, wires, m);
  const full = routeWire({ x: 48 + 78, y: 120 + 14 }, { x: 180 + 6, y: 120 + 14 }, {
    startExit: 'right',
    endExit: 'left',
    waypoints: tidied[0].waypoints,
  });
  assert.equal(full.length, 2, `Aligned facing pins should route straight (2 points), got ${full.length}`);

  // Preserved wire keeps its custom manual bend while a second wire routes cleanly
  const manualWp = [{ x: 132, y: 60 }, { x: 180, y: 60 }];
  const withSecond = autoTidyWires(
    parts,
    [
      { id: 'w1', from: { partId: 'r1', pinId: '2' }, to: { partId: 'r2', pinId: '1' }, color: '#2563EB', waypoints: manualWp },
      { id: 'w2', from: { partId: 'r1', pinId: '1' }, to: { partId: 'r2', pinId: '2' }, color: '#16A34A' },
    ],
    m,
    new Set(['w1'])
  );
  assert.deepEqual(withSecond[0].waypoints, manualWp);
  assert.ok((withSecond[1].waypoints?.length ?? 0) > 0);
});

test('pickWireColor keeps signal colors for passive/digital +/- pins and unwired active-low relay stays off', () => {
  const m = new Map<string, PartManifest>(testManifests);
  m.set('dc-motor', {
    type: 'dc-motor',
    category: 'motor',
    width: 84,
    height: 76,
    name: { id: 'Motor', en: 'Motor' },
    defaultProps: {},
    pins: [
      { id: '+', label: '+', x: 30, y: 72, type: 'passive' },
      { id: '-', label: '-', x: 54, y: 72, type: 'passive' },
    ],
  });
  m.set('relay', {
    type: 'relay',
    category: 'output',
    width: 92,
    height: 72,
    name: { id: 'Relay', en: 'Relay' },
    defaultProps: { activeLow: true },
    pins: [
      { id: 'VCC', label: 'VCC', x: 6, y: 20, type: 'power' },
      { id: 'GND', label: 'GND', x: 6, y: 36, type: 'gnd' },
      { id: 'IN', label: 'IN', x: 6, y: 52, type: 'digital' },
      { id: 'NO', label: 'NO', x: 86, y: 20, type: 'passive' },
      { id: 'COM', label: 'COM', x: 86, y: 36, type: 'passive' },
      { id: 'NC', label: 'NC', x: 86, y: 52, type: 'passive' },
    ],
  });

  const parts: PartInstance[] = [
    { id: 'u1', type: 'arduino-uno', x: 0, y: 0, rotation: 0, props: {} },
    { id: 'm1', type: 'dc-motor', x: 0, y: 0, rotation: 0, props: {} },
    { id: 'rel1', type: 'relay', x: 0, y: 0, rotation: 0, props: { activeLow: true } },
  ];

  // DC motor passive '+' and '-' wired to digital pins must NOT be forced to power red or GND charcoal
  const mp = pickWireColor(parts, [], { partId: 'u1', pinId: '13' }, { partId: 'm1', pinId: '+' }, m);
  assert.notEqual(mp.color, WIRE_COLOR_POWER);
  assert.notEqual(mp.color, WIRE_COLOR_GND);
  const mn = pickWireColor(parts, [{ id: 'w1', from: { partId: 'u1', pinId: '13' }, to: { partId: 'm1', pinId: '+' }, color: mp.color }], { partId: 'u1', pinId: '12' }, { partId: 'm1', pinId: '-' }, m);
  assert.notEqual(mn.color, WIRE_COLOR_GND);
  assert.notEqual(mn.color, mp.color);

  // Active-low relay with VCC+GND powered but IN unwired must remain OFF (not falsely energized)
  const solver = new PassiveCircuitSolver();
  const relayWires: Wire[] = [
    { id: 'r1', from: { partId: 'u1', pinId: '5V' }, to: { partId: 'rel1', pinId: 'VCC' }, color: '#DC2626' },
    { id: 'r2', from: { partId: 'u1', pinId: 'GND.1' }, to: { partId: 'rel1', pinId: 'GND' }, color: '#1F2937' },
  ];
  const unwiredOut = solver.solve(parts, m, buildNetlist(parts, relayWires, m), [], 0.01);
  assert.equal(unwiredOut.relayEnergized.rel1, false);

  // Wiring IN to LOW (0V) energizes active-low relay
  const wiredRelay = [...relayWires, { id: 'r3', from: { partId: 'u1', pinId: '13' }, to: { partId: 'rel1', pinId: 'IN' }, color: '#2563EB' }];
  const lowOut = solver.solve(
    parts,
    m,
    buildNetlist(parts, wiredRelay, m),
    [{ pinKey: 'u1:13', mode: 'OUTPUT_LOW', outputVoltage: 0 }],
    0.01
  );
  assert.equal(lowOut.relayEnergized.rel1, true);
});

test('autoWireFromSketch auto-adds detected components, wires pins accurately, and preserves manual power parts', () => {
  const m = new Map<string, PartManifest>(testManifests);
  // Expand Uno pins for full auto-wire coverage
  m.set('arduino-uno', {
    type: 'arduino-uno',
    category: 'mcu',
    width: 276,
    height: 196,
    name: { id: 'Arduino Uno', en: 'Arduino Uno' },
    defaultProps: {},
    pins: [
      { id: '5V', label: '5V', x: 100, y: 180, type: 'power', fixedVoltage: 5.0 },
      { id: '3.3V', label: '3.3V', x: 88, y: 180, type: 'power', fixedVoltage: 3.3 },
      { id: 'GND.1', label: 'GND', x: 80, y: 14, type: 'gnd', fixedVoltage: 0 },
      { id: 'GND.2', label: 'GND', x: 120, y: 180, type: 'gnd', fixedVoltage: 0 },
      { id: '2', label: 'D2', x: 240, y: 14, type: 'digital' },
      { id: '6', label: 'D6', x: 192, y: 14, type: 'digital' },
      { id: '7', label: 'D7', x: 180, y: 14, type: 'digital' },
      { id: '9', label: 'D9', x: 156, y: 14, type: 'digital' },
      { id: '13', label: 'D13', x: 110, y: 14, type: 'digital' },
      { id: 'A0', label: 'A0', x: 200, y: 180, type: 'analog' },
      { id: 'A4', label: 'A4', x: 248, y: 180, type: 'i2c' },
      { id: 'A5', label: 'A5', x: 260, y: 180, type: 'i2c' },
    ],
  });
  m.set('lcd-1602-i2c', {
    type: 'lcd-1602-i2c',
    category: 'display',
    width: 196,
    height: 92,
    name: { id: 'LCD', en: 'LCD' },
    defaultProps: { i2cAddress: 0x27 },
    pins: [
      { id: 'GND', label: 'GND', x: 6, y: 26, type: 'gnd' },
      { id: 'VCC', label: 'VCC', x: 6, y: 38, type: 'power' },
      { id: 'SDA', label: 'SDA', x: 6, y: 50, type: 'i2c' },
      { id: 'SCL', label: 'SCL', x: 6, y: 62, type: 'i2c' },
    ],
  });
  m.set('dht22', {
    type: 'dht22',
    category: 'sensor',
    width: 68,
    height: 76,
    name: { id: 'DHT', en: 'DHT' },
    defaultProps: { model: 'DHT22' },
    pins: [
      { id: 'VCC', label: 'VCC', x: 22, y: 72, type: 'power' },
      { id: 'DATA', label: 'DATA', x: 34, y: 72, type: 'digital' },
      { id: 'GND', label: 'GND', x: 46, y: 72, type: 'gnd' },
    ],
  });
  m.set('servo', {
    type: 'servo',
    category: 'motor',
    width: 96,
    height: 76,
    name: { id: 'Servo', en: 'Servo' },
    defaultProps: {},
    pins: [
      { id: 'GND', label: 'GND', x: 24, y: 72, type: 'gnd' },
      { id: 'VCC', label: 'VCC', x: 36, y: 72, type: 'power' },
      { id: 'SIG', label: 'SIG', x: 48, y: 72, type: 'digital' },
    ],
  });
  m.set('potentiometer', {
    type: 'potentiometer',
    category: 'input',
    width: 64,
    height: 68,
    name: { id: 'Pot', en: 'Pot' },
    defaultProps: { value: 10, unit: 'kohm', position: 0.5 },
    pins: [
      { id: 'GND', label: 'GND', x: 20, y: 64, type: 'gnd' },
      { id: 'SIG', label: 'SIG', x: 32, y: 64, type: 'analog' },
      { id: 'VCC', label: 'VCC', x: 44, y: 64, type: 'power' },
    ],
  });
  m.set('pushbutton', {
    type: 'pushbutton',
    category: 'input',
    width: 56,
    height: 56,
    name: { id: 'Btn', en: 'Btn' },
    defaultProps: {},
    pins: [
      { id: '1a', label: '1a', x: 10, y: 10, type: 'passive' },
      { id: '2a', label: '2a', x: 46, y: 10, type: 'passive' },
    ],
  });
  m.set('battery-18650', {
    type: 'battery-18650',
    category: 'power',
    width: 116,
    height: 64,
    name: { id: 'Bat', en: 'Bat' },
    defaultProps: { cells: 2, voltage: 7.4 },
    pins: [
      { id: '+', label: '+', x: 110, y: 20, type: 'power' },
      { id: '-', label: '-', x: 110, y: 44, type: 'gnd' },
    ],
  });

  const sketch = `
    #include <LiquidCrystal_I2C.h>
    #include <DHT.h>
    #include <Servo.h>
    #define DHT_PIN 2
    #define BTN_PIN 7
    const int GREEN_LED = 13;
    const int POT_PIN = A0;
    LiquidCrystal_I2C lcd(0x3F, 16, 2);
    DHT dht(DHT_PIN, DHT11);
    Servo gateServo;
    void setup() {
      Serial.begin(9600);
      pinMode(GREEN_LED, OUTPUT);
      pinMode(BTN_PIN, INPUT_PULLUP);
      gateServo.attach(9);
    }
    void loop() {
      int v = analogRead(POT_PIN);
      if (digitalRead(BTN_PIN) == LOW) digitalWrite(GREEN_LED, HIGH);
    }
  `;

  const mcu: PartInstance = { id: 'mcu1', type: 'arduino-uno', x: 48, y: 156, rotation: 0, props: {} };
  const manualBat: PartInstance = { id: 'bat1', type: 'battery-18650', x: 500, y: 40, rotation: 0, props: { cells: 2, voltage: 7.4 } };

  const res = autoWireFromSketch(sketch, mcu, [mcu, manualBat], [], m);
  assert.ok(res.addedParts >= 6, `Expected >= 6 auto-added parts, got ${res.addedParts}`);
  assert.ok(res.addedWires >= 14, `Expected >= 14 auto-added wires, got ${res.addedWires}`);
  // Manual battery preserved untouched
  assert.ok(res.parts.some((p) => p.id === 'bat1'), 'Manual battery must stay on canvas');
  const lcd = res.parts.find((p) => p.type === 'lcd-1602-i2c');
  assert.equal(lcd?.props.i2cAddress, 0x3f);
  const dht = res.parts.find((p) => p.type === 'dht22');
  assert.equal(dht?.props.model, 'DHT11');
  const led = res.parts.find((p) => p.type === 'led');
  assert.equal(led?.props.color, 'green');
  assert.ok(res.parts.some((p) => p.type === 'resistor'), 'LED should include series resistor');
  assert.ok(res.parts.some((p) => p.type === 'servo'));
  assert.ok(res.parts.some((p) => p.type === 'potentiometer'));
  assert.ok(res.parts.some((p) => p.type === 'pushbutton'));
  // Verify Servo SIG connected to D9 and DHT DATA connected to D2
  const servo = res.parts.find((p) => p.type === 'servo')!;
  assert.ok(res.wires.some((w) => w.from.pinId === '9' && w.to.partId === servo.id && w.to.pinId === 'SIG'));
  assert.ok(res.wires.some((w) => w.from.pinId === '2' && w.to.partId === dht!.id && w.to.pinId === 'DATA'));
});

test('autoWireFromSketch aligns array-loop LEDs & multi-zone inputs in pin order with common GND/5V rails', () => {
  const m = new Map<string, PartManifest>(testManifests);
  const unoPins: PartManifest['pins'] = [
    { id: '5V', label: '5V', x: 134, y: 182, type: 'power', exitDir: 'down', fixedVoltage: 5.0 },
    { id: 'GND.1', label: 'GND', x: 86, y: 14, type: 'gnd', exitDir: 'up', fixedVoltage: 0 },
    { id: 'GND.2', label: 'GND', x: 146, y: 182, type: 'gnd', exitDir: 'down', fixedVoltage: 0 },
    { id: 'GND.3', label: 'GND', x: 158, y: 182, type: 'gnd', exitDir: 'down', fixedVoltage: 0 },
  ];
  for (let pin = 2; pin <= 11; pin++) {
    unoPins.push({ id: String(pin), label: `D${pin}`, x: 236 - (pin - 2) * 12, y: 14, type: 'digital', exitDir: 'up' });
  }
  for (let a = 0; a <= 3; a++) {
    unoPins.push({ id: `A${a}`, label: `A${a}`, x: 200 + a * 12, y: 182, type: 'analog', exitDir: 'down' });
  }
  m.set('arduino-uno', {
    type: 'arduino-uno',
    category: 'mcu',
    width: 276,
    height: 196,
    name: { id: 'Arduino Uno', en: 'Arduino Uno' },
    defaultProps: {},
    pins: unoPins,
  });
  m.set('potentiometer', {
    type: 'potentiometer',
    category: 'input',
    width: 64,
    height: 68,
    name: { id: 'Pot', en: 'Pot' },
    defaultProps: { value: 10, unit: 'kohm', position: 0.5 },
    pins: [
      { id: 'GND', label: 'GND', x: 20, y: 64, type: 'gnd', exitDir: 'down' },
      { id: 'SIG', label: 'SIG', x: 32, y: 64, type: 'analog', exitDir: 'down' },
      { id: 'VCC', label: 'VCC', x: 44, y: 64, type: 'power', exitDir: 'down' },
    ],
  });

  // 1. 10-LED Water Wave with indexed array loop (LED_PINS[i])
  const waveSketch = `
    const int LED_PINS[] = {2, 3, 4, 5, 6, 7, 8, 9, 10, 11};
    const int jumlahLED = 10;
    void setup() {
      for (int i = 0; i < jumlahLED; i++) pinMode(LED_PINS[i], OUTPUT);
      Serial.begin(9600);
    }
    void loop() {
      for (int i = 0; i < jumlahLED; i++) {
        digitalWrite(LED_PINS[i], HIGH);
        delay(100);
        digitalWrite(LED_PINS[i], LOW);
      }
    }
  `;
  const mcu: PartInstance = { id: 'uno1', type: 'arduino-uno', x: 48, y: 156, rotation: 0, props: {} };
  const res = autoWireFromSketch(waveSketch, mcu, [mcu], [], m);
  const leds = res.parts.filter((p) => p.type === 'led');
  const resistors = res.parts.filter((p) => p.type === 'resistor');
  const uno = res.parts.find((p) => p.id === 'uno1')!;
  assert.equal(leds.length, 10);
  assert.equal(resistors.length, 10);

  // All 10 LEDs must sit in ONE horizontal row above Uno
  const uniqueLedY = new Set(leds.map((l) => l.y));
  assert.equal(uniqueLedY.size, 1, `Expected all 10 LEDs aligned on 1 row, got Ys: ${[...uniqueLedY]}`);
  assert.ok(leds[0].y < uno.y, 'Top-header LEDs should sit above the MCU');

  // Verify visual left-to-right order matches Uno physical pin order (D11 leftmost -> D2 rightmost)
  const pinToLedX = new Map<number, number>();
  for (const w of res.wires) {
    if (w.from.partId === 'uno1' && /^\d+$/.test(w.from.pinId)) {
      const rId = w.to.partId;
      const rToLed = res.wires.find((rw) => rw.from.partId === rId && rw.to.partId !== 'uno1');
      if (rToLed) {
        const ledPart = leds.find((l) => l.id === rToLed.to.partId)!;
        pinToLedX.set(Number(w.from.pinId), ledPart.x);
      }
    }
  }
  assert.equal(pinToLedX.size, 10);
  for (let pin = 11; pin > 2; pin--) {
    assert.ok(
      pinToLedX.get(pin)! < pinToLedX.get(pin - 1)!,
      `Expected D${pin} LED (x=${pinToLedX.get(pin)}) left of D${pin - 1} LED (x=${pinToLedX.get(pin - 1)})`
    );
  }

  // Common GND bus: only 1 wire taps MCU GND, yet ALL 10 LEDs share Uno GND net electrically
  const mcuGndWires = res.wires.filter(
    (w) => (w.from.partId === 'uno1' && w.from.pinId.startsWith('GND')) || (w.to.partId === 'uno1' && w.to.pinId.startsWith('GND'))
  );
  assert.equal(mcuGndWires.length, 1, `Expected 1 common GND tap to MCU, got ${mcuGndWires.length}`);
  const net = buildNetlist(res.parts, res.wires, m);
  const unoGndNet = net.pinToNet.get('uno1:GND.1');
  for (const l of leds) {
    assert.equal(net.pinToNet.get(`${l.id}:C`), unoGndNet, `${l.id}:C must be on Uno GND net`);
  }

  // 2. Multi-zone analog array (4 pots on A0..A3) sits cleanly in 1 row BELOW Uno with common GND & 5V rails
  const potSketch = `
    const int POTS[] = {A0, A1, A2, A3};
    void setup() {}
    void loop() {
      for (int i = 0; i < 4; i++) analogRead(POTS[i]);
    }
  `;
  const potRes = autoWireFromSketch(potSketch, mcu, [mcu], [], m);
  const pots = potRes.parts.filter((p) => p.type === 'potentiometer');
  const potUno = potRes.parts.find((p) => p.id === 'uno1')!;
  assert.equal(pots.length, 4);
  assert.equal(new Set(pots.map((p) => p.y)).size, 1, 'All 4 pots should align horizontally in 1 row');
  assert.ok(pots[0].y > potUno.y + 196, 'Bottom-header analog pots should sit below the MCU');
  const potNet = buildNetlist(potRes.parts, potRes.wires, m);
  for (const p of pots) {
    assert.equal(potNet.pinToNet.get(`${p.id}:GND`), potNet.pinToNet.get('uno1:GND.2'));
    assert.equal(potNet.pinToNet.get(`${p.id}:VCC`), potNet.pinToNet.get('uno1:5V'));
  }

  // 3. Non-destructive Auto-Wire: preserves existing passive chains (Diode -> Resistor -> LED) & button wiring,
  //    only adding newly introduced code pins!
  m.set('pushbutton', {
    type: 'pushbutton',
    category: 'input',
    width: 56,
    height: 56,
    name: { id: 'Btn', en: 'Btn' },
    defaultProps: {},
    pins: [
      { id: '1a', label: '1a', x: 10, y: 10, type: 'passive', exitDir: 'up' },
      { id: '2a', label: '2a', x: 46, y: 10, type: 'passive', exitDir: 'up' },
      { id: '1b', label: '1b', x: 10, y: 46, type: 'passive', exitDir: 'down' },
      { id: '2b', label: '2b', x: 46, y: 46, type: 'passive', exitDir: 'down' },
    ],
  });
  const diodeParts: PartInstance[] = [
    { id: 'uno1', type: 'arduino-uno', x: 36, y: 156, rotation: 0, props: {} },
    { id: 'btn1', type: 'pushbutton', x: 372, y: 264, rotation: 0, props: {} },
    { id: 'd1', type: 'diode', x: 360, y: 132, rotation: 0, props: { model: '1N4007', vf: 0.7 } },
    { id: 'r1', type: 'resistor', x: 468, y: 132, rotation: 0, props: { value: 220, unit: 'ohm' } },
    { id: 'led1', type: 'led', x: 576, y: 108, rotation: 0, props: { color: 'green' } },
  ];
  const diodeWires: Wire[] = [
    { id: 'w1', from: { partId: 'uno1', pinId: '2' }, to: { partId: 'btn1', pinId: '1a' }, color: '#0F6660' },
    { id: 'w2', from: { partId: 'btn1', pinId: '2b' }, to: { partId: 'uno1', pinId: 'GND.2' }, color: '#1F2937' },
    { id: 'w3', from: { partId: 'uno1', pinId: '8' }, to: { partId: 'd1', pinId: 'A' }, color: '#2563EB' },
    { id: 'w4', from: { partId: 'd1', pinId: 'C' }, to: { partId: 'r1', pinId: '1' }, color: '#D97706' },
    { id: 'w5', from: { partId: 'r1', pinId: '2' }, to: { partId: 'led1', pinId: 'A' }, color: '#16A34A' },
    { id: 'w6', from: { partId: 'led1', pinId: 'C' }, to: { partId: 'uno1', pinId: 'GND.1' }, color: '#1F2937' },
  ];
  const diodeSketch = `
    const int BTN_PIN = 2;
    const int LED_PIN = 8;
    void setup() { pinMode(BTN_PIN, INPUT_PULLUP); pinMode(LED_PIN, OUTPUT); }
    void loop() { digitalWrite(LED_PIN, digitalRead(BTN_PIN) == LOW); }
  `;
  const untouched = autoWireFromSketch(diodeSketch, diodeParts[0], diodeParts, diodeWires, m);
  assert.equal(untouched.addedParts, 0);
  assert.equal(untouched.addedWires, 0);
  assert.ok((untouched.skippedWiredPins ?? 0) >= 2);
  assert.ok(untouched.wires.some((w) => w.from.pinId === '8' && w.to.partId === 'd1' && w.to.pinId === 'A'));
  assert.ok(untouched.wires.some((w) => w.from.pinId === '2' && w.to.partId === 'btn1' && w.to.pinId === '1a'));

  // Adding a brand new LED on D9 preserves the existing Diode+LED on D8 and Button on D2 intact!
  const extendedSketch = `${diodeSketch}\nconst int LED2 = 9;\nvoid extra() { pinMode(LED2, OUTPUT); }`;
  const extended = autoWireFromSketch(extendedSketch, diodeParts[0], diodeParts, diodeWires, m);
  assert.equal(extended.addedParts, 2, 'Should only add 1 new resistor + 1 new LED for D9');
  assert.ok(extended.wires.some((w) => w.from.pinId === '8' && w.to.partId === 'd1' && w.to.pinId === 'A'), 'Diode wire on D8 must stay intact');
  assert.ok(extended.wires.some((w) => w.from.pinId === '2' && w.to.partId === 'btn1' && w.to.pinId === '1a'), 'Button wire on D2 must stay intact');
  assert.ok(extended.wires.some((w) => w.from.pinId === '9'), 'New D9 LED must be wired');
  // Verify 3-part Diode->Resistor->LED stack aligns dead-straight on X after autoTidyCircuit
  const d1 = extended.parts.find((p) => p.id === 'd1')!;
  const r1 = extended.parts.find((p) => p.id === 'r1')!;
  const led1 = extended.parts.find((p) => p.id === 'led1')!;
  assert.equal(d1.rotation, 270);
  assert.equal(r1.rotation, 270);
  assert.equal(getPinWorldPosition(d1, m.get('diode')!, m.get('diode')!.pins[1]).x, getPinWorldPosition(r1, m.get('resistor')!, m.get('resistor')!.pins[0]).x);
  assert.equal(getPinWorldPosition(r1, m.get('resistor')!, m.get('resistor')!.pins[1]).x, getPinWorldPosition(led1, m.get('led')!, m.get('led')!.pins[0]).x);
});

test('PassiveCircuitSolver computes analog AO and digital comparator OUT/DO for new sensors', () => {
  const m = new Map(testManifests);
  m.set('ir-obstacle', {
    type: 'ir-obstacle',
    category: 'sensor',
    width: 72,
    height: 84,
    name: { id: 'IR', en: 'IR' },
    defaultProps: { distanceCm: 20, thresholdCm: 10 },
    pins: [
      { id: 'VCC', label: 'VCC', x: 18, y: 80, type: 'power' },
      { id: 'GND', label: 'GND', x: 30, y: 80, type: 'gnd' },
      { id: 'OUT', label: 'OUT', x: 42, y: 80, type: 'digital' },
      { id: 'AO', label: 'AO', x: 54, y: 80, type: 'analog' },
    ],
  });
  m.set('soil-moisture', {
    type: 'soil-moisture',
    category: 'sensor',
    width: 72,
    height: 92,
    name: { id: 'Soil', en: 'Soil' },
    defaultProps: { moisturePct: 35, thresholdPct: 50 },
    pins: [
      { id: 'VCC', label: 'VCC', x: 18, y: 88, type: 'power' },
      { id: 'GND', label: 'GND', x: 30, y: 88, type: 'gnd' },
      { id: 'AO', label: 'AO', x: 42, y: 88, type: 'analog' },
      { id: 'DO', label: 'DO', x: 54, y: 88, type: 'digital' },
    ],
  });
  m.set('water-level', {
    type: 'water-level',
    category: 'sensor',
    width: 60,
    height: 92,
    name: { id: 'Water', en: 'Water' },
    defaultProps: { levelPct: 25 },
    pins: [
      { id: 'VCC', label: 'VCC', x: 18, y: 88, type: 'power' },
      { id: 'GND', label: 'GND', x: 30, y: 88, type: 'gnd' },
      { id: 'AO', label: 'S/AO', x: 42, y: 88, type: 'analog' },
    ],
  });
  m.set('rain-sensor', {
    type: 'rain-sensor',
    category: 'sensor',
    width: 84,
    height: 92,
    name: { id: 'Rain', en: 'Rain' },
    defaultProps: { rainPct: 0, thresholdPct: 40 },
    pins: [
      { id: 'VCC', label: 'VCC', x: 24, y: 88, type: 'power' },
      { id: 'GND', label: 'GND', x: 36, y: 88, type: 'gnd' },
      { id: 'AO', label: 'AO', x: 48, y: 88, type: 'analog' },
      { id: 'DO', label: 'DO', x: 60, y: 88, type: 'digital' },
    ],
  });

  const parts: PartInstance[] = [
    { id: 'uno1', type: 'arduino-uno', x: 0, y: 0, rotation: 0, props: {} },
    { id: 'ir1', type: 'ir-obstacle', x: 100, y: 0, rotation: 0, props: { distanceCm: 5, thresholdCm: 10 } },
    { id: 'soil1', type: 'soil-moisture', x: 200, y: 0, rotation: 0, props: { moisturePct: 20, thresholdPct: 50 } },
    { id: 'water1', type: 'water-level', x: 300, y: 0, rotation: 0, props: { levelPct: 50 } },
    { id: 'rain1', type: 'rain-sensor', x: 400, y: 0, rotation: 0, props: { rainPct: 75, thresholdPct: 40 } },
  ];
  const wires: Wire[] = [
    { id: 'w1', from: { partId: 'ir1', pinId: 'AO' }, to: { partId: 'uno1', pinId: 'A0' }, color: '#16A34A' },
    { id: 'w2', from: { partId: 'ir1', pinId: 'OUT' }, to: { partId: 'uno1', pinId: '2' }, color: '#2563EB' },
    { id: 'w3', from: { partId: 'soil1', pinId: 'AO' }, to: { partId: 'uno1', pinId: 'A1' }, color: '#16A34A' },
    { id: 'w4', from: { partId: 'soil1', pinId: 'DO' }, to: { partId: 'uno1', pinId: '3' }, color: '#2563EB' },
    { id: 'w5', from: { partId: 'water1', pinId: 'AO' }, to: { partId: 'uno1', pinId: 'A2' }, color: '#16A34A' },
    { id: 'w6', from: { partId: 'rain1', pinId: 'AO' }, to: { partId: 'uno1', pinId: 'A3' }, color: '#16A34A' },
    { id: 'w7', from: { partId: 'rain1', pinId: 'DO' }, to: { partId: 'uno1', pinId: '4' }, color: '#2563EB' },
  ];

  const solver = new PassiveCircuitSolver();
  const net1 = buildNetlist(parts, wires, m);
  const res1 = solver.solve(parts, m, net1, [], 0.016, false);
  const v = (partId: string, pinId: string) => res1.netVoltages.get(net1.pinToNet.get(`${partId}:${pinId}`)!) ?? -1;

  // IR obstacle: 5cm <= 10cm -> OUT=0V, AO = 0.2 + (3/28)*4.5 = ~0.682V
  assert.ok(Math.abs(v('ir1', 'OUT') - 0) < 0.05);
  assert.ok(Math.abs(v('ir1', 'AO') - (0.2 + (3 / 28) * 4.5)) < 0.05);

  // Soil moisture: 20% < 50% -> DO=5V, AO = 4.8 - 0.2*4.3 = 3.94V
  assert.ok(Math.abs(v('soil1', 'DO') - 5.0) < 0.05);
  assert.ok(Math.abs(v('soil1', 'AO') - 3.94) < 0.05);

  // Water level: 50% -> AO = 2.25V
  assert.ok(Math.abs(v('water1', 'AO') - 2.25) < 0.05);

  // Rain sensor: 75% >= 40% -> DO=0V, AO = 4.9 - 0.75*4.5 = 1.525V
  assert.ok(Math.abs(v('rain1', 'DO') - 0) < 0.05);
  assert.ok(Math.abs(v('rain1', 'AO') - 1.525) < 0.05);

  // Flip thresholds and re-solve
  parts[1].props = { distanceCm: 25, thresholdCm: 10 };
  parts[2].props = { moisturePct: 80, thresholdPct: 50 };
  parts[3].props = { levelPct: 100 };
  parts[4].props = { rainPct: 10, thresholdPct: 40 };
  const res2 = solver.solve(parts, m, net1, [], 0.016, false);
  const v2 = (partId: string, pinId: string) => res2.netVoltages.get(net1.pinToNet.get(`${partId}:${pinId}`)!) ?? -1;

  assert.ok(Math.abs(v2('ir1', 'OUT') - 5.0) < 0.05);
  assert.ok(Math.abs(v2('ir1', 'AO') - (0.2 + (23 / 28) * 4.5)) < 0.05);
  assert.ok(Math.abs(v2('soil1', 'DO') - 0) < 0.05);
  assert.ok(Math.abs(v2('soil1', 'AO') - 1.36) < 0.05);
  assert.ok(Math.abs(v2('water1', 'AO') - 4.5) < 0.05);
  assert.ok(Math.abs(v2('rain1', 'DO') - 5.0) < 0.05);
  assert.ok(Math.abs(v2('rain1', 'AO') - 4.45) < 0.05);
});

test('ContinuousServoDevice decodes PWM speed, direction, 1470-1530us deadband, and timeout', () => {
  const clockHz = 16_000_000;
  const cpu = new CPU(new Uint16Array(0x400));
  const servo = new ContinuousServoDevice(cpu, clockHz, 120);

  const sendPulse = (widthUs: number, frameMs = 20) => {
    const frameCycles = Math.round((frameMs * clockHz) / 1000);
    const pulseCycles = Math.round((widthUs * clockHz) / 1_000_000);
    const start = cpu.cycles;
    servo.onSignalChange(true);
    cpu.cycles = start + pulseCycles;
    servo.onSignalChange(false);
    cpu.cycles = start + frameCycles;
  };

  // 1000us -> full CCW (-120 RPM), negative cumulative angle
  sendPulse(1000);
  sendPulse(1000);
  const ccwState = servo.getState();
  assert.equal(ccwState.direction, 'ccw');
  assert.equal(ccwState.rpm, -120);
  assert.ok(ccwState.angleDeg < 0);

  // 1250us -> partial CCW (-120 < rpm < 0)
  sendPulse(1250);
  const partialCcw = servo.getState();
  assert.equal(partialCcw.direction, 'ccw');
  assert.ok(partialCcw.rpm < 0 && partialCcw.rpm > -120);

  // Deadband: 1500us & 1472us (Servo.write(90)) -> stop with zero drift
  sendPulse(1500);
  const stop1 = servo.getState();
  assert.equal(stop1.direction, 'stop');
  assert.equal(stop1.rpm, 0);
  const stoppedAngle = stop1.angleDeg;

  sendPulse(1472);
  sendPulse(1472);
  const stop2 = servo.getState();
  assert.equal(stop2.direction, 'stop');
  assert.equal(stop2.rpm, 0);
  assert.equal(stop2.angleDeg, stoppedAngle);

  // 2000us -> full CW (+120 RPM), positive angle delta
  sendPulse(2000);
  sendPulse(2000);
  const cwState = servo.getState();
  assert.equal(cwState.direction, 'cw');
  assert.equal(cwState.rpm, 120);
  assert.ok(cwState.angleDeg > stoppedAngle);

  // >100ms without PWM pulses -> automatic stop timeout
  cpu.cycles += Math.round(0.15 * clockHz);
  const timedOut = servo.getState();
  assert.equal(timedOut.direction, 'stop');
  assert.equal(timedOut.rpm, 0);
  assert.equal(timedOut.pulseUs, 0);
});

test('autoWireFromSketch wires IR obstacle, soil moisture, water level, rain sensor, servo-360, and keeps PIR distinct', () => {
  const m = new Map(testManifests);
  const unoPins: PartManifest['pins'] = [
    { id: '5V', label: '5V', x: 134, y: 182, type: 'power', exitDir: 'down', fixedVoltage: 5.0 },
    { id: 'GND.1', label: 'GND', x: 86, y: 14, type: 'gnd', exitDir: 'up', fixedVoltage: 0 },
    { id: 'GND.2', label: 'GND', x: 146, y: 182, type: 'gnd', exitDir: 'down', fixedVoltage: 0 },
    { id: 'GND.3', label: 'GND', x: 158, y: 182, type: 'gnd', exitDir: 'down', fixedVoltage: 0 },
  ];
  for (let pin = 2; pin <= 11; pin++) {
    unoPins.push({ id: String(pin), label: `D${pin}`, x: 236 - (pin - 2) * 12, y: 14, type: 'digital', exitDir: 'up' });
  }
  for (let a = 0; a <= 3; a++) {
    unoPins.push({ id: `A${a}`, label: `A${a}`, x: 200 + a * 12, y: 182, type: 'analog', exitDir: 'down' });
  }
  m.set('arduino-uno', {
    type: 'arduino-uno',
    category: 'mcu',
    width: 276,
    height: 196,
    name: { id: 'Arduino Uno', en: 'Arduino Uno' },
    defaultProps: {},
    pins: unoPins,
  });
  m.set('pir', {
    type: 'pir',
    category: 'sensor',
    width: 72,
    height: 72,
    name: { id: 'PIR', en: 'PIR' },
    defaultProps: {},
    pins: [
      { id: 'VCC', label: 'VCC', x: 24, y: 68, type: 'power' },
      { id: 'OUT', label: 'OUT', x: 36, y: 68, type: 'digital' },
      { id: 'GND', label: 'GND', x: 48, y: 68, type: 'gnd' },
    ],
  });
  m.set('ir-obstacle', {
    type: 'ir-obstacle',
    category: 'sensor',
    width: 72,
    height: 84,
    name: { id: 'IR', en: 'IR' },
    defaultProps: {},
    pins: [
      { id: 'VCC', label: 'VCC', x: 18, y: 80, type: 'power' },
      { id: 'GND', label: 'GND', x: 30, y: 80, type: 'gnd' },
      { id: 'OUT', label: 'OUT', x: 42, y: 80, type: 'digital' },
      { id: 'AO', label: 'AO', x: 54, y: 80, type: 'analog' },
    ],
  });
  m.set('soil-moisture', {
    type: 'soil-moisture',
    category: 'sensor',
    width: 72,
    height: 92,
    name: { id: 'Soil', en: 'Soil' },
    defaultProps: {},
    pins: [
      { id: 'VCC', label: 'VCC', x: 18, y: 88, type: 'power' },
      { id: 'GND', label: 'GND', x: 30, y: 88, type: 'gnd' },
      { id: 'AO', label: 'AO', x: 42, y: 88, type: 'analog' },
      { id: 'DO', label: 'DO', x: 54, y: 88, type: 'digital' },
    ],
  });
  m.set('water-level', {
    type: 'water-level',
    category: 'sensor',
    width: 60,
    height: 92,
    name: { id: 'Water', en: 'Water' },
    defaultProps: {},
    pins: [
      { id: 'VCC', label: 'VCC', x: 18, y: 88, type: 'power' },
      { id: 'GND', label: 'GND', x: 30, y: 88, type: 'gnd' },
      { id: 'AO', label: 'S/AO', x: 42, y: 88, type: 'analog' },
    ],
  });
  m.set('rain-sensor', {
    type: 'rain-sensor',
    category: 'sensor',
    width: 84,
    height: 92,
    name: { id: 'Rain', en: 'Rain' },
    defaultProps: {},
    pins: [
      { id: 'VCC', label: 'VCC', x: 24, y: 88, type: 'power' },
      { id: 'GND', label: 'GND', x: 36, y: 88, type: 'gnd' },
      { id: 'AO', label: 'AO', x: 48, y: 88, type: 'analog' },
      { id: 'DO', label: 'DO', x: 60, y: 88, type: 'digital' },
    ],
  });
  m.set('servo-360', {
    type: 'servo-360',
    category: 'motor',
    width: 96,
    height: 76,
    name: { id: 'Servo 360', en: 'Servo 360' },
    defaultProps: { maxRpm: 120 },
    pins: [
      { id: 'GND', label: 'GND', x: 24, y: 72, type: 'gnd' },
      { id: 'VCC', label: 'VCC', x: 36, y: 72, type: 'power' },
      { id: 'SIG', label: 'SIG', x: 48, y: 72, type: 'digital' },
    ],
  });

  const uno: PartInstance = { id: 'uno1', type: 'arduino-uno', x: 36, y: 156, rotation: 0, props: {} };
  const sketch = `
    #include <Servo.h>
    Servo wheel360;
    const int IR_AO = A0;
    const int IR_OUT = 2;
    const int SOIL_AO = A1;
    const int SOIL_DO = 3;
    const int WATER_LEVEL_PIN = A2;
    const int RAIN_AO = A3;
    const int RAIN_DO = 4;
    const int PIR_PIN = 5;
    void setup() {
      wheel360.attach(9);
      pinMode(IR_OUT, INPUT);
      pinMode(SOIL_DO, INPUT);
      pinMode(RAIN_DO, INPUT);
      pinMode(PIR_PIN, INPUT);
    }
    void loop() {
      analogRead(IR_AO);
      digitalRead(IR_OUT);
      analogRead(SOIL_AO);
      digitalRead(SOIL_DO);
      analogRead(WATER_LEVEL_PIN);
      analogRead(RAIN_AO);
      digitalRead(RAIN_DO);
      digitalRead(PIR_PIN);
      wheel360.write(180);
    }
  `;

  const res = autoWireFromSketch(sketch, uno, [uno], [], m);
  assert.equal(res.parts.filter((p) => p.type === 'ir-obstacle').length, 1);
  assert.equal(res.parts.filter((p) => p.type === 'soil-moisture').length, 1);
  assert.equal(res.parts.filter((p) => p.type === 'water-level').length, 1);
  assert.equal(res.parts.filter((p) => p.type === 'rain-sensor').length, 1);
  assert.equal(res.parts.filter((p) => p.type === 'servo-360').length, 1);
  assert.equal(res.parts.filter((p) => p.type === 'pir').length, 1);
});

function buildCatalogTestManifests(): Map<string, PartManifest> {
  const m = new Map(testManifests);
  const unoPins: PartManifest['pins'] = [
    { id: 'VIN', label: 'VIN', x: 88, y: 182, type: 'power', exitDir: 'down' },
    { id: '5V', label: '5V', x: 134, y: 182, type: 'power', exitDir: 'down', fixedVoltage: 5.0 },
    { id: '3.3V', label: '3.3V', x: 112, y: 182, type: 'power', exitDir: 'down', fixedVoltage: 3.3 },
    { id: 'GND.1', label: 'GND', x: 86, y: 14, type: 'gnd', exitDir: 'up', fixedVoltage: 0 },
    { id: 'GND.2', label: 'GND', x: 146, y: 182, type: 'gnd', exitDir: 'down', fixedVoltage: 0 },
    { id: 'GND.3', label: 'GND', x: 158, y: 182, type: 'gnd', exitDir: 'down', fixedVoltage: 0 },
  ];
  for (let pin = 0; pin <= 13; pin++) {
    unoPins.push({ id: String(pin), label: `D${pin}`, x: 250 - pin * 12, y: 14, type: 'digital', exitDir: 'up' });
  }
  for (let a = 0; a <= 5; a++) {
    unoPins.push({
      id: `A${a}`,
      label: `A${a}`,
      x: 200 + a * 12,
      y: 182,
      type: a >= 4 ? 'i2c' : 'analog',
      exitDir: 'down',
    });
  }
  m.set('arduino-uno', {
    type: 'arduino-uno',
    category: 'mcu',
    width: 276,
    height: 196,
    name: { id: 'Arduino Uno', en: 'Arduino Uno' },
    defaultProps: {},
    pins: unoPins,
  });

  const add = (
    type: string,
    category: PartManifest['category'],
    pinDefs: Array<[string, PartManifest['pins'][number]['type']]>,
    defaultProps: Record<string, unknown> = {}
  ) => {
    m.set(type, {
      type,
      category,
      width: 80,
      height: 80,
      name: { id: type, en: type },
      defaultProps,
      pins: pinDefs.map(([id, pType], idx) => ({
        id,
        label: id,
        x: 10 + idx * 10,
        y: 72,
        type: pType,
        exitDir: 'down' as const,
      })),
    });
  };

  add('potentiometer', 'input', [['GND', 'gnd'], ['SIG', 'analog'], ['VCC', 'power']], { value: 10, unit: 'kohm', position: 0.5 });
  add('pushbutton', 'input', [['1a', 'passive'], ['2a', 'passive'], ['1b', 'passive'], ['2b', 'passive']]);
  add('keypad-4x4', 'input', [
    ['R1', 'digital'], ['R2', 'digital'], ['R3', 'digital'], ['R4', 'digital'],
    ['C1', 'digital'], ['C2', 'digital'], ['C3', 'digital'], ['C4', 'digital'],
  ]);
  add('hc-sr04', 'sensor', [['VCC', 'power'], ['TRIG', 'digital'], ['ECHO', 'digital'], ['GND', 'gnd']]);
  add('dht22', 'sensor', [['VCC', 'power'], ['DATA', 'digital'], ['GND', 'gnd']], { model: 'DHT22' });
  add('pir', 'sensor', [['VCC', 'power'], ['OUT', 'digital'], ['GND', 'gnd']]);
  add('ldr', 'sensor', [['1', 'passive'], ['2', 'passive']]);
  add('lm35', 'sensor', [['VCC', 'power'], ['OUT', 'analog'], ['GND', 'gnd']]);
  add('mq2', 'sensor', [['VCC', 'power'], ['GND', 'gnd'], ['DOUT', 'digital'], ['AOUT', 'analog']]);
  add('ir-obstacle', 'sensor', [['VCC', 'power'], ['GND', 'gnd'], ['OUT', 'digital'], ['AO', 'analog']]);
  add('soil-moisture', 'sensor', [['VCC', 'power'], ['GND', 'gnd'], ['AO', 'analog'], ['DO', 'digital']]);
  add('water-level', 'sensor', [['VCC', 'power'], ['GND', 'gnd'], ['AO', 'analog']]);
  add('rain-sensor', 'sensor', [['VCC', 'power'], ['GND', 'gnd'], ['AO', 'analog'], ['DO', 'digital']]);
  add('lcd-1602-i2c', 'display', [['GND', 'gnd'], ['VCC', 'power'], ['SDA', 'i2c'], ['SCL', 'i2c']], { i2cAddress: 0x27 });
  add('oled-ssd1306', 'display', [['GND', 'gnd'], ['VCC', 'power'], ['SCL', 'i2c'], ['SDA', 'i2c']], { i2cAddress: 0x3c });
  add('seven-seg', 'display', [
    ['g', 'digital'], ['f', 'digital'], ['COM', 'power'], ['a', 'digital'],
    ['b', 'digital'], ['e', 'digital'], ['d', 'digital'], ['c', 'digital'], ['dp', 'digital'],
  ], { common: 'cathode' });
  add('rgb-led', 'output', [['R', 'digital'], ['COM', 'gnd'], ['G', 'digital'], ['B', 'digital']], { common: 'cathode' });
  add('buzzer', 'output', [['+', 'digital'], ['-', 'gnd']]);
  add('relay', 'output', [['VCC', 'power'], ['GND', 'gnd'], ['IN', 'digital'], ['NO', 'passive'], ['COM', 'passive'], ['NC', 'passive']]);
  add('servo', 'motor', [['GND', 'gnd'], ['VCC', 'power'], ['SIG', 'digital']]);
  add('servo-360', 'motor', [['GND', 'gnd'], ['VCC', 'power'], ['SIG', 'digital']]);
  add('dc-motor', 'motor', [['+', 'passive'], ['-', 'passive']]);
  add('ds3231-rtc', 'sensor', [['GND', 'gnd'], ['VCC', 'power'], ['SDA', 'i2c'], ['SCL', 'i2c']]);
  add('mpu6050', 'sensor', [['VCC', 'power'], ['GND', 'gnd'], ['SCL', 'i2c'], ['SDA', 'i2c']]);
  add('max7219', 'display', [['VCC', 'power'], ['GND', 'gnd'], ['DIN', 'digital'], ['CS', 'digital'], ['CLK', 'digital']]);
  add('neopixel-strip', 'output', [['VCC', 'power'], ['DIN', 'digital'], ['GND', 'gnd']]);
  add('rfid-rc522', 'sensor', [
    ['SDA', 'digital'], ['SCK', 'digital'], ['MOSI', 'digital'], ['MISO', 'digital'],
    ['GND', 'gnd'], ['RST', 'digital'], ['3.3V', 'power'],
  ]);
  add('stepper', 'motor', [['IN1', 'digital'], ['IN2', 'digital'], ['IN3', 'digital'], ['IN4', 'digital']], { stepsPerRev: 2048 });
  add('gps-neo6m', 'sensor', [['VCC', 'power'], ['RX', 'digital'], ['TX', 'digital'], ['GND', 'gnd']]);
  add('hc-05', 'sensor', [['VCC', 'power'], ['GND', 'gnd'], ['TXD', 'digital'], ['RXD', 'digital']]);
  add('l298n', 'motor', [
    ['OUT1', 'passive'], ['OUT2', 'passive'], ['OUT3', 'passive'], ['OUT4', 'passive'],
    ['12V', 'power'], ['GND', 'gnd'], ['5V', 'power'],
    ['ENA', 'digital'], ['IN1', 'digital'], ['IN2', 'digital'], ['IN3', 'digital'], ['IN4', 'digital'], ['ENB', 'digital'],
  ]);
  add('buck-lm2596', 'power', [['IN+', 'power'], ['IN-', 'gnd'], ['OUT+', 'power'], ['OUT-', 'gnd']], { targetVoltage: 5.0 });
  add('boost-mt3608', 'power', [['IN+', 'power'], ['IN-', 'gnd'], ['OUT+', 'power'], ['OUT-', 'gnd']], { targetVoltage: 12.0 });
  add('battery-18650', 'power', [['+', 'power'], ['-', 'gnd']], { cells: 1, voltage: 3.7 });
  add('battery-lipo-3s', 'power', [['+', 'power'], ['-', 'gnd']], { voltage: 11.1 });
  add('breadboard-half', 'breadboard', [['tp1', 'power'], ['tn1', 'gnd'], ['a1', 'passive'], ['e1', 'passive']]);
  return m;
}

test('autoWireFromSketch detects all 7 analog sensors + potentiometer fallback with generic pin names', () => {
  const m = buildCatalogTestManifests();
  const uno: PartInstance = { id: 'uno1', type: 'arduino-uno', x: 48, y: 156, rotation: 0, props: {} };

  const cases: Array<{ label: string; expectedType: string; expectedPin: string; extraParts?: string }> = [
    { label: 'Water Level Tangki', expectedType: 'water-level', expectedPin: 'AO' },
    { label: 'Kelembaban Tanah', expectedType: 'soil-moisture', expectedPin: 'AO' },
    { label: 'Sensor Hujan', expectedType: 'rain-sensor', expectedPin: 'AO' },
    { label: 'IR Obstacle Halangan', expectedType: 'ir-obstacle', expectedPin: 'AO' },
    { label: 'Suhu LM35 (C)', expectedType: 'lm35', expectedPin: 'OUT' },
    { label: 'Cahaya LDR Lux', expectedType: 'ldr', expectedPin: '2', extraParts: 'resistor' },
    { label: 'Gas Asap MQ2', expectedType: 'mq2', expectedPin: 'AOUT' },
    { label: 'Nilai Analog', expectedType: 'potentiometer', expectedPin: 'SIG' },
  ];

  for (const c of cases) {
    const sketch = `
      const int SENSOR_PIN = A0;
      void setup() { Serial.begin(9600); }
      void loop() {
        int val = analogRead(SENSOR_PIN);
        Serial.print("${c.label}: ");
        Serial.println(val);
      }
    `;
    const res = autoWireFromSketch(sketch, uno, [uno], [], m);
    const part = res.parts.find((p) => p.type === c.expectedType);
    assert.ok(part, `Expected ${c.expectedType} for "${c.label}"`);
    assert.ok(
      res.wires.some((w) => w.from.pinId === 'A0' && w.to.partId === part!.id && w.to.pinId === c.expectedPin),
      `Expected A0 wired to ${c.expectedType}:${c.expectedPin}`
    );
    if (c.extraParts) {
      assert.ok(res.parts.some((p) => p.type === c.extraParts), `Expected ${c.extraParts} for ${c.expectedType}`);
    }
  }

  // Multi-sensor local context disambiguation + DHT22 anti-false-positive guard for POT_PIN
  const multiSketch = `
    #include <DHT.h>
    DHT dht(2, DHT22);
    const int SENSOR_1 = A0; // ketinggian air tangki
    const int SENSOR_2 = A1; // sensor cahaya
    const int POT_PIN = A2;
    void setup() { Serial.begin(9600); }
    void loop() {
      // Kelembaban udara dan suhu dari DHT22
      int a = analogRead(SENSOR_1);
      int b = analogRead(SENSOR_2);
      int c = analogRead(POT_PIN);
    }
  `;
  const multiRes = autoWireFromSketch(multiSketch, uno, [uno], [], m);
  assert.equal(multiRes.parts.filter((p) => p.type === 'water-level').length, 1);
  assert.equal(multiRes.parts.filter((p) => p.type === 'ldr').length, 1);
  assert.equal(multiRes.parts.filter((p) => p.type === 'potentiometer').length, 1);
  assert.equal(multiRes.parts.filter((p) => p.type === 'lm35').length, 0);
});

test('autoWireFromSketch detects digital inputs, HC-SR04 pulseIn, shared AO+DO modules, and keypad with generic pins', () => {
  const m = buildCatalogTestManifests();
  const uno: PartInstance = { id: 'uno1', type: 'arduino-uno', x: 48, y: 156, rotation: 0, props: {} };

  // HC-SR04 with generic OUT_PIN/IN_PIN + pulseIn
  const ultraSketch = `
    const int OUT_PIN = 7;
    const int IN_PIN = 8;
    void setup() { pinMode(OUT_PIN, OUTPUT); pinMode(IN_PIN, INPUT); }
    void loop() {
      digitalWrite(OUT_PIN, HIGH); delayMicroseconds(10); digitalWrite(OUT_PIN, LOW);
      long dur = pulseIn(IN_PIN, HIGH);
    }
  `;
  const ultraRes = autoWireFromSketch(ultraSketch, uno, [uno], [], m);
  const sr04 = ultraRes.parts.find((p) => p.type === 'hc-sr04');
  assert.ok(sr04, 'Expected hc-sr04 from generic pulseIn');
  assert.ok(ultraRes.wires.some((w) => w.from.pinId === '7' && w.to.partId === sr04!.id && w.to.pinId === 'TRIG'));
  assert.ok(ultraRes.wires.some((w) => w.from.pinId === '8' && w.to.partId === sr04!.id && w.to.pinId === 'ECHO'));

  // Shared 1-instance AO+DO/OUT + PIR + fallback pushbutton + Keypad assignment-style
  const sharedSketch = `
    #include <Keypad.h>
    byte R_PINS[4] = {2, 3, 4, 5};
    byte C_PINS[4] = {6, 7, 8, 9};
    Keypad kp = Keypad(makeKeymap(keys), R_PINS, C_PINS, 4, 4);
    const int S1_A = A0; // sensor IR halangan
    const int S1_D = 10; // sensor IR halangan
    const int S2_A = A1; // kelembaban tanah
    const int S2_D = 11; // kelembaban tanah
    const int S3_A = A2; // sensor hujan
    const int S3_D = 12; // sensor hujan
    const int S4_A = A3; // sensor gas mq2
    const int S4_D = 13; // sensor gas mq2
    void setup() {
      pinMode(S1_D, INPUT_PULLUP);
      pinMode(S2_D, INPUT);
      pinMode(S3_D, INPUT);
      pinMode(S4_D, INPUT_PULLUP);
    }
    void loop() {
      analogRead(S1_A); digitalRead(S1_D);
      analogRead(S2_A); digitalRead(S2_D);
      analogRead(S3_A); digitalRead(S3_D);
      analogRead(S4_A); digitalRead(S4_D);
    }
  `;
  const sharedRes = autoWireFromSketch(sharedSketch, uno, [uno], [], m);
  assert.equal(sharedRes.parts.filter((p) => p.type === 'keypad-4x4').length, 1);
  assert.equal(sharedRes.parts.filter((p) => p.type === 'ir-obstacle').length, 1);
  assert.equal(sharedRes.parts.filter((p) => p.type === 'soil-moisture').length, 1);
  assert.equal(sharedRes.parts.filter((p) => p.type === 'rain-sensor').length, 1);
  assert.equal(sharedRes.parts.filter((p) => p.type === 'mq2').length, 1);

  // PIR vs generic pushbutton fallback
  const pirRes = autoWireFromSketch(
    `const int IN_PIN = 2; // sensor gerak PIR\nvoid setup() { pinMode(IN_PIN, INPUT_PULLUP); }`,
    uno,
    [uno],
    [],
    m
  );
  assert.equal(pirRes.parts.filter((p) => p.type === 'pir').length, 1);

  const btnRes = autoWireFromSketch(
    `const int IN_PIN = 2;\nvoid setup() { pinMode(IN_PIN, INPUT_PULLUP); }`,
    uno,
    [uno],
    [],
    m
  );
  assert.equal(btnRes.parts.filter((p) => p.type === 'pushbutton').length, 1);
});

test('autoWireFromSketch detects actuators, displays, and drivers with generic pin names', () => {
  const m = buildCatalogTestManifests();
  const uno: PartInstance = { id: 'uno1', type: 'arduino-uno', x: 48, y: 156, rotation: 0, props: {} };

  // servo vs servo-360 with generic SERVO_PIN
  const s360Res = autoWireFromSketch(
    `#include <Servo.h>\nServo s;\nconst int SERVO_PIN = 9; // servo continuous roda\nvoid setup() { s.attach(SERVO_PIN); }`,
    uno,
    [uno],
    [],
    m
  );
  assert.equal(s360Res.parts.filter((p) => p.type === 'servo-360').length, 1);

  const s180Res = autoWireFromSketch(
    `#include <Servo.h>\nServo s;\nconst int SERVO_PIN = 9;\nvoid setup() { s.attach(SERVO_PIN); }`,
    uno,
    [uno],
    [],
    m
  );
  assert.equal(s180Res.parts.filter((p) => p.type === 'servo').length, 1);

  // buzzer (tone & generic alarm), relay (pompa), single dc-motor (kipas), default led + resistor
  const toneRes = autoWireFromSketch(
    `const int OUT_PIN = 8;\nvoid setup() { tone(OUT_PIN, 1000); noTone(OUT_PIN); }`,
    uno,
    [uno],
    [],
    m
  );
  assert.equal(toneRes.parts.filter((p) => p.type === 'buzzer').length, 1);

  const alarmRes = autoWireFromSketch(
    `const int OUT_PIN = 8; // alarm beep\nvoid setup() { pinMode(OUT_PIN, OUTPUT); }`,
    uno,
    [uno],
    [],
    m
  );
  assert.equal(alarmRes.parts.filter((p) => p.type === 'buzzer').length, 1);

  const relayRes = autoWireFromSketch(
    `const int OUT_PIN = 6; // pompa air solenoid\nvoid setup() { pinMode(OUT_PIN, OUTPUT); }`,
    uno,
    [uno],
    [],
    m
  );
  assert.equal(relayRes.parts.filter((p) => p.type === 'relay').length, 1);

  const fanRes = autoWireFromSketch(
    `const int OUT_PIN = 5; // kipas DC\nvoid setup() { analogWrite(OUT_PIN, 200); }`,
    uno,
    [uno],
    [],
    m
  );
  assert.equal(fanRes.parts.filter((p) => p.type === 'dc-motor').length, 1);

  const ledRes = autoWireFromSketch(
    `const int OUT_PIN = 13;\nvoid setup() { pinMode(OUT_PIN, OUTPUT); }`,
    uno,
    [uno],
    [],
    m
  );
  assert.equal(ledRes.parts.filter((p) => p.type === 'led').length, 1);
  assert.equal(ledRes.parts.filter((p) => p.type === 'resistor').length, 1);

  // RGB LED with 3 generic PWM pins
  const rgbRes = autoWireFromSketch(
    `// Kontrol warna RGB\nconst int OUT_1 = 3;\nconst int OUT_2 = 5;\nconst int OUT_3 = 6;\nvoid setup() { analogWrite(OUT_1, 255); analogWrite(OUT_2, 128); analogWrite(OUT_3, 0); }`,
    uno,
    [uno],
    [],
    m
  );
  assert.equal(rgbRes.parts.filter((p) => p.type === 'rgb-led').length, 1);

  // 7-Segment with 7 generic pins
  const segRes = autoWireFromSketch(
    `// Display 7seg counter\nconst int PINS[] = {2, 3, 4, 5, 6, 7, 8};\nvoid setup() { for (int i=0;i<7;i++) pinMode(PINS[i], OUTPUT); }`,
    uno,
    [uno],
    [],
    m
  );
  assert.equal(segRes.parts.filter((p) => p.type === 'seven-seg').length, 1);

  // L298N + DC Motor with generic pins + h-bridge context (verify 12V & GND wired)
  const l298nRes = autoWireFromSketch(
    `// Driver H-Bridge L298N\nconst int OUT_1 = 9;\nconst int OUT_2 = 7;\nconst int OUT_3 = 8;\nvoid setup() { analogWrite(OUT_1, 180); pinMode(OUT_2, OUTPUT); pinMode(OUT_3, OUTPUT); }`,
    uno,
    [uno],
    [],
    m
  );
  const drv = l298nRes.parts.find((p) => p.type === 'l298n');
  assert.ok(drv, 'Expected l298n from generic pins + context');
  assert.equal(l298nRes.parts.filter((p) => p.type === 'dc-motor').length, 1);
  assert.ok(l298nRes.wires.some((w) => (w.to.partId === drv!.id && w.to.pinId === '12V') || (w.from.partId === drv!.id && w.from.pinId === '12V')));
  assert.ok(l298nRes.wires.some((w) => (w.to.partId === drv!.id && w.to.pinId === 'GND') || (w.from.partId === drv!.id && w.from.pinId === 'GND')));
});

test('autoWireFromSketch detects all protocol modules and explicit power/breadboard modules only when mentioned', () => {
  const m = buildCatalogTestManifests();
  const uno: PartInstance = { id: 'uno1', type: 'arduino-uno', x: 48, y: 156, rotation: 0, props: {} };

  const protoSketch = `
    #include <Wire.h>
    #include <LiquidCrystal_I2C.h>
    #include <Adafruit_SSD1306.h>
    #include <RTClib.h>
    #include <MFRC522.h>
    #include <LedControl.h>
    #include <Adafruit_NeoPixel.h>
    #include <Stepper.h>
    #include <SoftwareSerial.h>
    LiquidCrystal_I2C lcd = LiquidCrystal_I2C(0x27, 16, 2);
    Adafruit_SSD1306 oled(128, 64, &Wire, -1);
    RTC_DS3231 rtc;
    MFRC522 rfid(10, 9);
    LedControl lc = LedControl(A2, A3, 8, 1);
    Adafruit_NeoPixel strip(8, 6, NEO_GRB);
    Stepper stp(2048, 2, 3, 4, 5);
    SoftwareSerial gpsSerial(A0, A1); // GPS NEO-6M NMEA
    void setup() {
      Wire.beginTransmission(0x68); Wire.write(0x6B); Wire.endTransmission(); // MPU6050
    }
  `;
  const protoRes = autoWireFromSketch(protoSketch, uno, [uno], [], m);
  for (const t of [
    'lcd-1602-i2c',
    'oled-ssd1306',
    'ds3231-rtc',
    'mpu6050',
    'rfid-rc522',
    'max7219',
    'neopixel-strip',
    'stepper',
    'gps-neo6m',
  ]) {
    assert.equal(protoRes.parts.filter((p) => p.type === t).length, 1, `Expected 1 ${t}`);
  }
  // Power/breadboard must NOT spawn when unmentioned
  for (const pt of ['battery-18650', 'battery-lipo-3s', 'buck-lm2596', 'boost-mt3608', 'breadboard-half']) {
    assert.equal(protoRes.parts.filter((p) => p.type === pt).length, 0, `${pt} must not spawn unmentioned`);
  }

  // Bluetooth HC-05 + explicit power & breadboard
  const pwrSketch = `
    // Gunakan breadboard, baterai 18650 2S, dan step-down buck LM2596
    #include <SoftwareSerial.h>
    SoftwareSerial bt = SoftwareSerial(4, 3);
    void setup() { bt.begin(9600); }
  `;
  const pwrRes = autoWireFromSketch(pwrSketch, uno, [uno], [], m);
  assert.equal(pwrRes.parts.filter((p) => p.type === 'hc-05').length, 1);
  assert.equal(pwrRes.parts.filter((p) => p.type === 'battery-18650').length, 1);
  assert.equal(pwrRes.parts.filter((p) => p.type === 'buck-lm2596').length, 1);
  assert.equal(pwrRes.parts.filter((p) => p.type === 'breadboard-half').length, 1);

  // LiPo 3S + Boost MT3608 + L298N
  const boostSketch = `
    // Baterai LiPo 3S + boost MT3608 untuk L298N
    const int OUT_1 = 5;
    const int OUT_2 = 6;
    void setup() { pinMode(OUT_1, OUTPUT); pinMode(OUT_2, OUTPUT); }
  `;
  const boostRes = autoWireFromSketch(boostSketch, uno, [uno], [], m);
  assert.equal(boostRes.parts.filter((p) => p.type === 'battery-lipo-3s').length, 1);
  assert.equal(boostRes.parts.filter((p) => p.type === 'boost-mt3608').length, 1);
  assert.equal(boostRes.parts.filter((p) => p.type === 'l298n').length, 1);
});

test('autoWireFromSketch regression: multi-sensor AO/DO, analogRead(0)->A0, INPUT_PULLUP, SoftwareSerial, MD_MAX72XX', () => {
  const m = new Map(testManifests);
  const unoPins: PartManifest['pins'] = [
    { id: '5V', label: '5V', x: 134, y: 182, type: 'power', exitDir: 'down', fixedVoltage: 5.0 },
    { id: 'GND.1', label: 'GND', x: 86, y: 14, type: 'gnd', exitDir: 'up', fixedVoltage: 0 },
    { id: 'GND.2', label: 'GND', x: 146, y: 182, type: 'gnd', exitDir: 'down', fixedVoltage: 0 },
  ];
  for (let pin = 2; pin <= 13; pin++) {
    unoPins.push({ id: String(pin), label: `D${pin}`, x: 236 - (pin - 2) * 12, y: 14, type: 'digital', exitDir: 'up' });
  }
  for (let a = 0; a <= 5; a++) {
    unoPins.push({ id: `A${a}`, label: `A${a}`, x: 200 + a * 12, y: 182, type: 'analog', exitDir: 'down' });
  }
  m.set('arduino-uno', {
    type: 'arduino-uno',
    category: 'mcu',
    width: 276,
    height: 196,
    name: { id: 'Arduino Uno', en: 'Arduino Uno' },
    defaultProps: {},
    pins: unoPins,
  });
  m.set('ir-obstacle', {
    type: 'ir-obstacle',
    category: 'sensor',
    width: 72,
    height: 84,
    name: { id: 'IR', en: 'IR' },
    defaultProps: {},
    pins: [
      { id: 'VCC', label: 'VCC', x: 18, y: 80, type: 'power' },
      { id: 'GND', label: 'GND', x: 30, y: 80, type: 'gnd' },
      { id: 'OUT', label: 'OUT', x: 42, y: 80, type: 'digital' },
      { id: 'AO', label: 'AO', x: 54, y: 80, type: 'analog' },
    ],
  });
  m.set('max7219', {
    type: 'max7219',
    category: 'display',
    width: 112,
    height: 112,
    name: { id: 'MAX7219', en: 'MAX7219' },
    defaultProps: {},
    pins: [
      { id: 'VCC', label: 'VCC', x: 8, y: 20, type: 'power' },
      { id: 'GND', label: 'GND', x: 8, y: 32, type: 'gnd' },
      { id: 'DIN', label: 'DIN', x: 8, y: 44, type: 'digital' },
      { id: 'CS', label: 'CS', x: 8, y: 56, type: 'digital' },
      { id: 'CLK', label: 'CLK', x: 8, y: 68, type: 'digital' },
    ],
  });
  m.set('gps-neo6m', {
    type: 'gps-neo6m',
    category: 'sensor',
    width: 80,
    height: 60,
    name: { id: 'GPS', en: 'GPS' },
    defaultProps: {},
    pins: [
      { id: 'VCC', label: 'VCC', x: 20, y: 56, type: 'power' },
      { id: 'GND', label: 'GND', x: 32, y: 56, type: 'gnd' },
      { id: 'TX', label: 'TX', x: 44, y: 56, type: 'uart' },
      { id: 'RX', label: 'RX', x: 56, y: 56, type: 'uart' },
    ],
  });
  m.set('hc-05', {
    type: 'hc-05',
    category: 'sensor',
    width: 80,
    height: 60,
    name: { id: 'BT', en: 'BT' },
    defaultProps: {},
    pins: [
      { id: 'VCC', label: 'VCC', x: 20, y: 56, type: 'power' },
      { id: 'GND', label: 'GND', x: 32, y: 56, type: 'gnd' },
      { id: 'TXD', label: 'TXD', x: 44, y: 56, type: 'uart' },
      { id: 'RXD', label: 'RXD', x: 56, y: 56, type: 'uart' },
    ],
  });
  m.set('potentiometer', {
    type: 'potentiometer',
    category: 'input',
    width: 48,
    height: 48,
    name: { id: 'Pot', en: 'Pot' },
    defaultProps: {},
    pins: [
      { id: 'VCC', label: 'VCC', x: 10, y: 40, type: 'power' },
      { id: 'SIG', label: 'SIG', x: 24, y: 40, type: 'analog' },
      { id: 'GND', label: 'GND', x: 38, y: 40, type: 'gnd' },
    ],
  });
  m.set('pushbutton', {
    type: 'pushbutton',
    category: 'input',
    width: 36,
    height: 36,
    name: { id: 'Btn', en: 'Btn' },
    defaultProps: {},
    pins: [
      { id: '1a', label: '1a', x: 8, y: 8, type: 'passive' },
      { id: '2a', label: '2a', x: 28, y: 8, type: 'passive' },
    ],
  });
  const uno: PartInstance = { id: 'mcu1', type: 'arduino-uno', x: 48, y: 156, rotation: 0, props: {} };

  // Two IR sensors (2x AO + 1x DO -> 2 parts, not 1 double-wired part)
  const multiIr = `
    const int ir_left = A0;
    const int ir_right = A1;
    const int ir_dig = 2;
    void setup() { pinMode(ir_dig, INPUT); }
    void loop() { int a = analogRead(ir_left); int b = analogRead(ir_right); int c = digitalRead(ir_dig); }
  `;
  const multiIrRes = autoWireFromSketch(multiIr, uno, [uno], [], m);
  assert.equal(multiIrRes.parts.filter((p) => p.type === 'ir-obstacle').length, 2);

  // analogRead(0) maps to A0, not D0
  const analogZero = `
    void loop() { int v = analogRead(0); }
  `;
  const azRes = autoWireFromSketch(analogZero, uno, [uno], [], m);
  assert.ok(
    azRes.wires.some((w) => (w.from.partId === 'mcu1' && w.from.pinId === 'A0') || (w.to.partId === 'mcu1' && w.to.pinId === 'A0')),
    'Expected analogRead(0) to wire A0'
  );

  // INPUT_PULLUP pin does not inherit global sensor type
  const pullupSketch = `
    const int irSensor = 2;
    const int modePin = 3;
    void setup() {
      pinMode(irSensor, INPUT);
      pinMode(modePin, INPUT_PULLUP);
    }
    void loop() {
      digitalRead(irSensor);
      digitalRead(modePin);
    }
  `;
  const puRes = autoWireFromSketch(pullupSketch, uno, [uno], [], m);
  assert.equal(puRes.parts.filter((p) => p.type === 'ir-obstacle').length, 1);
  assert.equal(puRes.parts.filter((p) => p.type === 'pushbutton').length, 1);

  // SoftwareSerial varName disambiguation (GPS + BT together)
  const dualUart = `
    #include <SoftwareSerial.h>
    SoftwareSerial gpsSerial(2, 3);
    SoftwareSerial btSerial(4, 5);
    void setup() { gpsSerial.begin(9600); btSerial.begin(9600); }
  `;
  const duRes = autoWireFromSketch(dualUart, uno, [uno], [], m);
  assert.equal(duRes.parts.filter((p) => p.type === 'gps-neo6m').length, 1);
  assert.equal(duRes.parts.filter((p) => p.type === 'hc-05').length, 1);

  // MD_MAX72XX 5-arg software SPI
  const swMax = `
    #include <MD_MAX72XX.h>
    MD_MAX72XX mx = MD_MAX72XX(MD_MAX72XX::FC16_HW, 6, 7, 8, 1);
    void setup() { mx.begin(); }
  `;
  const mxRes = autoWireFromSketch(swMax, uno, [uno], [], m);
  const mxPart = mxRes.parts.find((p) => p.type === 'max7219');
  assert.ok(mxPart);
  assert.ok(mxRes.wires.some((w) => (w.from.pinId === '6' && w.to.pinId === 'DIN') || (w.to.pinId === '6' && w.from.pinId === 'DIN')));
  assert.ok(mxRes.wires.some((w) => (w.from.pinId === '7' && w.to.pinId === 'CLK') || (w.to.pinId === '7' && w.from.pinId === 'CLK')));
  assert.ok(mxRes.wires.some((w) => (w.from.pinId === '8' && w.to.pinId === 'CS') || (w.to.pinId === '8' && w.from.pinId === 'CS')));
});

test('I2CBusRouter.syncDevices preserves activeDevice when retained and clears when removed', () => {
  const cpu = new CPU(new Uint16Array(1024));
  const twi = new AVRTWI(cpu, twiConfig, 16_000_000);
  const bus = new I2CBusRouter(twi);
  const writes: number[] = [];
  const dev: I2CDevice = {
    address: 0x27,
    connect: () => true,
    writeByte: (v) => {
      writes.push(v);
      return true;
    },
    readByte: () => 0,
    stop: () => {},
  };
  bus.syncDevices([dev]);
  bus.connectToSlave(0x27, true);
  bus.syncDevices([dev]);
  bus.writeByte(0x42);
  assert.deepEqual(writes, [0x42]);

  bus.syncDevices([]);
  bus.writeByte(0x99);
  assert.deepEqual(writes, [0x42]);
});

test('Passive VIN pin does not clamp external battery voltage to 5.0V', () => {
  const m = new Map(testManifests);
  m.set('arduino-uno', {
    type: 'arduino-uno',
    category: 'mcu',
    width: 276,
    height: 196,
    name: { id: 'Uno', en: 'Uno' },
    defaultProps: {},
    pins: [
      { id: 'GND.2', label: 'GND', x: 120, y: 180, type: 'gnd', fixedVoltage: 0 },
      { id: 'VIN', label: 'VIN', x: 132, y: 180, type: 'power' },
    ],
  });
  m.set('battery-lipo-3s', {
    type: 'battery-lipo-3s',
    category: 'power',
    width: 60,
    height: 40,
    name: { id: 'LiPo 3S', en: 'LiPo 3S' },
    defaultProps: { voltage: 11.1 },
    pins: [
      { id: '+', label: '+', x: 10, y: 20, type: 'power' },
      { id: '-', label: '-', x: 50, y: 20, type: 'gnd' },
    ],
  });
  const parts: PartInstance[] = [
    { id: 'mcu1', type: 'arduino-uno', x: 0, y: 0, rotation: 0, props: {} },
    { id: 'bat1', type: 'battery-lipo-3s', x: 300, y: 0, rotation: 0, props: { voltage: 11.1 } },
  ];
  const wires: Wire[] = [
    { id: 'w1', from: { partId: 'bat1', pinId: '+' }, to: { partId: 'mcu1', pinId: 'VIN' }, color: '#DC2626' },
    { id: 'w2', from: { partId: 'bat1', pinId: '-' }, to: { partId: 'mcu1', pinId: 'GND.2' }, color: '#111827' },
  ];
  const netlist = buildNetlist(parts, wires, m);
  const solver = new PassiveCircuitSolver();
  const out = solver.solve(parts, m, netlist, [], 0.01);
  const vinNet = netlist.pinToNet.get('mcu1:VIN')!;
  const vinV = out.netVoltages.get(vinNet)!;
  assert.ok(vinV > 10.5 && vinV < 11.5, `Expected VIN ~11.1V, got ${vinV}`);
});

test('Mfrc522Device.setUidHex preserves 0x00 bytes and NaN props are safely guarded', () => {
  const rfid = new Mfrc522Device();
  rfid.setUidHex('00 11 00 22');
  assert.deepEqual(rfid.uid, [0x00, 0x11, 0x00, 0x22]);
  rfid.setUidHex('00 00 00 00');
  assert.deepEqual(rfid.uid, [0x00, 0x00, 0x00, 0x00]);

  const cpu = new CPU(new Uint16Array(1024));
  const servo360 = new ContinuousServoDevice(cpu, 16_000_000, Number.NaN);
  assert.equal(servo360.maxRpm, 120);
  assert.equal(servo360.getState().direction, 'stop');
  assert.equal(servo360.getState().rpm, 0);

  const m = new Map(testManifests);
  m.set('potentiometer', {
    type: 'potentiometer',
    category: 'input',
    width: 48,
    height: 48,
    name: { id: 'Pot', en: 'Pot' },
    defaultProps: {},
    pins: [
      { id: 'VCC', label: 'VCC', x: 10, y: 40, type: 'power' },
      { id: 'SIG', label: 'SIG', x: 24, y: 40, type: 'analog' },
      { id: 'GND', label: 'GND', x: 38, y: 40, type: 'gnd' },
    ],
  });
  const parts: PartInstance[] = [
    { id: 'mcu1', type: 'arduino-uno', x: 0, y: 0, rotation: 0, props: {} },
    { id: 'pot1', type: 'potentiometer', x: 100, y: 0, rotation: 0, props: { value: Number.NaN, position: Number.NaN } },
  ];
  const wires: Wire[] = [
    { id: 'w1', from: { partId: 'pot1', pinId: 'VCC' }, to: { partId: 'mcu1', pinId: '5V' }, color: '#DC2626' },
    { id: 'w2', from: { partId: 'pot1', pinId: 'GND' }, to: { partId: 'mcu1', pinId: 'GND.2' }, color: '#111827' },
  ];
  const netlist = buildNetlist(parts, wires, m);
  const solver = new PassiveCircuitSolver();
  const out = solver.solve(parts, m, netlist, [], 0.01);
  const sigNet = netlist.pinToNet.get('pot1:SIG')!;
  assert.ok(Number.isFinite(out.netVoltages.get(sigNet)!));
});

test('AvrSimulator.reset and MultiMcuSimulator relay netlist sync work cleanly', () => {
  const minimalHex = ':0200000000C03E\n:00000001FF';
  const sim = new AvrSimulator(minimalHex, { board: 'arduino-uno' });
  sim.setCircuit([{ id: 'mcu1', type: 'arduino-uno', x: 0, y: 0, rotation: 0, props: {} }], [], testManifests);
  assert.doesNotThrow(() => sim.reset());

  const m = new Map(testManifests);
  m.set('relay', {
    type: 'relay',
    category: 'output',
    width: 60,
    height: 60,
    name: { id: 'Relay', en: 'Relay' },
    defaultProps: {},
    pins: [
      { id: 'VCC', label: 'VCC', x: 10, y: 10, type: 'power' },
      { id: 'GND', label: 'GND', x: 20, y: 10, type: 'gnd' },
      { id: 'IN', label: 'IN', x: 30, y: 10, type: 'digital' },
      { id: 'COM', label: 'COM', x: 10, y: 50, type: 'passive' },
      { id: 'NO', label: 'NO', x: 30, y: 50, type: 'passive' },
    ],
  });
  const multi = new MultiMcuSimulator([
    { partId: 'mcu1', board: 'arduino-uno', hex: minimalHex },
    { partId: 'mcu2', board: 'arduino-uno', hex: minimalHex },
  ]);
  multi.setCircuit(
    [
      { id: 'mcu1', type: 'arduino-uno', x: 0, y: 0, rotation: 0, props: {} },
      { id: 'mcu2', type: 'arduino-uno', x: 300, y: 0, rotation: 0, props: {} },
      { id: 'rel1', type: 'relay', x: 150, y: 200, rotation: 0, props: {} },
    ],
    [
      { id: 'w1', from: { partId: 'rel1', pinId: 'VCC' }, to: { partId: 'mcu1', pinId: '5V' }, color: '#DC2626' },
      { id: 'w2', from: { partId: 'rel1', pinId: 'GND' }, to: { partId: 'mcu1', pinId: 'GND.2' }, color: '#111827' },
      { id: 'w3', from: { partId: 'rel1', pinId: 'IN' }, to: { partId: 'mcu1', pinId: '5V' }, color: '#F59E0B' },
      { id: 'w4', from: { partId: 'rel1', pinId: 'COM' }, to: { partId: 'mcu1', pinId: '5V' }, color: '#DC2626' },
      { id: 'w5', from: { partId: 'rel1', pinId: 'NO' }, to: { partId: 'mcu2', pinId: '13' }, color: '#0F6660' },
    ],
    m
  );
  const snap = multi.stepCycles(1000);
  assert.equal(snap.relayEnergized['rel1'], true);
  assert.ok((snap.pinVoltages['mcu2:13'] ?? 0) > 4.0);
});

test('AvrSimulator.setInputs updates pushbutton and keypad nets without resetting smart peripherals', () => {
  const minimalHex = ':0200000000C03E\n:00000001FF';
  const m = new Map(testManifests);
  m.set('arduino-uno', {
    ...testManifests.get('arduino-uno')!,
    pins: [
      ...testManifests.get('arduino-uno')!.pins,
      { id: '12', label: 'D12', x: 120, y: 14, type: 'digital', avrPort: 'B', avrBit: 4 },
      { id: '2', label: 'D2', x: 130, y: 14, type: 'digital', avrPort: 'D', avrBit: 2 },
      { id: '3', label: 'D3', x: 140, y: 14, type: 'digital', avrPort: 'D', avrBit: 3 },
    ],
  });
  m.set('pushbutton', {
    type: 'pushbutton',
    category: 'input',
    width: 56,
    height: 56,
    name: { id: 'Button', en: 'Button' },
    defaultProps: {},
    pins: [
      { id: '1a', label: '1a', x: 10, y: 10, type: 'passive' },
      { id: '2a', label: '2a', x: 46, y: 10, type: 'passive' },
    ],
  });
  m.set('keypad-4x4', {
    type: 'keypad-4x4',
    category: 'input',
    width: 116,
    height: 126,
    name: { id: 'Keypad', en: 'Keypad' },
    defaultProps: {},
    pins: [
      { id: 'R1', label: 'R1', x: 10, y: 120, type: 'digital' },
      { id: 'C1', label: 'C1', x: 50, y: 120, type: 'digital' },
    ],
  });
  m.set('hc-05', {
    type: 'hc-05',
    category: 'sensor',
    width: 96,
    height: 68,
    name: { id: 'HC-05', en: 'HC-05' },
    defaultProps: {},
    pins: [
      { id: 'VCC', label: 'VCC', x: 10, y: 60, type: 'power' },
      { id: 'GND', label: 'GND', x: 24, y: 60, type: 'gnd' },
      { id: 'TXD', label: 'TXD', x: 38, y: 60, type: 'digital' },
      { id: 'RXD', label: 'RXD', x: 52, y: 60, type: 'digital' },
    ],
  });

  const sim = new AvrSimulator(minimalHex, { board: 'arduino-uno', mcuPartId: 'mcu1' });
  sim.setCircuit(
    [
      { id: 'mcu1', type: 'arduino-uno', x: 0, y: 0, rotation: 0, props: {} },
      { id: 'btn1', type: 'pushbutton', x: 100, y: 100, rotation: 0, props: {} },
      { id: 'kp1', type: 'keypad-4x4', x: 200, y: 100, rotation: 0, props: {} },
      { id: 'bt1', type: 'hc-05', x: 320, y: 100, rotation: 0, props: {} },
    ],
    [
      { id: 'w1', from: { partId: 'btn1', pinId: '1a' }, to: { partId: 'mcu1', pinId: '5V' }, color: '#DC2626' },
      { id: 'w2', from: { partId: 'btn1', pinId: '2a' }, to: { partId: 'mcu1', pinId: '13' }, color: '#0F6660' },
      { id: 'w3', from: { partId: 'kp1', pinId: 'R1' }, to: { partId: 'mcu1', pinId: '5V' }, color: '#DC2626' },
      { id: 'w4', from: { partId: 'kp1', pinId: 'C1' }, to: { partId: 'mcu1', pinId: '12' }, color: '#2563EB' },
      { id: 'w5', from: { partId: 'bt1', pinId: 'TXD' }, to: { partId: 'mcu1', pinId: '2' }, color: '#F59E0B' },
      { id: 'w6', from: { partId: 'bt1', pinId: 'RXD' }, to: { partId: 'mcu1', pinId: '3' }, color: '#10B981' },
    ],
    m
  );

  // Capture attached smart peripheral instance; setInputs must preserve it without re-binding.
  const btDevBefore = (sim as unknown as { attached: { btDevices: Map<string, { dev: unknown }> } })
    .attached.btDevices.get('bt1')?.dev;
  assert.ok(btDevBefore);

  sim.setInputs(new Set(['btn1']), new Set());
  let snap = sim.stepCycles(1000);
  assert.ok((snap.pinVoltages['mcu1:13'] ?? 0) > 4.0);
  assert.ok((snap.pinVoltages['mcu1:12'] ?? 0) < 1.0);

  sim.setInputs(new Set(), new Set(['kp1:0:0']));
  snap = sim.stepCycles(1000);
  assert.ok((snap.pinVoltages['mcu1:13'] ?? 0) < 1.0);
  assert.ok((snap.pinVoltages['mcu1:12'] ?? 0) > 4.0);

  const btDevAfter = (sim as unknown as { attached: { btDevices: Map<string, { dev: unknown }> } })
    .attached.btDevices.get('bt1')?.dev;
  assert.equal(btDevAfter, btDevBefore);
});

test('MultiMcuSimulator.setInputs propagates pushbutton press and release across boards', () => {
  const minimalHex = ':0200000000C03E\n:00000001FF';
  const m = new Map(testManifests);
  m.set('pushbutton', {
    type: 'pushbutton',
    category: 'input',
    width: 56,
    height: 56,
    name: { id: 'Button', en: 'Button' },
    defaultProps: {},
    pins: [
      { id: '1a', label: '1a', x: 10, y: 10, type: 'passive' },
      { id: '2a', label: '2a', x: 46, y: 10, type: 'passive' },
    ],
  });

  const multi = new MultiMcuSimulator([
    { partId: 'mcu1', board: 'arduino-uno', hex: minimalHex },
    { partId: 'mcu2', board: 'arduino-uno', hex: minimalHex },
  ]);
  multi.setCircuit(
    [
      { id: 'mcu1', type: 'arduino-uno', x: 0, y: 0, rotation: 0, props: {} },
      { id: 'mcu2', type: 'arduino-uno', x: 300, y: 0, rotation: 0, props: {} },
      { id: 'btn1', type: 'pushbutton', x: 150, y: 150, rotation: 0, props: {} },
    ],
    [
      { id: 'w1', from: { partId: 'btn1', pinId: '1a' }, to: { partId: 'mcu1', pinId: '5V' }, color: '#DC2626' },
      { id: 'w2', from: { partId: 'btn1', pinId: '2a' }, to: { partId: 'mcu2', pinId: '13' }, color: '#0F6660' },
    ],
    m
  );

  multi.setInputs(new Set(['btn1']), new Set());
  let snap = multi.stepCycles(1000);
  assert.ok((snap.pinVoltages['mcu2:13'] ?? 0) > 4.0);

  multi.setInputs(new Set(), new Set());
  snap = multi.stepCycles(1000);
  assert.ok((snap.pinVoltages['mcu2:13'] ?? 0) < 1.0);
});

test('relay module input pull bias keeps a floating MCU pin from energizing the coil', () => {
  const m = new Map<string, PartManifest>(testManifests);
  const relayPins = [
    { id: 'VCC', label: 'VCC', x: 6, y: 20, type: 'power' as const },
    { id: 'GND', label: 'GND', x: 6, y: 36, type: 'gnd' as const },
    { id: 'IN', label: 'IN', x: 6, y: 52, type: 'digital' as const },
    { id: 'NO', label: 'NO', x: 86, y: 20, type: 'passive' as const },
    { id: 'COM', label: 'COM', x: 86, y: 36, type: 'passive' as const },
    { id: 'NC', label: 'NC', x: 86, y: 52, type: 'passive' as const },
  ];
  m.set('relay', {
    type: 'relay',
    category: 'output',
    width: 92,
    height: 72,
    name: { id: 'Relay', en: 'Relay' },
    defaultProps: { activeLow: true },
    pins: relayPins,
  });

  const wires: Wire[] = [
    { id: 'r1', from: { partId: 'u1', pinId: '5V' }, to: { partId: 'rel1', pinId: 'VCC' }, color: '#DC2626' },
    { id: 'r2', from: { partId: 'u1', pinId: 'GND.1' }, to: { partId: 'rel1', pinId: 'GND' }, color: '#1F2937' },
    // IN wired to D13 but the sketch never drives it (INPUT / high-Z)
    { id: 'r3', from: { partId: 'u1', pinId: '13' }, to: { partId: 'rel1', pinId: 'IN' }, color: '#2563EB' },
  ];

  const solver = new PassiveCircuitSolver();
  for (const activeLow of [true, false]) {
    const parts: PartInstance[] = [
      { id: 'u1', type: 'arduino-uno', x: 0, y: 0, rotation: 0, props: {} },
      { id: 'rel1', type: 'relay', x: 0, y: 0, rotation: 0, props: { activeLow } },
    ];
    const idle = solver.solve(
      parts,
      m,
      buildNetlist(parts, wires, m),
      [{ pinKey: 'u1:13', mode: 'INPUT', outputVoltage: 0 }],
      0.01
    );
    assert.equal(idle.relayEnergized.rel1, false, `activeLow=${activeLow}: floating input must not energize the coil`);
  }
});

test('MAX7219 honours BCD decode mode and scan limit in getState', () => {
  const dev = new Max7219Matrix();
  const shift = (reg: number, val: number) => {
    dev.onCsChange(false);
    const frame = ((reg & 0x0f) << 8) | (val & 0xff);
    for (let bit = 15; bit >= 0; bit--) {
      dev.onDinChange(((frame >> bit) & 1) === 1);
      dev.onClkChange(false);
      dev.onClkChange(true);
    }
    dev.onCsChange(true);
  };

  shift(0x0c, 0x01); // leave shutdown
  shift(0x0b, 0x00); // scan limit: digit 0 only
  shift(0x09, 0x01); // decode mode: digit 0 as BCD
  shift(0x0a, 0x07); // intensity 7
  shift(0x01, 0x05); // digit 0 = 5
  shift(0x02, 0x7f); // digit 1 outside the scan limit

  const st = dev.getState();
  assert.equal(st.active, true);
  assert.equal(st.rows[0], 0x5b, 'digit 5 should decode to segments B,D,E,F,G');
  assert.equal(st.rows[1], 0, 'digit outside scan limit must stay dark');
  assert.equal(st.intensity, 7);
});

test('buildNmeaSentence stamps the supplied UTC date/time into $GPRMC', () => {
  const sentence = buildNmeaSentence(0, 0, 1.2, new Date(Date.UTC(2026, 11, 3, 10, 20, 30)));
  assert.ok(sentence.startsWith('$GPRMC,102030.00,A,'));
  assert.ok(sentence.includes(',031226,,'), `Expected 3 Dec 2026 date field, got: ${sentence}`);
  const [body, checksum] = sentence.slice(1).split('*');
  let cs = 0;
  for (let i = 0; i < body.length; i++) cs ^= body.charCodeAt(i);
  assert.equal(checksum.trim(), cs.toString(16).toUpperCase().padStart(2, '0'));
});
