import isPlainObject from 'lodash/isPlainObject';
import pick from 'lodash/pick';
import { WCS_NUMBERS } from './gcode';
import { planProbeOperation } from './operations';

// A probe routine is a saved probe request: an operation with its probe profile and parameters. The sequence is
// planned again for each run, so a routine uses the current values of its profile. All lengths are in mm.

// The parameters of all operations (see operations.js)
const PARAM_KEYS = [
  'isMeasureOnly',
  'workPosition',
  'workPositionX',
  'workPositionY',
  'side',
  'toolDiameter',
  'corner',
  'isInside',
  'sideDistance',
  'pocketSize',
  'axes',
  'diameter',
  'sizeY',
  'clearance',
  'depth',
];

const normalizeName = (name) => name.trim().toLowerCase();

/**
 * @brief Checks probe routine data from a client.
 * @param data - { name, profileId, operation, params, wcs }; without wcs, the routine sets the work coordinate
 *   system that is active when it runs
 * @param profiles - all probe profiles
 * @param otherRoutines - all other routines; two routines cannot have the same name
 * @return { routine } with the checked data, or { error } with a message for the client
 */
export const validateProbeRoutine = (data, { profiles, otherRoutines }) => {
  const { name, profileId, operation, params = {}, wcs } = { ...data };

  if (typeof name !== 'string' || name.trim().length === 0 || /[\r\n]/.test(name.trim())) {
    return { error: 'The "name" parameter must be a text of one line' };
  }

  if (otherRoutines.some(routine => normalizeName(routine.name) === normalizeName(name))) {
    return { error: `A routine with the name "${name.trim()}" already exists` };
  }

  if (wcs && !Object.prototype.hasOwnProperty.call(WCS_NUMBERS, wcs)) {
    return { error: `The "wcs" parameter must be one of: ${Object.keys(WCS_NUMBERS).join(', ')}` };
  }

  if (!isPlainObject(params)) {
    return { error: 'The "params" parameter must be an object' };
  }

  const profile = profiles.find(({ id }) => id === profileId);
  if (!profile) {
    return { error: 'The probe profile does not exist' };
  }

  const routine = {
    name: name.trim(),
    profileId,
    operation,
    params: pick(params, PARAM_KEYS),
    ...(wcs && { wcs }),
  };

  try {
    planProbeOperation(operation, profile, routine.params);
  } catch (err) {
    return { error: err.message };
  }

  return { routine };
};
