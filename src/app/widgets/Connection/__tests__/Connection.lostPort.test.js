/* eslint-env jest */
jest.mock('app/lib/controller', () => {
  const EventEmitter = require('events');
  return Object.assign(new EventEmitter(), {
    connected: true,
    port: '',
    type: '',
    loadedControllers: ['Grbl'],
    baudrates: [],
    listPorts: jest.fn(),
    openPort: jest.fn(),
    closePort: jest.fn()
  });
});
jest.mock('app/lib/i18n', () => ({ _: text => text }));
jest.mock('app/lib/log', () => ({ debug: jest.fn(), error: jest.fn() }));
jest.mock('app/components/Notifications', () => ({ ToastNotification: 'ToastNotification' }));
jest.mock('app/components/Space', () => 'Space');
jest.mock('app/components/Widget', () => 'Widget');
jest.mock('../Connection', () => 'Connection');
jest.mock('../index.styl', () => ({}));
jest.mock('../../WidgetConfig', () => class WidgetConfig {
  get(key, defaultValue) {
    return Object.prototype.hasOwnProperty.call(mockConfig, key) ? mockConfig[key] : defaultValue;
  }

  set(key, value) {
    mockConfig[key] = value;
  }
});

const controller = require('app/lib/controller');
const ConnectionWidget = require('../index').default;

const port = '/dev/ttyFake';
let mockConfig;
let widget;

const mount = () => {
  widget = new ConnectionWidget({ widgetId: 'connection', onFork: jest.fn(), onRemove: jest.fn() });
  widget.setState = update => {
    const previous = widget.state;
    const changes = typeof update === 'function' ? update(previous, widget.props) : update;
    widget.state = { ...previous, ...changes };
    widget.componentDidUpdate(widget.props, previous);
  };
  widget.componentDidMount();
};

const reportConnectionStatus = (status) => {
  controller.connectionStatus = status;
  controller.emit('connection:status');
};

const reportOpen = () => {
  reportConnectionStatus('connected');
  controller.emit('serialport:open', { port, controllerType: 'Grbl', baudrate: 115200 });
};

const reportClose = () => {
  reportConnectionStatus('disconnected');
  controller.emit('serialport:close', { port, inuse: false });
};

beforeEach(() => {
  jest.useFakeTimers();
  mockConfig = { port, baudrate: 115200, autoReconnect: true, 'controller.type': 'Grbl' };
  controller.connected = true;
  controller.connectionStatus = 'disconnected';
  controller.canAutoOpen = true;
  controller.on('disconnect', () => {
    controller.canAutoOpen = false;
  });
  controller.port = '';
  controller.type = '';
  controller.listPorts.mockReset();
  controller.openPort.mockReset();
  controller.closePort.mockReset().mockImplementation(() => {
    reportConnectionStatus('disconnected');
  });
});

afterEach(() => {
  if (widget) {
    widget.componentWillUnmount();
    widget = null;
  }
  controller.removeAllListeners();
  jest.clearAllTimers();
  jest.useRealTimers();
});

const POLL_INTERVAL = 3000;

const openedPorts = () => controller.openPort.mock.calls.map(([p]) => p);

// Page load: the port list arrives, startup auto-connect opens the port, the server confirms
const connectOnLoad = () => {
  mount();
  controller.emit('serialport:list', [{ port }]);
  controller.openPort.mock.calls[0][2](null);
  reportOpen();
  controller.openPort.mockClear();
  controller.listPorts.mockClear();
};

const reportLost = () => {
  reportConnectionStatus('disconnected');
  controller.emit('serialport:close', { port, inuse: false, lost: true });
};

describe('lost serial port', () => {
  test('reopens a lost port once it shows up in the port list again', () => {
    connectOnLoad();

    reportLost();
    expect(controller.listPorts).toHaveBeenCalledTimes(1); // refresh on close
    controller.emit('serialport:list', []);

    jest.advanceTimersByTime(POLL_INTERVAL);
    expect(controller.listPorts).toHaveBeenCalledTimes(2);
    expect(openedPorts()).toEqual([]);

    controller.emit('serialport:list', [{ port }]);
    expect(openedPorts()).toEqual([port]);
  });

  test('stops checking once the port is open', () => {
    connectOnLoad();

    reportLost();
    jest.advanceTimersByTime(POLL_INTERVAL);
    controller.emit('serialport:list', [{ port }]);
    controller.openPort.mock.calls[0][2](null);
    reportOpen();
    controller.listPorts.mockClear();

    jest.advanceTimersByTime(POLL_INTERVAL * 3);
    expect(controller.listPorts).not.toHaveBeenCalled();
  });

  test('retries after a failed open', () => {
    connectOnLoad();

    reportLost();
    jest.advanceTimersByTime(POLL_INTERVAL);
    controller.emit('serialport:list', [{ port }]);
    controller.openPort.mock.calls[0][2](new Error('Port busy'));

    jest.advanceTimersByTime(POLL_INTERVAL);
    controller.emit('serialport:list', [{ port }]);
    expect(openedPorts()).toEqual([port, port]);
  });

  test('keeps checking across a Socket.IO reconnect', () => {
    connectOnLoad();

    reportLost();
    controller.connected = false;
    controller.emit('disconnect', 'transport close');
    jest.advanceTimersByTime(POLL_INTERVAL);
    expect(controller.listPorts).toHaveBeenCalledTimes(1); // refresh on close only

    controller.connected = true;
    controller.emit('connect');
    jest.advanceTimersByTime(POLL_INTERVAL);
    controller.emit('serialport:list', [{ port }]);
    expect(openedPorts()).toEqual([port]);
  });

  test('does not reopen a port closed without the lost flag', () => {
    connectOnLoad();

    reportClose();
    jest.advanceTimersByTime(POLL_INTERVAL * 3);
    controller.emit('serialport:list', [{ port }]);

    expect(controller.listPorts).toHaveBeenCalledTimes(1); // refresh on close only
    expect(openedPorts()).toEqual([]);
  });

  test('does not reopen a port the user closed', () => {
    connectOnLoad();
    controller.closePort.mockImplementation(() => {});

    widget.closePort(port);
    reportLost();
    jest.advanceTimersByTime(POLL_INTERVAL * 3);
    controller.emit('serialport:list', [{ port }]);

    expect(openedPorts()).toEqual([]);
  });

  test('does not reopen a lost port when auto connect is off', () => {
    mockConfig.autoReconnect = false;
    mount();
    controller.emit('serialport:list', [{ port }]);
    controller.listPorts.mockClear();

    reportLost();
    jest.advanceTimersByTime(POLL_INTERVAL * 3);
    controller.emit('serialport:list', [{ port }]);

    expect(controller.listPorts).toHaveBeenCalledTimes(1); // refresh on close only
    expect(openedPorts()).toEqual([]);
  });

  test('stops checking when auto connect is turned off', () => {
    connectOnLoad();

    reportLost();
    widget.setState({ autoReconnect: false });
    controller.listPorts.mockClear();

    jest.advanceTimersByTime(POLL_INTERVAL * 3);
    expect(controller.listPorts).not.toHaveBeenCalled();
  });

  test('stops checking on unmount', () => {
    connectOnLoad();

    reportLost();
    widget.componentWillUnmount();
    widget = null;
    controller.listPorts.mockClear();

    jest.advanceTimersByTime(POLL_INTERVAL * 3);
    expect(controller.listPorts).not.toHaveBeenCalled();
  });
});
