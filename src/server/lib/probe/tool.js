import {
  MEASUREMENT_SETTER_HEIGHT,
  SLOW_PASS_MARGIN,
  STEP_CANCEL_TOOL_OFFSET,
  STEP_MOVE_BY,
  STEP_MOVE_TO_MACHINE_POSITION,
  STEP_PAUSE,
  STEP_PROBE,
  STEP_SET_TOOL_OFFSET,
  STEP_SET_WORK_POSITION,
  getNumber,
  measureSurface,
  moveTo,
} from './operations';
import { PROBE_KIND_TOUCH_PLATE, PROBE_OPERATION_Z } from './profiles';

// Plans for the tool setter, the touch plate at the tool probe position. Every tool touches it, so it
// makes up for the different tool lengths. All lengths are in mm and all feedrates in mm/min. The steps
// are described in operations.js.

// Operations of a probe request that use the tool settings
export const PROBE_OPERATION_TOOL = 'tool';
export const PROBE_OPERATION_TOOL_SETTER = 'tool-setter';

// The moves away from the setter
const LIFT_FEEDRATE = 300;
const DEFAULT_LIFT_DISTANCE = 1;

// How long the tool is off the setter before the slow pass, in seconds
const PAUSE_DURATION = 0.5;

const moveToMachinePosition = (position) => ({ type: STEP_MOVE_TO_MACHINE_POSITION, position });

/**
 * @brief Plans to touch the setter with the tool and to set Z. The tool is above the setter, at the tool
 *   probe position.
 *
 * Z is set from the contact and not from where the axis has stopped, which is slightly lower.
 *
 * @param settings - toolProbeCommand, toolProbeDistance, toolProbeFeedrate, touchPlateHeight;
 *   toolProbeReleaseDistance: how far to back off before a slow second pass; 0 for a single pass;
 *   toolProbeSlowFeedrate: the feedrate of the second pass
 * @param usesToolOffset - true to set the tool length offset, false to set the work position
 * @return the steps
 */
export const planToolProbing = (settings, usesToolOffset) => {
  const {
    toolProbeCommand,
    toolProbeDistance,
    toolProbeFeedrate,
    toolProbeReleaseDistance,
    toolProbeSlowFeedrate,
    touchPlateHeight,
  } = settings;
  // G38.4 and G38.5 move away from the setter until the contact is lost, so they have nothing to repeat
  const hasSlowPass = (toolProbeReleaseDistance > 0) && ['G38.2', 'G38.3'].includes(toolProbeCommand);
  const probe = { type: STEP_PROBE, axis: 'Z', command: toolProbeCommand };
  const firstPass = { ...probe, distance: -toolProbeDistance, feedrate: toolProbeFeedrate, isSlowPass: false };

  const probeSteps = hasSlowPass ? [
    firstPass,
    { type: STEP_MOVE_BY, axis: 'Z', distance: toolProbeReleaseDistance, feedrate: LIFT_FEEDRATE },
    { type: STEP_PAUSE, duration: PAUSE_DURATION },
    {
      ...probe,
      distance: -(toolProbeReleaseDistance + SLOW_PASS_MARGIN),
      feedrate: toolProbeSlowFeedrate,
      isSlowPass: true,
      contact: 'z1',
    },
  ] : [
    { ...firstPass, contact: 'z1' },
  ];

  if (usesToolOffset) {
    return [
      // The contact must not include the offset of the previous tool
      { type: STEP_CANCEL_TOOL_OFFSET },
      ...probeSteps,
      { type: STEP_SET_TOOL_OFFSET, contact: 'z1', value: touchPlateHeight },
    ];
  }

  const liftDistance = hasSlowPass ? toolProbeReleaseDistance : DEFAULT_LIFT_DISTANCE;
  return [
    ...probeSteps,
    moveTo({ travelFeedrate: LIFT_FEEDRATE }, 'Z', 'z1', liftDistance),
    {
      type: STEP_SET_WORK_POSITION,
      positions: [{ axis: 'Z', value: touchPlateHeight + liftDistance, surfaceValue: touchPlateHeight }],
    },
  ];
};

/**
 * @brief Plans to measure the tool in the spindle outside of a tool change: it goes to the setter and
 *   back up again.
 * @param settings - the tool settings: see planToolProbing(), and toolChangeZ, toolProbeX, toolProbeY and
 *   toolProbeZ, in machine coordinates
 * @param usesToolOffset - see planToolProbing()
 * @return { steps, measurements }
 */
export const planToolMeasurement = (settings, usesToolOffset) => {
  const { toolChangeZ, toolProbeX, toolProbeY, toolProbeZ } = settings;

  return {
    steps: [
      moveToMachinePosition({ z: toolChangeZ }),
      moveToMachinePosition({ x: toolProbeX, y: toolProbeY }),
      moveToMachinePosition({ z: toolProbeZ }),
      ...planToolProbing(settings, usesToolOffset),
      moveToMachinePosition({ z: toolChangeZ }),
    ],
    measurements: [],
  };
};

/**
 * @brief Plans to measure the height of the setter above the zero point: the same probe touches a surface
 *   of the workpiece and then the setter. The length of the probe is in both contacts, so it cancels out.
 *
 * The probe starts above the surface. Above the setter it moves down from the tool change Z with a probe
 * move all the way, because it can be longer than the tools.
 *
 * @param profile - the probe profile
 * @param params - workPosition: the work Z of the surface (default 0)
 * @param settings - the tool settings: toolChangeZ, toolProbeX, toolProbeY, toolProbeZ, toolProbeDistance
 * @return { steps, measurements }. Throws an Error with a message for the client if the request is not valid
 */
export const planToolSetterMeasurement = (profile, params, settings) => {
  if (!profile.operations.includes(PROBE_OPERATION_Z)) {
    throw new Error(`The probe "${profile.name}" is not set up for this operation`);
  }

  const surfaceValue = getNumber({ ...params }, 'workPosition', { defaultValue: 0 });
  const plateThickness = (profile.kind === PROBE_KIND_TOUCH_PLATE) ? profile.plateThickness : 0;
  const { toolChangeZ, toolProbeX, toolProbeY, toolProbeZ, toolProbeDistance } = settings;
  if (toolChangeZ <= toolProbeZ) {
    throw new Error('The tool change position must be higher than the tool probe position (Z)');
  }

  return {
    steps: [
      ...measureSurface(profile, 'Z', -1, profile.searchDistance, 'z1'),
      moveTo(profile, 'Z', 'z1', profile.retractDistance),
      moveToMachinePosition({ z: toolChangeZ }),
      moveToMachinePosition({ x: toolProbeX, y: toolProbeY }),
      ...measureSurface(profile, 'Z', -1, (toolChangeZ - toolProbeZ) + toolProbeDistance, 'z2'),
      moveToMachinePosition({ z: toolChangeZ }),
    ],
    measurements: [
      { type: MEASUREMENT_SETTER_HEIGHT, axis: 'Z', contacts: ['z1', 'z2'], offset: surfaceValue + plateThickness },
    ],
  };
};
