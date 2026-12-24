/* eslint-env jest */
import config from '../../services/configstore';
import { GRBL } from '../Grbl/constants';
import GrblController from '../Grbl/GrblController';
import MarlinController from '../Marlin/MarlinController';
import SmoothieController from '../Smoothie/SmoothieController';
import TinyGController from '../TinyG/TinyGController';
import {
  TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_WCS,
  TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_TLO,
  TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_CUSTOM_PROBING,
} from '../constants';
import { createController } from './helpers/createController';

jest.mock('../../lib/logger', () => {
  const levels = ['error', 'warn', 'info', 'verbose', 'debug', 'silly'];
  const log = {};
  levels.forEach(level => {
    log[level] = () => {};
  });
  const factory = () => log;
  factory.levels = levels;
  factory.getLevel = () => 'info';
  factory.setLevel = () => {};
  return factory;
});

// Machine coordinates (mm). A tool touches a surface at surface height + tool length.
const SETTER_HEIGHT = -80;
const STOCK_HEIGHT = -105;
const TOOL_CHANGE_POSITION = { x: 50, y: 50, z: -5 };
const TOOL_PROBE_POSITION = { x: 60, y: 60, z: -20 };
const TOOL_PROBE_DISTANCE = 50;
const FIRST_TOOL_LENGTH = 30;
// How far the axis moves past the contact before it stops
const OVERSHOOT = 0.03;

const TOOL_CONFIG = {
  'tool.toolChangeX': TOOL_CHANGE_POSITION.x,
  'tool.toolChangeY': TOOL_CHANGE_POSITION.y,
  'tool.toolChangeZ': TOOL_CHANGE_POSITION.z,
  'tool.toolProbeX': TOOL_PROBE_POSITION.x,
  'tool.toolProbeY': TOOL_PROBE_POSITION.y,
  'tool.toolProbeZ': TOOL_PROBE_POSITION.z,
  'tool.toolProbeCommand': 'G38.2',
  'tool.toolProbeDistance': TOOL_PROBE_DISTANCE,
  'tool.toolProbeFeedrate': 10,
  // Custom commands that leave the relative distance mode active
  'tool.toolProbeCustomCommands': 'G91 G38.2 F10 Z-50',
  // Work Z of the setter: its height above the stock top
  'tool.touchPlateHeight': SETTER_HEIGHT - STOCK_HEIGHT,
};

const PROBE_PROFILES = [
  {
    id: 'probe-1',
    name: '3D probe',
    kind: '3d-probe',
    operations: ['z'],
    tipDiameter: 2,
    plateThickness: 0,
    wallThickness: 0,
    searchDistance: 20,
    releaseDistance: 1,
    pauseDuration: 0.5,
    retractDistance: 5,
    fastFeedrate: 100,
    slowFeedrate: 25,
    travelFeedrate: 500,
  },
];
PROBE_PROFILES.push({ ...PROBE_PROFILES[0], id: 'plate-1', kind: 'touch-plate', plateThickness: 2 });

/**
 * @brief Machine model that runs the lines of the tool-change sequence and reports its position.
 *
 * Whether `G53` overrides `G91` follows the firmware sources: Grbl (gcode.c) and Smoothieware
 * (Robot.cpp) take a `G53` target as absolute; TinyG and g2core (`cm_set_model_target()`) and
 * Marlin (`get_destination_from_command()`) apply only the distance mode. Marlin runs only the first G
 * command of a line, apart from the command after G53. It starts without a workspace: G53 then keeps the
 * offset set with G92 (`GcodeSuite::G53()`), and G54 selects a workspace with its own offset. It reports
 * its position on request only.
 */
class MachineModel {
  position = { ...TOOL_CHANGE_POSITION };

  workOffset = { x: 0, y: 0, z: STOCK_HEIGHT + FIRST_TOOL_LENGTH };

  toolOffset = 0;

  toolLength = FIRST_TOOL_LENGTH;

  isRelative = false;

  probeTravels = [];

  // false: probe moves end without a contact
  hasContact = true;

  // Only Marlin can be without a workspace
  hasWorkspace = true;

  constructor({ isG53AlwaysAbsolute, isMarlin, reportPosition, reportContact }) {
    this.reportContact = reportContact;
    this.isMarlin = isMarlin;
    this.hasWorkspace = !isMarlin;
    this.isG53AlwaysAbsolute = isG53AlwaysAbsolute;
    this.reportPosition = reportPosition;
    this.report();
  }

  /**
   * @brief Calculates the machine Z at which the tool tip is at work Z0.
   * @return the machine Z
   */
  getWorkZeroZ() {
    return this.workOffset.z + this.toolOffset;
  }

  /**
   * @brief Reports the position. A controller polls it, so a new position arrives during a dwell.
   */
  report() {
    const { x, y, z } = this.position;
    this.reportPosition({
      mpos: { x, y, z },
      wpos: { x: x - this.workOffset.x, y: y - this.workOffset.y, z: z - this.getWorkZeroZ() },
    });
  }

  /**
   * @brief Runs one line written to the controller.
   * @param line - the line, with or without its line ending
   */
  run(line) {
    if (this.isMarlin && !line.startsWith('G53')) {
      // G91 G38.2 Z-1 -> G91
      line = line.replace(/^(G[\d.]+)\s+G.*$/, '$1');
    }

    const tofz = line.match(/^\{tofz:(.+)\}/);
    if (tofz) {
      this.toolOffset = Number(tofz[1]);
      this.report();
      return;
    }

    const has = (word) => new RegExp(`${word.replace('.', '\\.')}(?![\\d.])`).test(line);
    const words = {};
    ['x', 'y', 'z'].forEach(axis => {
      const word = line.match(new RegExp(`${axis}(-?[\\d.]+)`, 'i'));
      if (word) {
        words[axis] = Number(word[1]);
      }
    });

    if (has('G90')) {
      this.isRelative = false;
    }
    if (has('G91')) {
      this.isRelative = true;
    }
    if (has('G49')) {
      this.toolOffset = 0;
    }

    if (has('G54') && !this.hasWorkspace) {
      this.hasWorkspace = true;
      this.workOffset = { x: 0, y: 0, z: 0 };
    }

    if (has('G43.1')) {
      this.toolOffset = words.z;
    } else if (has('G10') || has('G92')) {
      Object.keys(words).forEach(axis => {
        this.workOffset[axis] = this.position[axis] - words[axis] - (axis === 'z' ? this.toolOffset : 0);
      });
    } else if (has('G38.2') || has('G38.3')) {
      this.probeTravels.push(words.z);
      const { x, y } = TOOL_PROBE_POSITION;
      const isAboveSetter = (this.position.x === x) && (this.position.y === y);
      const contactZ = (isAboveSetter ? SETTER_HEIGHT : STOCK_HEIGHT) + this.toolLength;
      expect(this.position.z + words.z).toBeLessThan(contactZ);
      this.position.z = contactZ - OVERSHOOT;
      this.reportContact({ ...this.position, z: contactZ }, this);
    } else if (has('G0') || has('G1')) {
      Object.keys(words).forEach(axis => {
        if (has('G53') && (this.isG53AlwaysAbsolute || !this.isRelative)) {
          this.position[axis] = words[axis] + (this.hasWorkspace ? 0 : this.workOffset[axis]);
        } else if (this.isRelative) {
          this.position[axis] += words[axis];
        } else {
          this.position[axis] = words[axis] + this.workOffset[axis] + (axis === 'z' ? this.toolOffset : 0);
        }
      });
    }
    if (!this.isMarlin || line === 'M114') {
      this.report();
    }
  }
}

// Grbl and Smoothie report the contact itself, in machine coordinates
const reportParameter = (controller) => ({ x, y, z }, { hasContact }) => {
  controller.runner.parse(`[PRB:${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}:${hasContact ? 1 : 0}]`);
};

const reportStatus = (runner) => ({ mpos, wpos }) => {
  runner.state = { ...runner.state, status: { ...runner.state.status, mpos, wpos } };
};

const CONTROLLERS = [
  { name: 'Grbl', ControllerClass: GrblController, isG53AlwaysAbsolute: true, createReporter: reportStatus, createContactReporter: reportParameter },
  { name: 'Smoothie', ControllerClass: SmoothieController, isG53AlwaysAbsolute: true, createReporter: reportStatus, createContactReporter: reportParameter },
  {
    name: 'TinyG',
    ControllerClass: TinyGController,
    isG53AlwaysAbsolute: false,
    createReporter: (runner) => ({ mpos, wpos }) => {
      runner.state = { ...runner.state, sr: { ...runner.state.sr, mpos, wpos } };
    },
    createContactReporter: (controller) => ({ x, y, z }, { hasContact }) => {
      controller.runner.parse(JSON.stringify({ prb: { e: hasContact ? 1 : 0, x, y, z } }));
    },
  },
  {
    name: 'Marlin',
    ControllerClass: MarlinController,
    isG53AlwaysAbsolute: false,
    isMarlin: true,
    // M114 reports the work position only
    createReporter: (runner) => ({ wpos }) => {
      runner.state = { ...runner.state, pos: { ...runner.state.pos, ...wpos } };
    },
    // Marlin has no contact report. The controller asks for the position after the probe move, which is where
    // the axis has stopped.
    createContactReporter: (controller) => (_contact, { position, workOffset }) => {
      controller.probedPosition = { x: 0, y: 0, z: position.z - workOffset.z };
      controller.probeRunner.addContact(controller.probedPosition);
    },
    stopError: OVERSHOOT,
  },
];

const controllers = [];

/**
 * @brief Connects a controller to a new machine model.
 * @param entry - the entry of CONTROLLERS
 * @param policy - the tool change policy
 * @param toolConfig - optional; tool settings that differ from TOOL_CONFIG
 * @return the controller, the machine, changeTool(toolLength), which runs one tool change and returns
 *   the machine position at each program pause, and runProbe(request), which runs a probe request
 */
const setup = ({ ControllerClass, isG53AlwaysAbsolute, isMarlin, createReporter, createContactReporter }, policy, toolConfig = {}) => {
  jest.spyOn(config, 'get').mockImplementation((key, defaultValue) => (
    { ...TOOL_CONFIG, ...toolConfig, 'tool.toolChangePolicy': policy, 'events': [], 'probe.profiles': PROBE_PROFILES }[key] ?? defaultValue
  ));
  const { controller } = createController(ControllerClass);
  clearInterval(controller.queryTimer);
  controllers.push(controller);

  const machine = new MachineModel({
    isG53AlwaysAbsolute,
    isMarlin,
    reportPosition: createReporter(controller.runner),
    reportContact: createContactReporter(controller),
  });
  let positionsAtPause = [];
  controller.connection = {
    isOpen: true,
    write: (data) => {
      const line = String(data).trim();
      if (line === 'M0') {
        positionsAtPause.push({ ...machine.position });
      }
      machine.run(line);
    },
  };

  const changeTool = (toolLength) => {
    positionsAtPause = [];
    machine.toolLength = toolLength;
    controller.command('tool:change');
    while (controller.feeder.size() > 0) {
      controller.feeder.unhold();
      controller.feeder.next();
    }
    return positionsAtPause;
  };

  const runProbe = (request) => {
    jest.spyOn(controller.runner, 'isIdle').mockReturnValue(true);
    jest.spyOn(controller.runner, 'getModalGroup').mockReturnValue({ units: 'G21', distance: 'G90', wcs: 'G54' });
    const callback = jest.fn();
    controller.command('probe:run', request, callback);
    while (controller.probeRunner.isBusy()) {
      controller.feeder.next();
    }
    expect(callback.mock.calls).toEqual([[null]]);
  };

  return { controller, machine, changeTool, runProbe };
};

/**
 * @brief Runs one tool change with a second line in flight, as after a start hook or at a Grbl prompt.
 *
 * The machine answers a line once it has run it, and the reply sends the next line. The controller
 * learns a new position only while the machine dwells.
 * @param controller - the controller
 * @param machine - the machine model
 * @param toolLength - the length of the new tool
 * @return the machine position at each program pause
 */
const changeToolWithTwoLinesInFlight = ({ controller, machine }, toolLength) => {
  const linesInFlight = [];
  const positionsAtPause = [];
  const reportPosition = machine.reportPosition;
  let position = null;
  machine.reportPosition = (nextPosition) => {
    position = nextPosition;
  };
  machine.report();
  controller.connection.write = (data) => linesInFlight.push(String(data).trim());

  machine.toolLength = toolLength;
  controller.command('tool:change');
  controller.feeder.next();
  while (linesInFlight.length > 0) {
    const line = linesInFlight.shift();
    if (line === 'M0') {
      positionsAtPause.push({ ...machine.position });
      controller.feeder.unhold();
      controller.feeder.next();
    }
    machine.run(line);
    if (line.startsWith('G4 ') || line === 'M114') {
      reportPosition(position);
    }
    if (line.startsWith('G10') && controller.type === GRBL) {
      // The EEPROM write garbles the line that arrives meanwhile
      linesInFlight.shift();
      controller.feeder.next();
    }
    controller.feeder.next();
  }

  machine.reportPosition = reportPosition;
  return positionsAtPause;
};

afterEach(() => {
  controllers.splice(0).forEach(controller => controller.destroy());
  jest.restoreAllMocks();
});

describe.each(CONTROLLERS)('$name', (entry) => {
  test.each([
    ['WCS', TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_WCS],
    ['TLO', TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_TLO],
    ['custom probing', TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_CUSTOM_PROBING],
  ])('returns to the tool change position after probing (%s)', (_policyName, policy) => {
    const { changeTool } = setup(entry, policy);

    expect(changeTool(22)).toEqual([TOOL_CHANGE_POSITION, TOOL_CHANGE_POSITION]);
  });

  test.each([
    ['WCS', TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_WCS],
    ['TLO', TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_TLO],
  ])('puts work Z0 at the stock top for every tool in a row (%s)', (_policyName, policy) => {
    const { machine, changeTool } = setup(entry, policy);

    const workZeroHeights = [22, 35, 27].map(toolLength => {
      changeTool(toolLength);
      return machine.getWorkZeroZ() - toolLength;
    });

    // Not lower by the overshoot, except on Marlin
    workZeroHeights.forEach(height => expect(height).toBeCloseTo(STOCK_HEIGHT - (entry.stopError || 0), 6));
  });

  test.each([
    ['WCS', TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_WCS],
    ['TLO', TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_TLO],
  ])('probes down by the tool probe distance (%s)', (_policyName, policy) => {
    const { machine, changeTool } = setup(entry, policy);

    changeTool(22);

    expect(machine.probeTravels).toEqual([-TOOL_PROBE_DISTANCE]);
  });

  test.each([
    ['WCS', TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_WCS],
    ['TLO', TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_TLO],
  ])('repeats the probing slowly after backing off (%s)', (_policyName, policy) => {
    const { machine, changeTool } = setup(entry, policy, {
      'tool.toolProbeReleaseDistance': 2,
      'tool.toolProbeSlowFeedrate': 5,
    });

    [22, 35].forEach(toolLength => {
      expect(changeTool(toolLength)).toEqual([TOOL_CHANGE_POSITION, TOOL_CHANGE_POSITION]);
      expect(machine.getWorkZeroZ() - toolLength).toBeCloseTo(STOCK_HEIGHT - (entry.stopError || 0), 6);
    });

    expect(machine.probeTravels).toEqual([-TOOL_PROBE_DISTANCE, -3, -TOOL_PROBE_DISTANCE, -3]);
  });

  test.each([
    ['WCS', TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_WCS],
    ['TLO', TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_TLO],
  ])('measures the tool in the spindle outside of a tool change (%s)', (_policyName, policy) => {
    const { machine, runProbe } = setup(entry, policy);
    machine.position = { x: 10, y: 20, z: -30 };
    machine.toolLength = 22;

    runProbe({ operation: 'tool' });

    expect(machine.getWorkZeroZ() - 22).toBeCloseTo(STOCK_HEIGHT - (entry.stopError || 0), 6);
    expect(machine.position).toEqual({ x: TOOL_PROBE_POSITION.x, y: TOOL_PROBE_POSITION.y, z: TOOL_CHANGE_POSITION.z });
  });

  test.each([
    ['the zero surface', 'probe-1', 0, 0],
    ['another surface', 'probe-1', 4, 4],
    ['a touch plate', 'plate-1', 1, 3],
  ])('measures the height of the setter from %s, whatever the active offset is', (_name, profileId, workPosition, contactPosition) => {
    const savedValues = {};
    jest.spyOn(config, 'set').mockImplementation((key, value) => {
      savedValues[key] = value;
    });
    const { controller, machine, runProbe } = setup(entry, TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_WCS);
    machine.toolLength = 40;
    machine.workOffset.z = -33;
    machine.position = { x: 10, y: 20, z: STOCK_HEIGHT + 40 + 5 };
    machine.report();
    // The clients load the height when they hear about the end
    const heightsAtEnd = [];
    jest.spyOn(controller, 'emit').mockImplementation((name, state) => {
      if (name === 'probe:state' && state.status === 'succeeded') {
        heightsAtEnd.push(savedValues['tool.touchPlateHeight']);
      }
    });

    runProbe({ operation: 'tool-setter', profileId, params: { workPosition } });

    // Marlin stops too low by the same distance both times
    expect(heightsAtEnd).toEqual([SETTER_HEIGHT - STOCK_HEIGHT + contactPosition]);
    expect(savedValues['tool.touchPlateHeightMeasuredAt']).toEqual(expect.any(Number));
    expect(controller.probeRunner.getState().results).toMatchObject([
      { type: 'setterHeight', value: expect.closeTo(SETTER_HEIGHT - STOCK_HEIGHT + contactPosition, 6) },
    ]);
    // The work offset stays
    expect(machine.workOffset.z).toBeCloseTo(-33, 6);
  });

  test('does not measure a tool if the tool change policy does not say how', () => {
    const { controller } = setup(entry, TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_CUSTOM_PROBING);
    const callback = jest.fn();

    controller.command('probe:preview', { operation: 'tool' }, callback);

    expect(callback).toHaveBeenCalledWith({ message: 'The tool change policy does not measure tools' });
  });

  if (entry.name !== 'Marlin') { // Marlin does not report whether G38.3 has touched
    test('sends nothing after a probe move without a contact, also outside of a program', () => {
      const { controller, machine, changeTool } = setup(entry, TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_WCS, {
        'tool.toolProbeCommand': 'G38.3',
      });
      const workZeroZ = machine.getWorkZeroZ();
      const lines = [];
      const { run } = machine;
      machine.run = (line) => {
        lines.push(line);
        run.call(machine, line);
      };
      machine.hasContact = false;

      changeTool(22);

      expect(lines[lines.length - 1]).toBe('G38.3 Z-50 F10');
      expect(controller.feeder.state.hold).toBe(false);
      expect(machine.getWorkZeroZ()).toBe(workZeroZ);
    });
  }

  test('returns to the program position', () => {
    const { machine, changeTool } = setup(entry, TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_WCS);
    const workZ = 7;
    machine.position = { x: 10, y: 20, z: machine.getWorkZeroZ() + workZ };

    changeTool(22);

    expect(machine.position).toEqual({ x: 10, y: 20, z: machine.getWorkZeroZ() + workZ });
  });

  test.each([
    ['WCS', TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_WCS],
    ['TLO', TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_TLO],
  ])('gives the same result with a second line in flight (%s)', (_policyName, policy) => {
    const { controller, machine } = setup(entry, policy);

    const results = [22, 35, 27].map(toolLength => {
      const positionsAtPause = changeToolWithTwoLinesInFlight({ controller, machine }, toolLength);
      return { positionsAtPause, stockHeight: Number((machine.getWorkZeroZ() - toolLength).toFixed(6)) };
    });

    const expectedResult = {
      positionsAtPause: [TOOL_CHANGE_POSITION, TOOL_CHANGE_POSITION],
      stockHeight: STOCK_HEIGHT - (entry.stopError || 0),
    };
    expect(results).toEqual([expectedResult, expectedResult, expectedResult]);
    expect(machine.probeTravels).toEqual([-TOOL_PROBE_DISTANCE, -TOOL_PROBE_DISTANCE, -TOOL_PROBE_DISTANCE]);
  });
});
