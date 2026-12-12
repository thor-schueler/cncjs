// The job's reservation of the serial stream (the "writer reservation" of #1101 §2).
//
// From Start until the job releases it, the job owns the serial stream: client requests are
// refused (see client-requests.js) and the Feeder is locked, so no other writer's line reaches the
// port between the program's lines. Stop does not end the reservation at once. The lines already
// written are still being answered and the machine may still move, so the reservation stays until
// the controller sees both settle, or until the firmware confirms that a reset discarded them.

// No job owns the stream
export const JOB_STREAM_FREE = 'free';
// Start reserved the stream; the job runs or is paused
export const JOB_STREAM_ACTIVE = 'active';
// The job was stopped; its unanswered lines or its moves are still outstanding
export const JOB_STREAM_SETTLING = 'settling';
// The job was stopped while the firmware holds its moves (feed hold), or the controller is being
// reset; only a confirmed reset or discard ends the reservation
export const JOB_STREAM_AWAITING_DISCARD = 'awaiting-discard';

class JobStreamReservation {
  state = {
    phase: JOB_STREAM_FREE,
    unansweredProgramLines: 0,
  };

  /**
   * @brief Creates the reservation for a controller.
   * @param feeder - the controller's Feeder; it is locked while the stream is reserved
   */
  constructor({ feeder }) {
    this.feeder = feeder;
  }

  /**
   * @brief Returns the reservation phase.
   * @return JOB_STREAM_FREE, JOB_STREAM_ACTIVE, JOB_STREAM_SETTLING or JOB_STREAM_AWAITING_DISCARD
   */
  getPhase() {
    return this.state.phase;
  }

  /**
   * @brief Tells whether no job owns the stream.
   * @return true if the stream is free
   */
  isFree() {
    return this.state.phase === JOB_STREAM_FREE;
  }

  /**
   * @brief Reserves the stream for a job about to start and locks the Feeder.
   * @return true if the stream was reserved, false if it was reserved already
   */
  reserve() {
    if (!this.isFree()) {
      return false;
    }

    this.state = {
      phase: JOB_STREAM_ACTIVE,
      unansweredProgramLines: 0,
    };
    this.feeder.lock();

    return true;
  }

  /**
   * @brief Marks the job as stopped. The stream stays reserved until the stopped job settles.
   * @param unansweredProgramLines - program lines written but not answered when the job stopped;
   *   only taken when the job was active, a later stop keeps the count it has
   * @param held - true if the firmware holds the job's moves (feed hold) or is being reset, so
   *   only a confirmed discard can end the reservation
   */
  stop({ unansweredProgramLines = 0, held = false } = {}) {
    const { phase } = this.state;

    if (phase === JOB_STREAM_FREE) {
      return;
    }

    const carriedLines = (phase === JOB_STREAM_ACTIVE)
      ? unansweredProgramLines
      : this.state.unansweredProgramLines;
    const isHeld = held || (phase === JOB_STREAM_AWAITING_DISCARD);

    this.state = {
      phase: isHeld ? JOB_STREAM_AWAITING_DISCARD : JOB_STREAM_SETTLING,
      unansweredProgramLines: Math.max(0, carriedLines),
    };
  }

  /**
   * @brief Takes a reply that answers a line of the stopped job, if any is still unanswered.
   *   Replies arrive in the order the lines were written, so the stopped job's lines are answered
   *   before any line written after the stop.
   * @return true if the reply belongs to the stopped job, false if it belongs to another writer
   */
  noteProgramReply() {
    const { phase, unansweredProgramLines } = this.state;
    const isStopped = (phase === JOB_STREAM_SETTLING) || (phase === JOB_STREAM_AWAITING_DISCARD);

    if (!isStopped || unansweredProgramLines === 0) {
      return false;
    }

    this.state = {
      ...this.state,
      unansweredProgramLines: unansweredProgramLines - 1,
    };

    return true;
  }

  /**
   * @brief Tells whether lines of the stopped job are still unanswered.
   * @return true while a reply to a stopped job's line is outstanding
   */
  hasUnansweredProgramLines() {
    return this.state.unansweredProgramLines > 0;
  }

  /**
   * @brief Ends the reservation and unlocks the Feeder.
   */
  release() {
    if (this.isFree()) {
      return;
    }

    this.state = {
      phase: JOB_STREAM_FREE,
      unansweredProgramLines: 0,
    };
    this.feeder.unlock();
  }

  /**
   * @brief Returns the reservation state for logs and status snapshots.
   * @return { phase, unansweredProgramLines }
   */
  toJSON() {
    return { ...this.state };
  }
}

export default JobStreamReservation;
