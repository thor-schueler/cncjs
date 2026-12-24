/* eslint-env jest */
import config from '../../services/configstore';
import * as tool from '../api.tool';

const post = (body) => {
  const res = { statusCode: 200 };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.send = (payload) => {
    res.payload = payload;
    return res;
  };
  tool.set({ body }, res);
  return res;
};

beforeEach(() => {
  jest.spyOn(config, 'get').mockReturnValue(undefined);
  jest.spyOn(config, 'set').mockImplementation(() => {});
  jest.spyOn(config, 'unset').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('saves only the settings in the request', () => {
  expect(post({ toolProbeReleaseDistance: 1, toolProbeSlowFeedrate: 20 }).statusCode).toBe(200);

  expect(config.set.mock.calls).toEqual([
    ['tool.toolProbeReleaseDistance', 1],
    ['tool.toolProbeSlowFeedrate', 20],
  ]);
  expect(config.unset).not.toHaveBeenCalled();
});

test('a height the user has entered is not a measured one', () => {
  post({ touchPlateHeight: -3 });

  expect(config.set).toHaveBeenCalledWith('tool.touchPlateHeight', -3);
  expect(config.unset).toHaveBeenCalledWith('tool.touchPlateHeightMeasuredAt');
});

test('a client cannot set the time of the measurement', () => {
  expect(post({ touchPlateHeightMeasuredAt: 1 }).statusCode).toBe(400);
  expect(config.set).not.toHaveBeenCalled();
});
