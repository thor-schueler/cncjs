import find from 'lodash/find';
import isPlainObject from 'lodash/isPlainObject';
import config from '../../services/configstore';

// A macro runs a saved probe routine with a line such as `%probe Vise front left` (see lib/probe/routines.js).
//
// The sequence depends on what the lines before it have done, e.g. a G55. So the Feeder is held at the line
// until the machine stands still and the controller has reported its state. Then the sequence is planned and
// takes the place of the line. If it does not finish, the rest of the macro is discarded as well.

export const MACRO_PROBE_COMMAND = '%probe';

// `%probe=1` and `%probe = 1` set a variable
const MACRO_PROBE_LINE = /^[ \t]*%probe[ \t]+([^\s=].*)$/i;
const MACRO_PROBE_LINES = new RegExp(MACRO_PROBE_LINE.source, 'im');

// How long the machine must stand still, in ms. A status report from before the last move may still say so.
export const MACRO_PROBE_SETTLE_TIME = 500;

/**
 * @brief Gets the name of the routine from a line of a macro.
 * @param line - the line
 * @return the text after %probe, with a comment if there is one; null if the line does not run a routine
 */
export const matchMacroProbe = (line) => {
  const match = String(line).match(MACRO_PROBE_LINE);
  return match ? match[1].trim() : null;
};

/**
 * @brief Checks whether G-code runs probe routines. A program cannot do that, only a macro.
 * @param gcode - the G-code
 * @return true if a line of it runs a routine
 */
export const hasMacroProbe = (gcode) => MACRO_PROBE_LINES.test(gcode);

/**
 * @brief Finds a routine by the text after %probe.
 * @param text - the name, in upper or lower case; a comment can follow after a semicolon
 * @return the routine, or undefined
 */
const findRoutine = (text) => {
  const routines = [].concat(config.get('probe.routines', [])).filter(isPlainObject);
  const normalize = (name) => String(name).trim().toLowerCase();
  // A name can have a semicolon as well
  return [text, text.replace(/;.*$/, '')]
    .map(name => routines.find(routine => normalize(routine.name) === normalize(name)))
    .find(Boolean);
};

/**
 * @brief Checks before a macro starts that all routines it runs exist.
 * @param content - the macro
 * @return a message for the client that names the first missing routine, or null
 */
export const getMacroProbeError = (content) => {
  const missing = String(content).split(/\r?\n/)
    .map(matchMacroProbe)
    .find(name => name !== null && !findRoutine(name));
  return (missing === undefined) ? null : `The macro was not started: the probe routine "${missing}" does not exist.`;
};

/**
 * @brief Runs the probe routines of a macro, one at a time.
 */
export class MacroProbe {
  // The line the Feeder is held at: { request, needsTest, holdReason, stillSince, isTouched, isTested }, or null
  current = null;

  /**
   * @param feeder - the Feeder of the controller
   * @param getMachine - returns what the controller knows about the machine:
   *   isStreamFree: false while a program owns the serial stream;
   *   isAlarm: true in alarm;
   *   isReady: false if the machine reports that it is moving, held or in alarm;
   *   hasOutstandingWrites: true while a line waits for its answer;
   *   parserStateTime: when the last answered parser state query was sent, as a timestamp in ms; Infinity if the
   *     state is known without a query;
   *   hasProbeInput: true if the controller reports the probe input, and isProbeActive: whether it is active
   * @param run - puts the sequence of a request in front of the queued lines and runs it. Returns a message if it
   *   cannot run, or null
   * @param onFail - called with (message, request) if a routine did not start, after the Feeder was reset
   */
  constructor({ feeder, getMachine, run, onFail }) {
    this.feeder = feeder;
    this.getMachine = getMachine;
    this.run = run;
    this.onFail = onFail;
  }

  /**
   * @brief Checks whether a macro waits for its routine to start. Stop and a reset discard the lines of the
   *   Feeder and its hold, and so this as well.
   * @return true until the sequence starts
   */
  isPending() {
    return this.current !== null && this.feeder.state.holdReason === this.current.holdReason;
  }

  /**
   * @brief Holds the Feeder at a %probe line.
   * @param name - the name of the routine
   * @return false if the routine cannot run, and the rest of the macro was discarded; otherwise true
   */
  hold(name) {
    const routine = findRoutine(name);
    const request = { routineId: routine?.id, routineName: routine?.name ?? name, isMacro: true };
    if (!routine) {
      this.fail(`The probe routine "${name}" does not exist.`, request);
      return false;
    }
    if (!this.getMachine().isStreamFree) {
      this.fail('A probe routine cannot run while a program runs or is paused.', request);
      return false;
    }

    const profile = find(config.get('probe.profiles', []), { id: routine.profileId });
    this.current = {
      request,
      needsTest: Boolean(profile?.isTestRequired),
      holdReason: null,
      stillSince: 0,
      isTouched: false,
      isTested: false,
    };
    this.setHold({ data: MACRO_PROBE_COMMAND, msg: routine.name });
    return true;
  }

  setHold(reason) {
    this.current.holdReason = reason;
    this.feeder.unhold();
    this.feeder.hold(reason);
  }

  /**
   * @brief Answers Continue. Where the controller reports the probe input, only a touch ends the test.
   * @return false if no routine is waiting, so that Continue is for another prompt
   */
  confirm() {
    if (!this.isPending()) {
      return false;
    }
    const { holdReason } = this.current;
    if (holdReason.isTest && !holdReason.hasProbeInput) {
      this.current.isTested = true;
    }
    // The clients have closed the prompt
    this.feeder.emit('change');
    return true;
  }

  /**
   * @brief Moves the waiting routine on. The controller calls this regularly.
   */
  update() {
    if (!this.isPending()) {
      this.current = null;
      return;
    }

    const { current } = this;
    const machine = this.getMachine();
    if (machine.isAlarm) {
      this.fail('The machine is in alarm.', current.request);
      return;
    }

    const now = Date.now();
    if (machine.hasOutstandingWrites || !machine.isReady) {
      current.stillSince = 0;
      return;
    }
    current.stillSince = current.stillSince || now;
    if ((now - current.stillSince < MACRO_PROBE_SETTLE_TIME) || (machine.parserStateTime < current.stillSince)) {
      return;
    }

    if (current.needsTest && !this.isTestFinished(machine)) {
      return;
    }

    this.current = null;
    this.feeder.unhold();
    const message = this.run(current.request);
    if (message) {
      this.fail(message, current.request);
    }
  }

  /**
   * @brief Asks the user to touch the probe by hand, and checks whether that is done.
   * @param machine - from getMachine()
   * @return true once the probe was touched and is free again, or once the user has confirmed the test
   */
  isTestFinished({ hasProbeInput, isProbeActive }) {
    const { current } = this;
    if (!current.holdReason.isTest) {
      this.setHold({
        data: MACRO_PROBE_COMMAND,
        msg: `Touch the probe by hand to test it (${current.request.routineName})`,
        isTest: true,
        hasProbeInput,
      });
    }
    if (hasProbeInput) {
      current.isTouched = current.isTouched || isProbeActive;
      current.isTested = current.isTouched && !isProbeActive;
    }
    return current.isTested;
  }

  fail(reason, request) {
    this.current = null;
    this.feeder.reset();
    this.onFail(`${reason} The rest of the macro was not sent.`, request);
  }
}
