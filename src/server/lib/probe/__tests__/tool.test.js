/* eslint-env jest */
import { IMPERIAL_UNITS, METRIC_UNITS } from '../../../controllers/constants';
import { createProbeGcode } from '../gcode';
import { validateProbeProfile } from '../profiles';
import { planToolMeasurement, planToolProbing, planToolSetterMeasurement } from '../tool';

const SETTINGS = {
  toolChangeZ: -5,
  toolProbeX: 60,
  toolProbeY: 50,
  toolProbeZ: -20,
  toolProbeCommand: 'G38.2',
  toolProbeDistance: 50,
  toolProbeFeedrate: 100,
  toolProbeReleaseDistance: 2,
  toolProbeSlowFeedrate: 10,
  touchPlateHeight: 25,
};

const createLines = (steps, machine) => (
  createProbeGcode(steps, { controllerType: 'Grbl', units: METRIC_UNITS, distanceMode: 'G90', wcs: 'G55', ...machine }).lines
);

const createProfile = (data) => validateProbeProfile({ name: '3D probe', kind: '3d-probe', operations: ['z'], ...data }).profile;

test('touches the setter twice, and sets the work position at a position computed from the contact', () => {
  expect(createLines(planToolProbing(SETTINGS, false))).toEqual([
    'G91',
    'G38.2 Z-50 F100',
    'G1 Z2 F300',
    'G4 P0.5',
    'G38.2 Z-3 F10',
    '%_z1=probedz',
    'G90',
    'G1 Z[(_z1 + 2).toFixed(3)] F300',
    'G10 L20 P2 Z27',
    'G90',
  ]);
});

test('a release distance of 0 touches the setter once', () => {
  expect(createLines(planToolProbing({ ...SETTINGS, toolProbeReleaseDistance: 0 }, true))).toEqual([
    'G49',
    '%wait 1',
    '%wait',
    'G91',
    'G38.2 Z-50 F100',
    '%_z1=probedz',
    'G43.1 Z[(_z1 - 25).toFixed(3)]',
    'G90',
  ]);
});

test('a setter below the zero point has a negative height', () => {
  const settings = { ...SETTINGS, touchPlateHeight: -12.5 };

  expect(createLines(planToolProbing(settings, true))).toContain('G43.1 Z[(_z1 + 12.5).toFixed(3)]');
  expect(createLines(planToolProbing(settings, false))).toContain('G10 L20 P2 Z-10.5');
});

test.each(['G38.4', 'G38.5'])('%s does not repeat the probing', (toolProbeCommand) => {
  const lines = createLines(planToolProbing({ ...SETTINGS, toolProbeCommand }, false));

  expect(lines.filter(line => line.startsWith('G38'))).toEqual([`${toolProbeCommand} Z-50 F100`]);
});

test('uses the active units', () => {
  expect(createLines(planToolProbing({ ...SETTINGS, touchPlateHeight: 25.4, toolProbeReleaseDistance: 2.54 }, false), { units: IMPERIAL_UNITS })).toEqual([
    'G91',
    'G38.2 Z-1.9685 F3.937',
    'G1 Z0.1 F11.811',
    'G4 P0.5',
    'G38.2 Z-0.1394 F0.3937',
    '%_z1=probedz',
    'G90',
    'G1 Z[(_z1 + 0.1).toFixed(4)] F11.811',
    'G10 L20 P2 Z1.1',
    'G90',
  ]);
});

test('goes up before it goes to the setter, and up again at the end', () => {
  const lines = createLines(planToolMeasurement(SETTINGS, false).steps);

  expect(lines.slice(0, 4)).toEqual(['G90', 'G53 G0 Z-5', 'G53 G0 X60 Y50', 'G53 G0 Z-20']);
  expect(lines.slice(-2)).toEqual(['G53 G0 Z-5', 'G90']);
});

test('TinyG gets its own tool offset command, and Marlin selects the workspace before a machine move', () => {
  expect(createLines(planToolProbing(SETTINGS, true), { controllerType: 'TinyG' })).toContain('{tofz:[(_z1 - 25).toFixed(3)]}');

  const marlinLines = createLines(planToolMeasurement(SETTINGS, false).steps, { controllerType: 'Marlin' });
  expect(marlinLines.indexOf('G55')).toBeLessThan(marlinLines.indexOf('G53 G0 Z-5'));
  expect(marlinLines).toContain('G92 X[_posx] Y[_posy] Z[_posz]');
});

test('above the setter, the probe goes down with probe moves only, because it can be longer than the tools', () => {
  const lines = createLines(planToolSetterMeasurement(createProfile(), {}, SETTINGS).steps);
  const linesAtSetter = lines.slice(lines.indexOf('G53 G0 X60 Y50') + 1);

  // From Z-5 down to Z-20, and on by the tool probe distance
  expect(linesAtSetter[1]).toMatch(/^G38\.2 Z-65 /);
  expect(linesAtSetter.filter(line => line.startsWith('G53'))).toEqual(['G53 G0 Z-5']);
  expect(lines.filter(line => /^(G10|G43|G92)/.test(line))).toEqual([]);
});

test('the plate thickness counts for a touch plate only', () => {
  const getOffset = (profile) => planToolSetterMeasurement(profile, { workPosition: -3 }, SETTINGS).measurements[0].offset;

  expect(getOffset(createProfile())).toBe(-3);
  expect(getOffset(createProfile({ kind: 'touch-plate', plateThickness: 12.5 }))).toBe(9.5);
});

test('refuses to measure the setter with an unsuitable probe or without a safe height', () => {
  expect(() => planToolSetterMeasurement(createProfile({ operations: ['bore'] }), {}, SETTINGS)).toThrow('not set up for this operation');
  expect(() => planToolSetterMeasurement(createProfile(), {}, { ...SETTINGS, toolChangeZ: -20 })).toThrow('must be higher');
});
