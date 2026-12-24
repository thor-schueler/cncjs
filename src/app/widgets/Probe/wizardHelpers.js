import omit from 'lodash/omit';
import i18n from 'app/lib/i18n';
import {
  MEASUREMENT_DIAMETER,
  MEASUREMENT_SETTER_HEIGHT,
  PROBE_KIND_3D_PROBE,
  PROBE_KIND_NEEDLE,
  PROBE_KIND_TOUCH_PLATE,
  PROBE_OPERATION_BORE,
  PROBE_OPERATION_BOSS,
  PROBE_OPERATION_CORNER,
  PROBE_OPERATION_EDGE,
  PROBE_OPERATION_TOOL,
  PROBE_OPERATION_TOOL_SETTER,
  PROBE_OPERATION_Z,
  STEP_CANCEL_TOOL_OFFSET,
  STEP_MOVE_BY,
  STEP_MOVE_TO,
  STEP_MOVE_TO_MACHINE_POSITION,
  STEP_MOVE_TO_MIDDLE,
  STEP_PAUSE,
  STEP_PROBE,
  STEP_SET_TOOL_OFFSET,
  STEP_SET_WORK_POSITION
} from './constants';
import { formatFeedrate, formatLength } from './format';

// React escapes the texts, so i18next must not do it as well ("mm/min")
const RAW_VALUES = { escapeValue: false };

const ALL_OPERATIONS = [
  PROBE_OPERATION_Z,
  PROBE_OPERATION_EDGE,
  PROBE_OPERATION_CORNER,
  PROBE_OPERATION_BORE,
  PROBE_OPERATION_BOSS
];

// The operations that find a center, from two opposite sides in each axis
const CENTER_OPERATIONS = [PROBE_OPERATION_BORE, PROBE_OPERATION_BOSS];

// The operations each kind of probe can be used for, as in the server's lib/probe/profiles.js
export const KIND_OPERATIONS = {
  [PROBE_KIND_TOUCH_PLATE]: [PROBE_OPERATION_Z, PROBE_OPERATION_EDGE],
  [PROBE_KIND_3D_PROBE]: ALL_OPERATIONS,
  [PROBE_KIND_NEEDLE]: ALL_OPERATIONS
};

// Values of a new profile for each kind of probe, in mm and mm/min
const DEFAULT_PROFILES = {
  [PROBE_KIND_TOUCH_PLATE]: {
    tipDiameter: 0,
    plateThickness: 20,
    wallThickness: 10,
    retractDistance: 10,
    isTestRequired: true,
    // The tool has no give when it touches the plate
    fastFeedrate: 50
  },
  [PROBE_KIND_3D_PROBE]: {
    tipDiameter: 2,
    // The stylus is free after about three quarters of the tip diameter
    releaseDistance: 1.5
  },
  [PROBE_KIND_NEEDLE]: {
    tipDiameter: 1,
    isTestRequired: true
  }
};

// Operation parameters, in mm
export const DEFAULT_PARAMS = {
  side: 'left',
  corner: 'front-left',
  isInside: false,
  // From the measured surface to the zero point, positive in the direction the probe moves
  zeroOffset: 0,
  zeroOffsetX: 0,
  zeroOffsetY: 0,
  // The center of a bore or boss
  workPositionX: 0,
  workPositionY: 0,
  sideDistance: 10,
  pocketSize: 40,
  axes: 'xy',
  diameter: 20,
  // For a rectangular pocket or boss, the diameter is its width in X
  isRectangular: false,
  sizeY: 20,
  // How far beside a boss the probe goes down, and how far
  clearance: 5,
  depth: 5,
  toolDiameter: 6
};

// Operations that leave the work position as it is, unless the user wants to set it
export const DEFAULT_MEASURE_ONLY_OPERATIONS = CENTER_OPERATIONS;

/**
 * @brief Creates the data of a new probe profile.
 * @param kind - the kind of the probe
 * @return the profile, without an ID and with an empty name
 */
export const createProfile = (kind) => ({
  name: '',
  kind,
  switchType: 'NO',
  operations: KIND_OPERATIONS[kind],
  isTestRequired: false,
  plateThickness: 0,
  wallThickness: 0,
  searchDistance: 15,
  releaseDistance: 1,
  pauseDuration: 0.5,
  retractDistance: 5,
  fastFeedrate: 100,
  slowFeedrate: 25,
  travelFeedrate: 500,
  ...DEFAULT_PROFILES[kind]
});

export const getKindName = (kind) => ({
  [PROBE_KIND_TOUCH_PLATE]: i18n._('Touch plate'),
  [PROBE_KIND_3D_PROBE]: i18n._('3D probe'),
  [PROBE_KIND_NEEDLE]: i18n._('Needle')
}[kind]);

export const getOperationName = (operation) => ({
  [PROBE_OPERATION_Z]: i18n._('Surface (Z)'),
  [PROBE_OPERATION_EDGE]: i18n._('Side'),
  [PROBE_OPERATION_CORNER]: i18n._('Corner'),
  [PROBE_OPERATION_BORE]: i18n._('Bore'),
  [PROBE_OPERATION_BOSS]: i18n._('Boss'),
  [PROBE_OPERATION_TOOL]: i18n._('Tool'),
  [PROBE_OPERATION_TOOL_SETTER]: i18n._('Touch Plate Height')
}[operation]);

export const getSideName = (side) => ({
  'left': i18n._('Left'),
  'right': i18n._('Right'),
  'front': i18n._('Front'),
  'back': i18n._('Back')
}[side]);

export const getCornerName = (corner) => ({
  'front-left': i18n._('Front left'),
  'front-right': i18n._('Front right'),
  'back-left': i18n._('Back left'),
  'back-right': i18n._('Back right')
}[corner]);

/**
 * @brief Gets the direction in which an operation probes each axis. A bore and a boss are probed in both directions.
 * @param operation - the operation
 * @param params - the parameters of the wizard or of a request
 * @return 1 or -1 for each probed axis, e.g. { X: 1, Y: -1 }
 */
export const getProbeDirections = (operation, params) => {
  if (operation === PROBE_OPERATION_Z) {
    return { Z: -1 };
  }
  if (operation === PROBE_OPERATION_EDGE) {
    return { left: { X: 1 }, right: { X: -1 }, front: { Y: 1 }, back: { Y: -1 } }[params.side];
  }
  if (operation === PROBE_OPERATION_CORNER) {
    // Inside a pocket, the probe moves outward
    const direction = params.isInside ? -1 : 1;
    return {
      X: params.corner.endsWith('left') ? direction : -direction,
      Y: params.corner.startsWith('front') ? direction : -direction
    };
  }
  return {};
};

/**
 * @brief Converts the offsets to the zero point to the work positions of the measured surfaces.
 * @param operation - the operation
 * @param params - the parameters of the wizard; an offset is null while its text is not a number
 * @return the work position parameters for the server, NaN without an offset; empty for a bore or boss, which
 *   have no offsets
 */
export const getWorkPositions = (operation, params) => {
  const directions = getProbeDirections(operation, params);
  return Object.keys(directions).reduce((acc, axis) => {
    const suffix = (operation === PROBE_OPERATION_CORNER) ? axis : '';
    const offset = params[`zeroOffset${suffix}`];
    // The zero point is further in the probe direction, so the surface is on its other side. Adding 0 turns
    // -0 into 0.
    return { ...acc, [`workPosition${suffix}`]: (offset === null) ? NaN : (-directions[axis] * offset) + 0 };
  }, {});
};

/**
 * @brief Checks whether an operation that finds a center has its own size for each axis.
 * @param params - the parameters of the wizard or of a request
 * @return true for a rectangle
 */
export const isRectangle = ({ axes, isRectangular = true, sizeY }) => (axes === 'xy') && isRectangular && (sizeY !== undefined);

/**
 * @brief Selects the parameters an operation uses.
 * @param operation - the operation
 * @param profile - the selected probe profile
 * @param params - all parameters of the wizard
 * @param isMeasureOnly - whether the run leaves the work position as it is
 * @return the parameters for the server, or null if one of them is not a valid number
 */
export const getOperationParams = (operation, profile, params, isMeasureOnly = false) => {
  const isTouchPlate = (profile.kind === PROBE_KIND_TOUCH_PLATE);
  const keys = {
    [PROBE_OPERATION_Z]: [],
    [PROBE_OPERATION_EDGE]: ['side', isTouchPlate && 'toolDiameter'],
    [PROBE_OPERATION_CORNER]: ['corner', 'isInside', params.isInside ? 'pocketSize' : 'sideDistance'],
    [PROBE_OPERATION_BORE]: ['axes', 'workPositionX', 'workPositionY', 'diameter', isRectangle(params) && 'sizeY'],
    [PROBE_OPERATION_BOSS]: ['axes', 'workPositionX', 'workPositionY', 'diameter', isRectangle(params) && 'sizeY', 'clearance', 'depth']
  }[operation].filter(Boolean);
  const workPositions = getWorkPositions(operation, params);

  const isPositive = (key) => !keys.includes(key) || params[key] >= 0.1;
  const isValid = keys.every(key => params[key] !== null && params[key] !== undefined) &&
    Object.values(workPositions).every(Number.isFinite) &&
    ['sideDistance', 'pocketSize', 'diameter', 'sizeY', 'clearance', 'depth'].every(isPositive) &&
    (!keys.includes('toolDiameter') || params.toolDiameter >= 0);
  if (!isValid) {
    return null;
  }

  return keys.reduce((acc, key) => ({ ...acc, [key]: params[key] }), { ...workPositions, isMeasureOnly });
};

/**
 * @brief Converts the parameters of a saved routine to those of the wizard, the reverse of getOperationParams().
 * @param routine - the routine: { operation, params, ... }
 * @return the wizard's parameters that the routine sets
 */
export const getRoutineParams = ({ operation, params }) => {
  const otherParams = omit(params, ['isMeasureOnly', 'workPosition', 'workPositionX', 'workPositionY']);
  if (CENTER_OPERATIONS.includes(operation)) {
    // The position of the center, not an offset
    return {
      ...otherParams,
      isRectangular: isRectangle(params),
      workPositionX: params.workPositionX ?? 0,
      workPositionY: params.workPositionY ?? 0
    };
  }

  const directions = getProbeDirections(operation, params);
  return Object.keys(directions).reduce((acc, axis) => {
    const suffix = (operation === PROBE_OPERATION_CORNER) ? axis : '';
    return { ...acc, [`zeroOffset${suffix}`]: (-directions[axis] * (params[`workPosition${suffix}`] ?? 0)) + 0 };
  }, otherParams);
};

/**
 * @brief Describes where the probe must be before the operation starts.
 * @param operation - the operation
 * @param params - the parameters of the wizard
 * @return the instruction
 */
export const getStartInstruction = (operation, params) => {
  if (operation === PROBE_OPERATION_TOOL) {
    return i18n._('The tool goes to the tool probe position, from any position of the machine.');
  }
  if (operation === PROBE_OPERATION_TOOL_SETTER) {
    return i18n._('Start above the surface, within the search distance. The probe touches the surface first, and then the touch plate at the tool probe position.');
  }
  if (operation === PROBE_OPERATION_Z) {
    return i18n._('Start above the surface, within the search distance.');
  }
  if (operation === PROBE_OPERATION_EDGE) {
    return i18n._('Start next to the selected side, below the top of the workpiece, within the search distance.');
  }
  if (operation === PROBE_OPERATION_BORE) {
    return i18n._('Start anywhere inside the bore, below its edge.');
  }
  if (operation === PROBE_OPERATION_BOSS) {
    return i18n._('Start above the middle of the boss, just above its top.');
  }
  if (params.isInside) {
    return i18n._('Start inside the pocket, below its edge.');
  }
  return i18n._('Start diagonally off the selected corner, below the top of the workpiece.');
};

/**
 * @brief Collects what the user should know before the operation runs.
 * @param operation - the operation
 * @param profile - the selected probe profile; null for an operation without a probe
 * @return the warnings
 */
export const getWarnings = (operation, profile) => {
  const warnings = [];
  if ([PROBE_OPERATION_TOOL, PROBE_OPERATION_TOOL_SETTER].includes(operation)) {
    warnings.push(i18n._('This run moves to machine positions. Home the machine first, and keep the way to the tool probe position clear.'));
  }
  if (operation === PROBE_OPERATION_TOOL_SETTER) {
    warnings.push(i18n._('Tools measured before have used the old height. Measure the tool again before you cut.'));
  }
  if (operation === PROBE_OPERATION_TOOL) {
    return warnings; // it uses no probe
  }
  if (operation === PROBE_OPERATION_Z && profile.kind !== PROBE_KIND_TOUCH_PLATE) {
    warnings.push(i18n._('This Z position is valid for the probe only. Set Z again with the tool before you cut.'));
  }
  if (operation === PROBE_OPERATION_BOSS) {
    warnings.push(i18n._('The probe moves out over the workpiece and goes down beside it. Nothing may be in its way there, such as a clamp.'));
  }
  if (profile.kind === PROBE_KIND_NEEDLE) {
    warnings.push(i18n._('The workpiece must conduct electricity and be connected to the probe circuit.'));
  }
  return warnings;
};

/**
 * @brief Gets the fields for the work position an operation sets.
 * @param operation - the operation
 * @param params - the parameters of the wizard
 * @return a list of { key, axis }: the parameter and its axis
 */
export const getWorkPositionFields = (operation, params) => {
  if (CENTER_OPERATIONS.includes(operation)) {
    return [
      { key: 'workPositionX', axis: 'X' },
      { key: 'workPositionY', axis: 'Y' }
    ].filter(({ axis }) => params.axes.includes(axis.toLowerCase()));
  }
  return Object.keys(getProbeDirections(operation, params)).map(axis => ({
    key: (operation === PROBE_OPERATION_CORNER) ? `zeroOffset${axis}` : 'zeroOffset',
    axis
  }));
};

export const getWorkPositionTitle = (operation) => ({
  [PROBE_OPERATION_Z]: i18n._('Offset from the surface to the zero point'),
  [PROBE_OPERATION_EDGE]: i18n._('Offset from the side to the zero point'),
  [PROBE_OPERATION_CORNER]: i18n._('Offset from the corner to the zero point'),
  [PROBE_OPERATION_BORE]: i18n._('The center becomes'),
  [PROBE_OPERATION_BOSS]: i18n._('The center becomes')
}[operation]);

/**
 * @brief Explains a field of the work position.
 * @param operation - the operation
 * @param axis - the axis of the field
 * @return the text of the tooltip
 */
export const getWorkPositionHelp = (operation, axis) => {
  if (CENTER_OPERATIONS.includes(operation)) {
    return i18n._('The {{axis}} position of the center in your program. Enter 0 if the center is the zero point.', { axis });
  }
  if (operation === PROBE_OPERATION_Z) {
    return i18n._('How far the zero point of your program is below the surface. Enter 0 if it is on the surface, or the height of the stock if it is at the bottom. A negative value is above the surface. The thickness of a touch plate is already taken into account.');
  }
  return i18n._('How far the zero point of your program is from here in {{axis}}, in the direction the probe moves: into the stock. Enter 0 if the zero point is here, or half the size of the stock if it is in the middle. A negative value is in the opposite direction. The size of the probe is already taken into account.', { axis });
};

export const getSideDistanceHelp = () => i18n._('How far the probe moves sideways before it probes each side: the dashed line in the picture. The probe starts diagonally off the corner, so enter more than its distance to the corner. Otherwise it passes the workpiece without touching it. Enter more if the corner is rounded or chamfered.');

export const getClearanceHelp = () => i18n._('How far beside the boss the probe goes down. Enter more than your diameter could be too small, or the probe goes down onto the boss.');

export const getDepthHelp = () => i18n._('How far the probe goes down beside the boss, from the height where it starts. It must reach below the top edge, but not touch what is underneath.');

/**
 * @brief Explains what a single axis is for.
 * @param operation - an operation that finds a center
 * @return the text
 */
export const getSingleAxisHelp = (operation) => ((operation === PROBE_OPERATION_BORE)
  ? i18n._('X or Y alone finds the middle of a slot and its width.')
  : i18n._('X or Y alone finds the middle of a web and its width.'));

const getDirectionName = (axis, distance) => `${axis}${(distance < 0) ? '−' : '+'}`;

/**
 * @brief Describes a step of a probe operation.
 * @param step - the step (see the server's lib/probe/operations.js)
 * @param units - the display units
 * @param wcs - the work coordinate system the operation sets
 * @return the description
 */
export const getStepDescription = (step, { units, wcs }) => {
  const { type, axis } = step;

  if (type === STEP_PROBE) {
    const values = {
      direction: getDirectionName(axis, step.distance),
      distance: formatLength(Math.abs(step.distance), units),
      feedrate: formatFeedrate(step.feedrate, units),
      interpolation: RAW_VALUES
    };
    return step.isSlowPass
      ? i18n._('Probe {{direction}} again slowly, at {{feedrate}}', values)
      : i18n._('Probe {{direction}} up to {{distance}}, at {{feedrate}}', values);
  }
  if (type === STEP_MOVE_BY) {
    return i18n._('Move {{direction}} by {{distance}}', {
      direction: getDirectionName(axis, step.distance),
      distance: formatLength(Math.abs(step.distance), units),
      interpolation: RAW_VALUES
    });
  }
  if (type === STEP_MOVE_TO) {
    return i18n._('Move {{axis}} to {{distance}} from the contact', {
      axis,
      distance: formatLength(Math.abs(step.offset), units),
      interpolation: RAW_VALUES
    });
  }
  if (type === STEP_MOVE_TO_MIDDLE) {
    return i18n._('Move to the middle in {{axis}}', { axis });
  }
  if (type === STEP_PAUSE) {
    return i18n._('Wait {{duration}} s', { duration: step.duration });
  }
  if (type === STEP_SET_WORK_POSITION) {
    return i18n._('Set {{wcs}}: measured position = {{position}}', {
      wcs,
      position: step.positions
        .map(({ axis, surfaceValue }) => `${axis}${formatLength(surfaceValue, units, { hasUnit: false })}`)
        .join(' '),
      interpolation: RAW_VALUES
    });
  }
  if (type === STEP_MOVE_TO_MACHINE_POSITION) {
    return i18n._('Move to machine position {{position}}', {
      position: Object.keys(step.position)
        .map(key => `${key.toUpperCase()}${formatLength(step.position[key], units, { hasUnit: false })}`)
        .join(' '),
      interpolation: RAW_VALUES
    });
  }
  if (type === STEP_CANCEL_TOOL_OFFSET) {
    return i18n._('Cancel the tool length offset');
  }
  if (type === STEP_SET_TOOL_OFFSET) {
    return i18n._('Set the tool length offset: measured position = {{position}}', {
      position: `Z${formatLength(step.value, units, { hasUnit: false })}`,
      interpolation: RAW_VALUES
    });
  }
  return type;
};

/**
 * @brief Describes the results of a probe run.
 * @param run - the state of the run (see the server's controllers/utils/probe-sequence.js)
 * @param units - the display units
 * @return a list of { name, value, note }
 */
export const getResultRows = ({ request, results, steps, wcs }, units) => {
  const names = {
    [PROBE_OPERATION_Z]: i18n._('Surface (Z)'),
    [PROBE_OPERATION_EDGE]: i18n._('Side'),
    [PROBE_OPERATION_CORNER]: i18n._('Corner'),
    [PROBE_OPERATION_BORE]: i18n._('Center'),
    [PROBE_OPERATION_BOSS]: i18n._('Center')
  };
  const { positions = [] } = { ...steps.find(({ type }) => type === STEP_SET_WORK_POSITION) };

  return results.map(({ type, axis, value, expectedValue }) => {
    if (type === MEASUREMENT_DIAMETER) {
      const difference = value - expectedValue;
      return {
        // One axis measures a slot or a web
        name: (request.params.axes === 'xy' && !isRectangle(request.params)) ? i18n._('Diameter') : `${i18n._('Width')} ${axis}`,
        value: formatLength(value, units, { isFixed: true }),
        note: `${(difference < 0) ? '−' : '+'}${formatLength(Math.abs(difference), units, { isFixed: true })}`
      };
    }

    if (type === MEASUREMENT_SETTER_HEIGHT) {
      return {
        name: i18n._('Touch Plate Height'),
        value: formatLength(value, units, { isFixed: true }),
        note: i18n._('saved')
      };
    }

    const newPosition = positions.find(position => position.axis === axis);
    return {
      name: (request.operation === PROBE_OPERATION_Z) ? names[PROBE_OPERATION_Z] : `${names[request.operation]} ${axis}`,
      value: formatLength(value, units, { isFixed: true }),
      note: newPosition
        ? i18n._('now {{wcs}} {{position}}', {
          wcs,
          position: `${axis}${formatLength(newPosition.surfaceValue, units, { hasUnit: false })}`,
          interpolation: RAW_VALUES
        })
        : ''
    };
  });
};
