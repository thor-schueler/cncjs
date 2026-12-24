/* eslint-env jest */
import controller from 'app/lib/controller';
import ToolProbeRun from '../ToolProbeRun';

jest.mock('app/lib/controller', () => ({ command: jest.fn(), addListener: jest.fn(), removeListener: jest.fn() }));
jest.mock('app/lib/i18n', () => ({ _: text => text }));
jest.mock('../../Probe/ProbeDialog', () => 'ProbeDialog');

const request = { operation: 'tool' };

const createRun = () => {
  const toolProbeRun = new ToolProbeRun({ request, units: 'mm', canRun: true, onClose: jest.fn() });
  toolProbeRun.setState = (update) => {
    const changes = typeof update === 'function' ? update(toolProbeRun.state) : update;
    toolProbeRun.state = { ...toolProbeRun.state, ...changes };
  };
  return toolProbeRun;
};

beforeEach(() => {
  jest.clearAllMocks();
});

test('shows the progress and the end of its own run only', () => {
  const toolProbeRun = createRun();
  const receive = (status) => {
    toolProbeRun.controllerEvents['probe:state']({ status, request });
    return toolProbeRun.state.run.status;
  };

  // The server also reports the last run to a client that connects
  expect(receive('succeeded')).toBe('idle');

  toolProbeRun.handleRun();
  expect(receive('running')).toBe('running');
  expect(receive('succeeded')).toBe('succeeded');
  expect(receive('running')).toBe('succeeded');
});

test('tells that the connection was closed during the run', () => {
  const toolProbeRun = createRun();
  toolProbeRun.handleRun();

  toolProbeRun.controllerEvents['serialport:close']();

  expect(toolProbeRun.state.run).toMatchObject({ status: 'failed', message: 'The connection was closed.' });
});

test('shows why the server has refused the run', () => {
  const toolProbeRun = createRun();

  toolProbeRun.handleRun();
  const [command, runRequest, callback] = controller.command.mock.calls[0];
  callback({ message: 'The machine is not idle.' });

  expect([command, runRequest]).toEqual(['probe:run', request]);
  expect(toolProbeRun.state.run).toMatchObject({ status: 'failed', message: 'The machine is not idle.' });
});
