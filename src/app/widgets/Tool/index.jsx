import debounce from 'lodash/debounce';
import get from 'lodash/get';
import includes from 'lodash/includes';
import isNil from 'lodash/isNil';
import mapValues from 'lodash/mapValues';
import omitBy from 'lodash/omitBy';
import classNames from 'classnames';
import { ensureNumber, ensureString } from 'ensure-type';
import PropTypes from 'prop-types';
import React, { PureComponent } from 'react';
import api from 'app/api';
import Space from 'app/components/Space';
import Widget from 'app/components/Widget';
import controller from 'app/lib/controller';
import i18n from 'app/lib/i18n';
import ImmutableStore from 'app/lib/immutable-store';
import log from 'app/lib/log';
import { in2mm, mapPositionToUnits, mapValueToUnits } from 'app/lib/units';
import WidgetConfig from '../WidgetConfig';
import {
  PROBE_OPERATION_TOOL,
  PROBE_OPERATION_TOOL_SETTER,
  PROBE_STATUS_SUCCEEDED,
} from '../Probe/constants';
import MeasureTouchPlate from './MeasureTouchPlate';
import Tool from './Tool';
import ToolProbeRun from './ToolProbeRun';
import {
  // Units
  IMPERIAL_UNITS,
  METRIC_UNITS,
  // Grbl
  GRBL,
  // Marlin
  MARLIN,
  // Smoothie
  SMOOTHIE,
  // TinyG
  TINYG,
  // Workflow
  WORKFLOW_STATE_IDLE,
} from '../../constants';
import {
  MODAL_MEASURE_TOUCH_PLATE,
  MODAL_NONE,
  TOOL_CHANGE_POLICY_IGNORE_M6_COMMANDS,
  TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_TLO,
  TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_WCS,
} from './constants';
import styles from './index.styl';

// How the server stores each value of the tool configuration
const ensureSetting = {
  toolChangePolicy: (value) => ensureNumber(value),
  toolProbeCustomCommands: (value) => ensureString(value),
  toolProbeCommand: (value) => ensureString(value),
};

/**
 * @brief Leaves out the values that are not given.
 * @param values - the values by name
 * @return the values that are neither undefined nor null
 */
const getDefinedValues = (values) => omitBy(values, isNil);

class ToolWidget extends PureComponent {
  static propTypes = {
    widgetId: PropTypes.string.isRequired,
    onRemove: PropTypes.func.isRequired,
    sortable: PropTypes.object
  };

  // Public methods
  collapse = () => {
    this.setState({ minimized: true });
  };

  expand = () => {
    this.setState({ minimized: false });
  };

  config = new WidgetConfig(this.props.widgetId);

  state = this.getInitialState();

  // The tool configuration as the server stores it, in mm
  toolConfig = new ImmutableStore();

  // The values that were changed here and are not saved yet
  unsavedToolConfig = {};

  isUnmounted = false;

  actions = {
    toggleFullscreen: () => {
      const { minimized, isFullscreen } = this.state;
      this.setState({
        minimized: isFullscreen ? minimized : false,
        isFullscreen: !isFullscreen
      });
    },
    toggleMinimized: () => {
      const { minimized } = this.state;
      this.setState({ minimized: !minimized });
    },
    openModal: (name = MODAL_NONE, params = {}) => {
      this.setState({
        modal: {
          name: name,
          params: params
        }
      });
    },
    closeModal: () => {
      this.setState({
        modal: {
          name: MODAL_NONE,
          params: {}
        }
      });
    },
    updateModalParams: (params = {}) => {
      this.setState({
        modal: {
          ...this.state.modal,
          params: {
            ...this.state.modal.params,
            ...params
          }
        }
      });
    },
    setToolChangePolicy: (value) => {
      this.changeToolConfig({ toolChangePolicy: value });
    },
    setToolChangePosition: (pos) => {
      this.changeToolConfig(getDefinedValues({
        toolChangeX: pos.x,
        toolChangeY: pos.y,
        toolChangeZ: pos.z,
      }));
    },
    setToolProbePosition: (pos) => {
      this.changeToolConfig(getDefinedValues({
        toolProbeX: pos.x,
        toolProbeY: pos.y,
        toolProbeZ: pos.z,
      }));
    },
    setToolProbeCustomCommands: (value) => {
      this.changeToolConfig({ toolProbeCustomCommands: value });
    },
    setToolProbeCommand: (value) => {
      this.changeToolConfig({ toolProbeCommand: value });
    },
    setToolProbeDistance: (value) => {
      this.changeToolConfig({ toolProbeDistance: value });
    },
    setToolProbeFeedrate: (value) => {
      this.changeToolConfig({ toolProbeFeedrate: value });
    },
    // The values are in mm and mm/min
    setMetricValues: (values) => {
      this.storeToolConfig(values);
      this.setState(({ units }) => ({ toolConfig: this.getToolConfigInUnits(units) }));
    },
    // Shows what the request does, for the user to start it
    openProbeRun: (request) => {
      this.setState({
        modal: { name: MODAL_NONE, params: {} },
        probeRequest: request,
      });
    },
    closeProbeRun: () => {
      this.setState({ probeRequest: null });
    },
  };

  controllerEvents = {
    'serialport:open': (options) => {
      const { port, controllerType } = options;
      this.setState({
        isReady: !!controllerType,
        port: port,
      }, this.loadToolProbeCommands);
    },
    'probe:state': ({ status, request }) => {
      // The server has saved a new touch plate height
      if (status === PROBE_STATUS_SUCCEEDED && get(request, 'operation') === PROBE_OPERATION_TOOL_SETTER) {
        this.loadToolConfig();
      }
    },
    'serialport:close': (options) => {
      const initialState = this.getInitialState();
      this.setState({
        ...initialState,
        toolConfig: this.state.toolConfig, // Retain the current tool configuration
        probeRequest: this.state.probeRequest, // Its dialog tells that the connection was closed
      });
    },
    'workflow:state': (workflowState) => {
      this.setState(state => ({
        workflow: {
          state: workflowState
        }
      }));
    },
    'controller:state': (controllerType, controllerState) => {
      let units = this.state.units;
      let machinePosition = this.state.machinePosition;
      let workPosition = this.state.workPosition;

      // Grbl
      if (controllerType === GRBL) {
        const { status, parserstate } = { ...controllerState };
        const { mpos, wpos } = status;
        const { modal = {} } = { ...parserstate };
        const $13 = Number(get(controller.settings, 'settings.$13', 0)) || 0;
        units = {
          'G20': IMPERIAL_UNITS,
          'G21': METRIC_UNITS
        }[modal.units] || units;
        // Machine position are reported in mm ($13=0) or inches ($13=1)
        machinePosition = mapValues({
          ...machinePosition,
          ...mpos
        }, (val) => {
          return ($13 > 0) ? in2mm(val) : val;
        });
        // Work position are reported in mm ($13=0) or inches ($13=1)
        workPosition = mapValues({
          ...workPosition,
          ...wpos
        }, val => {
          return ($13 > 0) ? in2mm(val) : val;
        });
      }

      // Marlin
      if (controllerType === MARLIN) {
        const { pos, modal = {} } = { ...controllerState };
        units = {
          'G20': IMPERIAL_UNITS,
          'G21': METRIC_UNITS
        }[modal.units] || units;
        // Machine position is always reported in mm
        machinePosition = {
          ...machinePosition,
          ...pos,
        };
        // Work position is always reported in mm
        workPosition = {
          ...workPosition,
          ...pos,
        };
      }

      // Smoothie
      if (controllerType === SMOOTHIE) {
        const { status, parserstate } = { ...controllerState };
        const { mpos, wpos } = status;
        const { modal = {} } = { ...parserstate };
        units = {
          'G20': IMPERIAL_UNITS,
          'G21': METRIC_UNITS
        }[modal.units] || units;
        // Machine position are reported in current units
        machinePosition = mapValues({
          ...machinePosition,
          ...mpos
        }, (val) => {
          return (units === IMPERIAL_UNITS) ? in2mm(val) : val;
        });
        // Work position are reported in current units
        workPosition = mapValues({
          ...workPosition,
          ...wpos
        }, (val) => {
          return (units === IMPERIAL_UNITS) ? in2mm(val) : val;
        });
      }

      // TinyG
      if (controllerType === TINYG) {
        const { sr } = { ...controllerState };
        const { mpos, wpos, modal = {} } = { ...sr };
        units = {
          'G20': IMPERIAL_UNITS,
          'G21': METRIC_UNITS
        }[modal.units] || units;
        // https://github.com/synthetos/g2/wiki/Status-Reports
        // Canonical machine position are always reported in millimeters with no offsets.
        machinePosition = {
          ...machinePosition,
          ...mpos
        };
        // Work position are reported in current units, and also apply any offsets.
        workPosition = mapValues({
          ...workPosition,
          ...wpos
        }, (val) => {
          return (units === IMPERIAL_UNITS) ? in2mm(val) : val;
        });
      }

      const prevUnits = this.state.units;
      const prevWCS = this.getWorkCoordinateSystem();
      this.setState({
        units,
        controller: {
          type: controllerType,
          state: controllerState,
        },
        machinePosition,
        workPosition,
        isFetchingToolConfig: false,
        toolConfig: this.getToolConfigInUnits(units),
      }, () => {
        // The commands depend on these
        if (units !== prevUnits || this.getWorkCoordinateSystem() !== prevWCS) {
          this.loadToolProbeCommands();
        }
      });
    }
  };

  /**
   * @brief Changes values of the tool configuration.
   * @param changes - the new values by name; lengths and feedrates in the display units
   */
  changeToolConfig(changes) {
    const { units } = this.state;
    const toMetric = (value) => ensureNumber((units === IMPERIAL_UNITS) ? in2mm(value) : value);

    this.setState({
      toolConfig: {
        ...this.state.toolConfig,
        ...changes,
      },
    });
    this.storeToolConfig(mapValues(changes, (value, key) => (ensureSetting[key] || toMetric)(value)));
  }

  /**
   * @brief Saves values of the tool configuration, and only these: another client, or a probe run, can have
   *   changed the others.
   * @param changes - the new values by name, as the server stores them
   */
  storeToolConfig(changes) {
    Object.keys(changes).forEach(key => {
      this.toolConfig.set(key, changes[key]);
    });
    if (changes.touchPlateHeight !== undefined) {
      // The height is no longer the measured one
      this.toolConfig.set('touchPlateHeightMeasuredAt', 0);
    }

    Object.assign(this.unsavedToolConfig, changes);
    this.saveToolConfig();
  }

  saveToolConfig = debounce(async () => {
    const changes = this.unsavedToolConfig;
    this.unsavedToolConfig = {};

    try {
      await api.setToolConfig(changes);
    } catch (err) {
      log.error(err);
    }
    this.loadToolProbeCommands();
  }, 100);

  /**
   * @brief Loads the commands that probe a tool with the saved configuration, for the preview.
   */
  loadToolProbeCommands = () => {
    if (this.isUnmounted || !this.canClick() || !this.isToolMeasuredByPolicy()) {
      return;
    }

    controller.command('probe:preview', { operation: PROBE_OPERATION_TOOL }, (err, preview) => {
      if (!this.isUnmounted) {
        this.setState({ toolProbeCommands: err ? [] : preview.lines });
      }
    });
  };

  loadToolConfig = async () => {
    this.setState({ isFetchingToolConfig: true });

    try {
      const res = await api.getToolConfig();
      const tool = res.body;
      const units = this.state.units;

      // Tool configuration values are stored in the metric system
      this.toolConfig.set('toolChangePolicy', ensureNumber(get(tool, 'toolChangePolicy', TOOL_CHANGE_POLICY_IGNORE_M6_COMMANDS)));
      this.toolConfig.set('toolChangeX', ensureNumber(get(tool, 'toolChangeX', 0)));
      this.toolConfig.set('toolChangeY', ensureNumber(get(tool, 'toolChangeY', 0)));
      this.toolConfig.set('toolChangeZ', ensureNumber(get(tool, 'toolChangeZ', 0)));
      this.toolConfig.set('toolProbeX', ensureNumber(get(tool, 'toolProbeX', 0)));
      this.toolConfig.set('toolProbeY', ensureNumber(get(tool, 'toolProbeY', 0)));
      this.toolConfig.set('toolProbeZ', ensureNumber(get(tool, 'toolProbeZ', 0)));
      this.toolConfig.set('toolProbeCustomCommands', ensureString(get(tool, 'toolProbeCustomCommands')));
      this.toolConfig.set('toolProbeCommand', ensureString(get(tool, 'toolProbeCommand', 'G38.2')));
      this.toolConfig.set('toolProbeDistance', ensureNumber(get(tool, 'toolProbeDistance', 1)));
      this.toolConfig.set('toolProbeFeedrate', ensureNumber(get(tool, 'toolProbeFeedrate', 10)));
      this.toolConfig.set('toolProbeReleaseDistance', ensureNumber(get(tool, 'toolProbeReleaseDistance', 0)));
      this.toolConfig.set('toolProbeSlowFeedrate', ensureNumber(get(tool, 'toolProbeSlowFeedrate', 10)));
      this.toolConfig.set('touchPlateHeight', ensureNumber(get(tool, 'touchPlateHeight', 0)));
      this.toolConfig.set('touchPlateHeightMeasuredAt', ensureNumber(get(tool, 'touchPlateHeightMeasuredAt', 0)));

      // The state reflects the values in the current display units
      this.setState({
        toolConfig: this.getToolConfigInUnits(units),
      });
      this.loadToolProbeCommands();
    } catch (err) {
      log.error(err);
    }

    this.setState({ isFetchingToolConfig: false });
  };

  componentDidMount() {
    this.addControllerEvents();
    this.loadToolConfig();
  }

  componentWillUnmount() {
    this.isUnmounted = true;
    this.removeControllerEvents();
  }

  componentDidUpdate(prevProps, prevState) {
    const {
      minimized
    } = this.state;

    this.config.set('minimized', minimized);
  }

  getInitialState() {
    return {
      minimized: this.config.get('minimized', false),
      isReady: !!controller.type,
      isFullscreen: false,
      canClick: true, // Defaults to true
      port: controller.port,
      units: METRIC_UNITS,
      controller: {
        type: controller.type,
        state: controller.state
      },
      workflow: {
        state: controller.workflow.state
      },
      modal: {
        name: MODAL_NONE,
        params: {}
      },
      toolConfig: null,
      // The commands that probe a tool, from the server
      toolProbeCommands: [],
      // The probe request the dialog shows; null while it is closed
      probeRequest: null,
    };
  }

  /**
   * @brief Gets the complete tool configuration with positions and distances in the given units.
   * @param units - the units to convert to; the stored configuration is in millimeters
   * @return the tool configuration for the widget state
   */
  getToolConfigInUnits(units) {
    return {
      toolChangePolicy: this.toolConfig.get('toolChangePolicy'),
      toolChangeX: mapPositionToUnits(this.toolConfig.get('toolChangeX'), units),
      toolChangeY: mapPositionToUnits(this.toolConfig.get('toolChangeY'), units),
      toolChangeZ: mapPositionToUnits(this.toolConfig.get('toolChangeZ'), units),
      toolProbeX: mapPositionToUnits(this.toolConfig.get('toolProbeX'), units),
      toolProbeY: mapPositionToUnits(this.toolConfig.get('toolProbeY'), units),
      toolProbeZ: mapPositionToUnits(this.toolConfig.get('toolProbeZ'), units),
      toolProbeCustomCommands: this.toolConfig.get('toolProbeCustomCommands'),
      toolProbeCommand: this.toolConfig.get('toolProbeCommand'),
      toolProbeDistance: mapValueToUnits(this.toolConfig.get('toolProbeDistance'), units),
      toolProbeFeedrate: mapValueToUnits(this.toolConfig.get('toolProbeFeedrate'), units),
      toolProbeReleaseDistance: mapValueToUnits(this.toolConfig.get('toolProbeReleaseDistance'), units),
      toolProbeSlowFeedrate: mapValueToUnits(this.toolConfig.get('toolProbeSlowFeedrate'), units),
      touchPlateHeight: mapValueToUnits(this.toolConfig.get('touchPlateHeight'), units),
      touchPlateHeightMeasuredAt: this.toolConfig.get('touchPlateHeightMeasuredAt'),
    };
  }

  addControllerEvents() {
    Object.keys(this.controllerEvents).forEach(eventName => {
      const callback = this.controllerEvents[eventName];
      controller.addListener(eventName, callback);
    });
  }

  removeControllerEvents() {
    Object.keys(this.controllerEvents).forEach(eventName => {
      const callback = this.controllerEvents[eventName];
      controller.removeListener(eventName, callback);
    });
  }

  getWorkCoordinateSystem() {
    const controllerType = this.state.controller.type;
    const controllerState = this.state.controller.state;
    const defaultWCS = 'G54';

    if (controllerType === GRBL) {
      return get(controllerState, 'parserstate.modal.wcs') || defaultWCS;
    }

    if (controllerType === MARLIN) {
      return get(controllerState, 'modal.wcs') || defaultWCS;
    }

    if (controllerType === SMOOTHIE) {
      return get(controllerState, 'parserstate.modal.wcs') || defaultWCS;
    }

    if (controllerType === TINYG) {
      return get(controllerState, 'sr.modal.wcs') || defaultWCS;
    }

    return defaultWCS;
  }

  /**
   * @brief Tells whether cncjs itself measures the tools: with the other policies it does not know how.
   * @return true for the WCS and the TLO policy
   */
  isToolMeasuredByPolicy() {
    return [
      TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_WCS,
      TOOL_CHANGE_POLICY_MANUAL_TOOL_CHANGE_TLO,
    ].includes(this.toolConfig.get('toolChangePolicy'));
  }

  /**
   * @brief Tells whether the controller reports the probe as touching.
   * @return true or false on Grbl; null on controllers that do not report the probe input
   */
  getIsProbeActive() {
    const { type, state } = this.state.controller;
    if (!this.state.port || type !== GRBL) {
      return null;
    }
    return String(get(state, 'status.pinState', '')).includes('P');
  }

  canClick() {
    const { port } = this.state;
    const controllerType = this.state.controller.type;

    if (!port) {
      return false;
    }
    if (!includes([GRBL, MARLIN, SMOOTHIE, TINYG], controllerType)) {
      return false;
    }
    return true;
  }

  render() {
    const { minimized, isFullscreen, modal, probeRequest, units, workflow } = this.state;
    const canClick = this.canClick();
    // The server checks the state of the machine as well
    const canProbe = canClick && (workflow.state === WORKFLOW_STATE_IDLE);
    const state = {
      ...this.state,
      canClick,
      canProbe,
      metricToolConfig: this.toolConfig.get()
    };
    const actions = {
      ...this.actions
    };

    return (
      <Widget aria-label="Tool widget" fullscreen={isFullscreen}>
        <Widget.Header>
          <Widget.Title>
            <Widget.Sortable className={this.props.sortable.handleClassName}>
              <i aria-hidden="true" className="fa fa-bars" />
              <Space width="8" />
            </Widget.Sortable>
            {i18n._('Tool')}
          </Widget.Title>
          <Widget.Controls className={this.props.sortable.filterClassName}>
            <Widget.Button
              aria-label="Refresh tool configuration"
              title={i18n._('Refresh')}
              onClick={this.loadToolConfig}
            >
              <i
                aria-hidden="true"
                className={classNames(
                  'fa',
                  'fa-refresh',
                  { 'fa-spin': state.isFetchingToolConfig },
                )}
              />
            </Widget.Button>
            <Widget.Button
              aria-label={minimized ? 'Expand' : 'Collapse'}
              aria-expanded={!minimized}
              disabled={isFullscreen}
              title={minimized ? i18n._('Expand') : i18n._('Collapse')}
              onClick={actions.toggleMinimized}
            >
              <i
                aria-hidden="true"
                className={classNames(
                  'fa',
                  { 'fa-chevron-up': !minimized },
                  { 'fa-chevron-down': minimized }
                )}
              />
            </Widget.Button>
            <Widget.DropdownButton
              aria-label="More options"
              title={i18n._('More')}
              toggle={<i aria-hidden="true" className="fa fa-ellipsis-v" />}
              onSelect={(eventKey) => {
                if (eventKey === 'fullscreen') {
                  actions.toggleFullscreen();
                } else if (eventKey === 'remove') {
                  this.props.onRemove();
                }
              }}
            >
              <Widget.DropdownMenuItem eventKey="fullscreen">
                <i
                  aria-hidden="true"
                  className={classNames(
                    'fa',
                    'fa-fw',
                    { 'fa-expand': !isFullscreen },
                    { 'fa-compress': isFullscreen }
                  )}
                />
                <Space width="4" />
                {!isFullscreen ? i18n._('Enter Full Screen') : i18n._('Exit Full Screen')}
              </Widget.DropdownMenuItem>
              <Widget.DropdownMenuItem eventKey="remove">
                <i aria-hidden="true" className="fa fa-fw fa-times" />
                <Space width="4" />
                {i18n._('Remove Widget')}
              </Widget.DropdownMenuItem>
            </Widget.DropdownButton>
          </Widget.Controls>
        </Widget.Header>
        <Widget.Content
          aria-hidden={minimized}
          className={classNames(
            styles['widget-content'],
            { [styles.hidden]: minimized }
          )}
        >
          {modal.name === MODAL_MEASURE_TOUCH_PLATE && (
            <MeasureTouchPlate
              config={this.config}
              units={units}
              isProbeActive={this.getIsProbeActive()}
              onSelect={actions.openProbeRun}
              onClose={actions.closeModal}
            />
          )}
          {probeRequest && (
            <ToolProbeRun
              request={probeRequest}
              units={units}
              canRun={canProbe}
              onClose={actions.closeProbeRun}
            />
          )}
          <Tool
            state={state}
            actions={actions}
          />
        </Widget.Content>
      </Widget>
    );
  }
}

export default ToolWidget;
