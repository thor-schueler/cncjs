/* eslint-env jest */
import config from '../../services/configstore';
import * as probe from '../api.probe';

const PROFILE = { name: '3D probe', kind: '3d-probe', operations: ['z', 'edge'] };

// The configuration by key
let stored;

const call = (handler, { body, id } = {}) => {
  const res = { statusCode: 200 };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.send = (payload) => {
    res.payload = payload;
    return res;
  };
  handler({ body, params: { id }, query: {} }, res);
  return res;
};

beforeEach(() => {
  stored = {};
  jest.spyOn(config, 'get').mockImplementation((key, defaultValue) => stored[key] ?? defaultValue);
  jest.spyOn(config, 'set').mockImplementation((key, value) => {
    stored[key] = value;
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('creates, reads, updates and deletes a profile', () => {
  const { id } = call(probe.create, { body: PROFILE }).payload;
  expect(call(probe.fetch).payload.records).toMatchObject([{ id, ...PROFILE, tipDiameter: 2 }]);

  expect(call(probe.update, { id, body: { tipDiameter: 3 } }).payload).toMatchObject({ id, name: '3D probe', tipDiameter: 3 });
  expect(call(probe.read, { id }).payload.tipDiameter).toBe(3);

  expect(call(probe.__delete, { id }).payload).toEqual({ id });
  expect(call(probe.fetch).payload).toEqual({ records: [] });
});

test('refuses an invalid profile and stores nothing', () => {
  const res = call(probe.create, { body: { ...PROFILE, fastFeedrate: 0 } });

  expect(res.statusCode).toBe(400);
  expect(res.payload.msg).toContain('"fastFeedrate"');
  expect(config.set).not.toHaveBeenCalled();
});

test('an update cannot change the ID', () => {
  const { id } = call(probe.create, { body: PROFILE }).payload;

  expect(call(probe.update, { id, body: { id: 'other' } }).payload.id).toBe(id);
});

test.each(['read', 'update', '__delete'])('%s answers 404 for an unknown profile', (name) => {
  expect(call(probe[name], { id: 'unknown', body: {} }).statusCode).toBe(404);
});

test('survives a configuration that is not a list', () => {
  stored = { 'probe.profiles': { broken: true }, 'probe.routines': { broken: true } };

  expect(call(probe.fetch).payload).toEqual({ records: [] });
  expect(call(probe.fetchRoutines).payload).toEqual({ records: [] });
});

describe('routines', () => {
  let routine;

  beforeEach(() => {
    const { id } = call(probe.create, { body: PROFILE }).payload;
    routine = { name: 'Left side', profileId: id, operation: 'edge', params: { side: 'left', workPosition: 0 } };
  });

  test('creates, reads, updates and deletes a routine', () => {
    const { id } = call(probe.createRoutine, { body: { ...routine, wcs: 'G55' } }).payload;
    expect(call(probe.fetchRoutines).payload.records).toEqual([{ id, ...routine, wcs: 'G55' }]);

    // Without a work coordinate system, the routine uses the active one again
    expect(call(probe.updateRoutine, { id, body: { ...routine, name: 'Left' } }).payload).toEqual({ id, ...routine, name: 'Left' });
    expect(call(probe.readRoutine, { id }).payload).toEqual({ id, ...routine, name: 'Left' });

    expect(call(probe.deleteRoutine, { id }).payload).toEqual({ id });
    expect(call(probe.fetchRoutines).payload).toEqual({ records: [] });
    expect(call(probe.fetch).payload.records).toHaveLength(1);
  });

  test('refuses an invalid routine and a name that is in use', () => {
    call(probe.createRoutine, { body: routine });

    expect(call(probe.createRoutine, { body: routine }).statusCode).toBe(400);
    expect(call(probe.createRoutine, { body: { ...routine, name: 'Other', params: {} } }).statusCode).toBe(400);
    expect(call(probe.fetchRoutines).payload.records).toHaveLength(1);
  });

  test('a routine can keep its name in an update', () => {
    const { id } = call(probe.createRoutine, { body: routine }).payload;

    expect(call(probe.updateRoutine, { id, body: { ...routine, params: { side: 'right' } } }).statusCode).toBe(200);
  });

  test('survives the deletion of its probe', () => {
    const { id } = call(probe.createRoutine, { body: routine }).payload;
    call(probe.__delete, { id: routine.profileId });

    expect(call(probe.readRoutine, { id }).payload.name).toBe('Left side');
    expect(call(probe.updateRoutine, { id, body: routine }).payload.msg).toContain('profile does not exist');
  });

  test.each(['readRoutine', 'updateRoutine', 'deleteRoutine'])('%s answers 404 for an unknown routine', (name) => {
    expect(call(probe[name], { id: 'unknown', body: {} }).statusCode).toBe(404);
  });
});
