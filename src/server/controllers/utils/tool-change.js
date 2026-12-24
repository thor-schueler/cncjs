import { createProbeGcode } from '../../lib/probe/gcode';
import { planToolProbing } from '../../lib/probe/tool';
import config from '../../services/configstore';
import {
  IMPERIAL_UNITS,
  METRIC_UNITS,
  TOOL_CHANGE_POLICY_IGNORE_M6_COMMANDS,
  TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_TLO,
  TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_WCS,
} from '../constants';
import { MARLIN } from '../Marlin/constants';

// The tool number for the built-in tool-change sequence (#1101 §6). The prompt names the tool from
// the program, not from the controller's parser state: when the M6 block is still waiting in the
// Sender (the receive buffer was full), the controller has not seen its T word yet and still reports
// the previous tool.

/**
 * @brief Finds the tool number in a parsed G-code block.
 * @param words - the block's words, as gcode-parser returns them with flatten (e.g. ['T2', 'M6'])
 * @return the tool number of the block's T word, or null if it has none
 */
export const findToolNumber = (words) => {
  const toolWord = (Array.isArray(words) ? words : []).find((word) => /^T\d+(\.0*)?$/i.test(String(word)));

  return toolWord ? parseInt(String(toolWord).slice(1), 10) : null;
};

/**
 * @brief Tells whether a value is a tool number.
 * @param tool - the value
 * @return true if it is a non-negative integer
 */
export const isToolNumber = (tool) => Number.isInteger(tool) && (tool >= 0);

/**
 * @brief Builds the message of the tool-change prompt.
 * @param tool - the tool number, or null if it is not known
 * @return the message, e.g. 'Tool Change T2'
 */
export const getToolChangeMessage = (tool) => {
  return isToolNumber(tool) ? `Tool Change T${tool}` : 'Tool Change';
};

/**
 * @brief Reads the tool settings.
 * @return the settings, with lengths in mm and feedrates in mm/min
 */
export const getToolSettings = () => {
  const getNumber = (key, defaultValue) => Number(config.get(`tool.${key}`, defaultValue)) || 0;

  return {
    toolChangePolicy: config.get('tool.toolChangePolicy', TOOL_CHANGE_POLICY_IGNORE_M6_COMMANDS),
    toolChangeZ: getNumber('toolChangeZ', 0),
    toolProbeX: getNumber('toolProbeX', 0),
    toolProbeY: getNumber('toolProbeY', 0),
    toolProbeZ: getNumber('toolProbeZ', 0),
    toolProbeCommand: config.get('tool.toolProbeCommand', 'G38.2'),
    toolProbeDistance: getNumber('toolProbeDistance', 1),
    toolProbeFeedrate: getNumber('toolProbeFeedrate', 10),
    toolProbeReleaseDistance: getNumber('toolProbeReleaseDistance', 0),
    toolProbeSlowFeedrate: getNumber('toolProbeSlowFeedrate', 10),
    touchPlateHeight: getNumber('touchPlateHeight', 0),
  };
};

/**
 * @brief Checks whether cncjs itself measures the tools: with the other policies it does not know how.
 * @param toolChangePolicy - the tool change policy
 * @return true for the WCS and the TLO policy
 */
export const isToolMeasuredByPolicy = (toolChangePolicy) => [
  TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_WCS,
  TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_TLO,
].includes(toolChangePolicy);

/**
 * @brief Checks whether a tool measurement sets the tool length offset or the work position.
 * @param toolChangePolicy - the tool change policy
 * @param controllerType - the controller type
 * @return true for the tool length offset. Marlin has none.
 */
export const usesToolOffset = (toolChangePolicy, controllerType) => (
  (toolChangePolicy === TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_TLO) && (controllerType !== MARLIN)
);

/**
 * @brief Creates the lines that probe the tool and set Z in the tool-change sequence. The tool is above the
 *   setter, in G90.
 * @param controllerType - the controller type
 * @param modal - the active modal groups
 * @return the lines
 */
export const createToolProbeLines = ({ controllerType, modal }) => {
  const settings = getToolSettings();
  const steps = planToolProbing(settings, usesToolOffset(settings.toolChangePolicy, controllerType));
  const units = (modal.units === 'G20') ? IMPERIAL_UNITS : METRIC_UNITS;

  return createProbeGcode(steps, {
    controllerType,
    units,
    distanceMode: 'G90',
    wcs: modal.wcs || 'G54',
    hasLineInFlight: true,
  }).lines;
};
