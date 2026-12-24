import PropTypes from 'prop-types';
import React, { PureComponent } from 'react';
import controller from 'app/lib/controller';
import i18n from 'app/lib/i18n';
import {
  PROBE_STATUS_FAILED,
  PROBE_STATUS_IDLE,
  PROBE_STATUS_RUNNING,
  PROBE_STATUS_STOPPING
} from '../Probe/constants';
import ProbeDialog from '../Probe/ProbeDialog';

const isBusy = ({ status }) => [PROBE_STATUS_RUNNING, PROBE_STATUS_STOPPING].includes(status);

// Runs a probe request of the Tool widget and shows it in the dialog of the Probe widget
class ToolProbeRun extends PureComponent {
  static propTypes = {
    request: PropTypes.object.isRequired,
    units: PropTypes.string.isRequired,
    canRun: PropTypes.bool,
    onClose: PropTypes.func.isRequired
  };

  state = {
    // The state of the run (see the server's controllers/utils/probe-sequence.js)
    run: { status: PROBE_STATUS_IDLE }
  };

  isUnmounted = false;

  controllerEvents = {
    'probe:state': (run) => {
      // Before the start and after the end, the server can report a run of another widget
      this.setState(state => (isBusy(state.run) ? { run } : {}));
    },
    'serialport:close': () => {
      this.fail(i18n._('The connection was closed.'));
    }
  };

  componentDidMount() {
    Object.keys(this.controllerEvents).forEach(eventName => {
      controller.addListener(eventName, this.controllerEvents[eventName]);
    });
  }

  componentWillUnmount() {
    this.isUnmounted = true;
    Object.keys(this.controllerEvents).forEach(eventName => {
      controller.removeListener(eventName, this.controllerEvents[eventName]);
    });
  }

  /**
   * @brief Ends the run in the dialog, unless the server has already reported its end.
   * @param message - what went wrong
   */
  fail(message) {
    this.setState(({ run }) => (isBusy(run) ? { run: { ...run, status: PROBE_STATUS_FAILED, message } } : {}));
  }

  handleRun = () => {
    const { request } = this.props;
    this.setState({ run: { status: PROBE_STATUS_RUNNING, request } });
    // The callback also reports a request that the server has refused
    controller.command('probe:run', request, (err) => {
      if (err && !this.isUnmounted) {
        this.fail(err.message);
      }
    });
  };

  handleStop = () => {
    controller.command('probe:stop');
  };

  render() {
    const { request, units, canRun, onClose } = this.props;

    return (
      <ProbeDialog
        request={request}
        run={this.state.run}
        units={units}
        canRun={canRun}
        onRun={this.handleRun}
        onStop={this.handleStop}
        onClose={onClose}
      />
    );
  }
}

export default ToolProbeRun;
