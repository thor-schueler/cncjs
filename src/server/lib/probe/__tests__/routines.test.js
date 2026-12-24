/* eslint-env jest */
import { validateProbeProfile } from '../profiles';
import { validateProbeRoutine } from '../routines';

const PLATE = { id: 'plate', ...validateProbeProfile({ name: 'Plate', kind: 'touch-plate', operations: ['z'] }).profile };
const PROBE = {
  id: 'probe',
  ...validateProbeProfile({ name: '3D probe', kind: '3d-probe', operations: ['z', 'corner'] }).profile,
};
const VALID = {
  name: ' Vise ',
  profileId: 'probe',
  operation: 'corner',
  params: { corner: 'front-left', sideDistance: 10, workPositionX: 0, workPositionY: -5 },
};

const validate = (data, otherRoutines = []) => validateProbeRoutine(data, { profiles: [PLATE, PROBE], otherRoutines });

test('keeps the parameters of the operation', () => {
  expect(validate({ ...VALID, id: 'x', wcs: 'G55', params: { ...VALID.params, unknown: 1 } })).toEqual({
    routine: { ...VALID, name: 'Vise', wcs: 'G55' },
  });
});

test('without a work coordinate system, the active one is meant', () => {
  expect(validate({ ...VALID, wcs: '' }).routine).not.toHaveProperty('wcs');
});

test.each([
  ['an empty name', { name: ' ' }, '"name"'],
  ['a name with a line break', { name: 'a\nb' }, '"name"'],
  ['a name that is not a text', { name: 5 }, '"name"'],
  ['an unknown work coordinate system', { wcs: 'G53' }, '"wcs"'],
  ['parameters that are not an object', { params: [] }, '"params"'],
  ['an unknown profile', { profileId: 'unknown' }, 'profile does not exist'],
  ['an operation the probe is not used for', { profileId: 'plate' }, 'not set up'],
  ['an operation that is not saved', { operation: 'manual' }, 'Unknown probe operation'],
  ['a missing parameter', { params: { corner: 'front-left' } }, '"sideDistance"'],
  ['an invalid parameter', { params: { ...VALID.params, corner: 'top' } }, '"corner"'],
])('refuses %s', (_name, changes, message) => {
  expect(validate({ ...VALID, ...changes }).error).toContain(message);
});

test('refuses the name of another routine, also in other letters', () => {
  expect(validate(VALID, [{ name: 'VISE' }]).error).toContain('already exists');
  expect(validate(VALID, [{ name: 'Vise 2' }]).error).toBeUndefined();
});
