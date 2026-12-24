import classNames from 'classnames';
import get from 'lodash/get';
import isEqual from 'lodash/isEqual';
import omit from 'lodash/omit';
import PropTypes from 'prop-types';
import React, { PureComponent } from 'react';
import api from 'app/api';
import Space from 'app/components/Space';
import i18n from 'app/lib/i18n';
import log from 'app/lib/log';
import {
  MODAL_EDIT_PROFILE,
  MODAL_EDIT_ROUTINE,
  MODAL_NONE,
  PROBE_KIND_TOUCH_PLATE,
  PROBE_OPERATION_BORE,
  PROBE_OPERATION_BOSS,
  PROBE_OPERATION_EDGE,
  PROBE_OPERATION_Z
} from './constants';
import EditProfile from './EditProfile';
import EditRoutine from './EditRoutine';
import LengthInput from './LengthInput';
import ProbeDiagram from './ProbeDiagram';
import {
  DEFAULT_MEASURE_ONLY_OPERATIONS,
  DEFAULT_PARAMS,
  getClearanceHelp,
  getCornerName,
  getDepthHelp,
  getOperationName,
  getOperationParams,
  getRoutineParams,
  getSideDistanceHelp,
  getSideName,
  getSingleAxisHelp,
  getWorkPositionFields,
  getWorkPositionHelp,
  getWorkPositionTitle,
  getWorkPositions,
  isRectangle
} from './wizardHelpers';
import styles from './index.styl';

const SIDES = ['left', 'right', 'front', 'back'];
// As seen from above
const CORNERS = ['back-left', 'back-right', 'front-left', 'front-right'];

// The work coordinate systems Grbl can set
const GRBL_WCS = ['G54', 'G55', 'G56', 'G57', 'G58', 'G59'];

// Whether a request does what the saved routine does
const isSameRequest = (request, routine) => isEqual(request, omit(routine, ['id', 'name']));

const getErrorMessage = (res) => get(res, 'body.msg') || i18n._('An unexpected error has occurred.');

class Wizard extends PureComponent {
  static propTypes = {
    config: PropTypes.object.isRequired,
    units: PropTypes.string.isRequired,
    canClick: PropTypes.bool,
    // Whether the controller reports the probe as touching; null if it does not report the probe
    isProbeActive: PropTypes.bool,
    // Whether a probe sequence is running: its touches are no test of the probe
    isRunning: PropTypes.bool,
    // The active work coordinate system, and whether another one can be set
    wcs: PropTypes.string.isRequired,
    canSelectWCS: PropTypes.bool,
    // Called with the request the user wants to run
    onSelect: PropTypes.func.isRequired
  };

  state = {
    profiles: null, // null until they are loaded
    routines: [],
    // The selected routine; empty for none. Not saved, like targetWCS.
    routineId: '',
    profileId: this.props.config.get('wizard.profileId', ''),
    operation: this.props.config.get('wizard.operation', PROBE_OPERATION_Z),
    params: {
      ...DEFAULT_PARAMS,
      ...this.props.config.get('wizard.params')
    },
    // The operations that leave the work position as it is
    measureOnlyOperations: this.props.config.get('wizard.measureOnlyOperations', DEFAULT_MEASURE_ONLY_OPERATIONS),
    // The work coordinate system to set; empty for the active one. Not saved: a forgotten choice would
    // overwrite the offset of another job.
    targetWCS: '',
    // The user has touched the probe by hand and the controller has seen it
    isProbeTested: false,
    modal: MODAL_NONE,
    editedProfile: null,
    // The routine to rename or delete, or null for a new one
    editedRoutine: null,
    error: ''
  };

  isUnmounted = false;

  componentDidMount() {
    this.loadProfiles();
  }

  componentWillReceiveProps(nextProps) {
    if (this.props.isRunning) {
      if (!nextProps.isRunning) {
        // Each run needs its own test
        this.setState({ isProbeTested: false });
      }
      return;
    }
    if (nextProps.isProbeActive) {
      this.setState({ isProbeTested: true });
    }
  }

  componentDidUpdate() {
    const { config } = this.props;
    const { profileId, operation, params, measureOnlyOperations } = this.state;
    config.set('wizard.profileId', profileId);
    config.set('wizard.operation', operation);
    config.set('wizard.measureOnlyOperations', measureOnlyOperations);

    // Keep the last valid number instead of an unfinished input
    Object.keys(params).filter(key => params[key] !== null).forEach(key => {
      config.set(`wizard.params.${key}`, params[key]);
    });
  }

  componentWillUnmount() {
    this.isUnmounted = true;
  }

  loadProfiles = async () => {
    try {
      const [profiles, routines] = await Promise.all([api.probeProfiles.fetch(), api.probeRoutines.fetch()]);
      if (!this.isUnmounted) {
        this.setState({ profiles: profiles.body.records, routines: routines.body.records, error: '' });
      }
    } catch (res) {
      log.error('Failed to load the probe profiles and routines');
      if (!this.isUnmounted) {
        this.setState({ profiles: [], error: getErrorMessage(res) });
      }
    }
  };

  saveProfile = async (profile) => {
    const { id, ...data } = profile;
    let res;
    try {
      res = id
        ? await api.probeProfiles.update(id, data)
        : await api.probeProfiles.create(data);
    } catch (errorResponse) {
      throw getErrorMessage(errorResponse);
    }
    await this.loadProfiles();
    this.setState({ profileId: res.body.id, modal: MODAL_NONE });
  };

  deleteProfile = async ({ id }) => {
    try {
      await api.probeProfiles.delete(id);
    } catch (errorResponse) {
      throw getErrorMessage(errorResponse);
    }
    await this.loadProfiles();
    this.setState({ modal: MODAL_NONE });
  };

  openProfile = (profile) => {
    this.setState({ modal: MODAL_EDIT_PROFILE, editedProfile: profile });
  };

  closeModal = () => {
    this.setState({ modal: MODAL_NONE });
  };

  /**
   * @brief Fills the wizard with the values of a routine.
   * @param routineId - the ID of the routine; empty for none, which keeps the values
   */
  selectRoutine = (routineId) => {
    const { profiles, routines } = this.state;
    const routine = routines.find(({ id }) => id === routineId);
    if (!routine) {
      // A forgotten work coordinate system would overwrite the offset of another job
      this.setState({ routineId: '', targetWCS: '' });
      return;
    }

    const { operation, profileId, params, wcs = '' } = routine;
    const profile = profiles.find(({ id }) => id === profileId);
    const canUseProfile = Boolean(profile) && profile.operations.includes(operation);
    this.setState((state) => ({
      routineId,
      operation,
      // The user must choose another probe: a different one than expected could crash
      profileId: canUseProfile ? profileId : '',
      params: { ...state.params, ...getRoutineParams(routine) },
      measureOnlyOperations: [
        ...state.measureOnlyOperations.filter(item => item !== operation),
        ...(params.isMeasureOnly ? [operation] : [])
      ],
      targetWCS: wcs,
      isProbeTested: false
    }));
  };

  /**
   * @brief Saves a routine: a new one, or changes to an existing one.
   * @param routine - { id, name, operation, profileId, params, wcs }, without an ID for a new one
   */
  saveRoutine = async ({ id, ...data }) => {
    let res;
    try {
      res = id
        ? await api.probeRoutines.update(id, data)
        : await api.probeRoutines.create(data);
    } catch (errorResponse) {
      throw getErrorMessage(errorResponse);
    }
    await this.loadProfiles();
    this.setState({
      routineId: res.body.id,
      // Until the user selects a probe, the first one is used without being selected
      ...(!id && { profileId: data.profileId }),
      modal: MODAL_NONE
    });
  };

  deleteRoutine = async ({ id }) => {
    try {
      await api.probeRoutines.delete(id);
    } catch (errorResponse) {
      throw getErrorMessage(errorResponse);
    }
    await this.loadProfiles();
    this.selectRoutine('');
    this.setState({ modal: MODAL_NONE });
  };

  saveRoutineChanges = async (routine) => {
    try {
      await this.saveRoutine(routine);
    } catch (message) {
      this.setState({ error: message });
    }
  };

  openRoutine = (routine) => {
    this.setState({ modal: MODAL_EDIT_ROUTINE, editedRoutine: routine });
  };

  setParam = (key, value) => {
    this.setState(({ params }) => ({ params: { ...params, [key]: value } }));
  };

  toggleMeasureOnly = (operation) => {
    this.setState(({ measureOnlyOperations }) => ({
      measureOnlyOperations: measureOnlyOperations.includes(operation)
        ? measureOnlyOperations.filter(item => item !== operation)
        : [...measureOnlyOperations, operation]
    }));
  };

  /**
   * @brief Gets the profile to use: the selected one, or the first one if it no longer exists.
   * @return the profile, or null without profiles and if the user must choose one for the selected routine
   */
  getProfile() {
    const { profiles, profileId } = this.state;
    return (profiles || []).find(({ id }) => id === profileId) || (this.getRoutine() ? null : get(profiles, 0, null));
  }

  /**
   * @brief Gets the selected routine.
   * @return the routine; undefined without one, or if it no longer exists
   */
  getRoutine() {
    const { routines, routineId } = this.state;
    return routines.find(({ id }) => id === routineId);
  }

  /**
   * @brief Gets the operation to use: the selected one, or the first one the profile is used for.
   * @param profile - the selected profile
   * @return the operation
   */
  getOperation(profile) {
    const { operation } = this.state;
    return profile.operations.includes(operation) ? operation : profile.operations[0];
  }

  renderNumber(key, label, options) {
    return (
      <div className="col-xs-6" key={key}>
        <LengthInput
          label={label}
          value={this.state.params[key]}
          units={this.props.units}
          onChange={(value) => this.setParam(key, value)}
          {...options}
        />
      </div>
    );
  }

  /**
   * @brief Renders the list of saved routines.
   * @param request - the request the current values stand for, or null if they are not valid
   * @return the element
   */
  renderRoutines(request) {
    const { routines } = this.state;
    const routine = this.getRoutine();
    const isChanged = routine && request && !isSameRequest(request, routine);

    return (
      <div className="form-group">
        <label className="control-label">{i18n._('Routine')}</label>
        <div className={styles.profile}>
          <select
            className="form-control input-sm"
            aria-label={i18n._('Routine')}
            value={routine ? routine.id : ''}
            onChange={(event) => this.selectRoutine(event.target.value)}
          >
            <option value="">{i18n._('No routine')}</option>
            {routines.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
          {routine && (
            <button
              type="button"
              className="btn btn-sm btn-default"
              aria-label={i18n._('Edit Routine')}
              title={i18n._('Edit Routine')}
              onClick={() => this.openRoutine(routine)}
            >
              <i aria-hidden="true" className="fa fa-edit" />
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm btn-default"
            aria-label={i18n._('Save as New Routine')}
            title={i18n._('Save as New Routine')}
            disabled={!request}
            onClick={() => this.openRoutine(null)}
          >
            <i aria-hidden="true" className="fa fa-plus" />
          </button>
        </div>
        {isChanged && (
          <div className={styles.routineChanged} role="status">
            {i18n._('The settings differ from the saved routine.')}
            <button
              type="button"
              className="btn btn-xs btn-default"
              onClick={() => this.saveRoutineChanges({ ...request, id: routine.id, name: routine.name })}
            >
              {i18n._('Save Changes')}
            </button>
          </div>
        )}
      </div>
    );
  }

  renderProbeInput() {
    const { isProbeActive } = this.props;
    if (isProbeActive === null) {
      return null;
    }

    let icon = 'fa-circle-o';
    let text = i18n._('Touch the probe by hand to test it');
    if (isProbeActive) {
      icon = 'fa-circle';
      text = i18n._('Probe is touching');
    } else if (this.state.isProbeTested) {
      icon = 'fa-check';
      text = i18n._('Probe works');
    }

    return (
      <div className={classNames('form-group', styles.probeInput, { [styles.probeActive]: isProbeActive })} role="status">
        <i aria-hidden="true" className={classNames('fa', 'fa-fw', icon)} />
        <Space width="8" />
        {text}
      </div>
    );
  }

  /**
   * @brief Renders a group of buttons to choose one of several values.
   * @param label - the name of the group
   * @param options - the values
   * @param selected - the selected value
   * @param getName - gets a value and returns its name
   * @param onSelect - called with the new value
   * @param className - optional; the class of the group
   * @return the element
   */
  renderChoice({ label, options, selected, getName, onSelect, className = 'btn-group btn-group-sm' }) {
    return (
      <div className="form-group">
        <div className={className} role="group" aria-label={label}>
          {options.map(option => (
            <button
              key={option}
              type="button"
              className={classNames('btn', 'btn-sm', 'btn-default', { 'btn-select': option === selected })}
              aria-pressed={option === selected}
              onClick={() => onSelect(option)}
            >
              {getName(option)}
            </button>
          ))}
        </div>
      </div>
    );
  }

  renderOperation(profile, operation) {
    const { params } = this.state;
    const isTouchPlate = (profile.kind === PROBE_KIND_TOUCH_PLATE);

    if (operation === PROBE_OPERATION_Z) {
      return null;
    }

    if (operation === PROBE_OPERATION_EDGE) {
      return (
        <div>
          {this.renderChoice({
            label: i18n._('Side'),
            options: SIDES,
            selected: params.side,
            getName: getSideName,
            onSelect: (side) => this.setParam('side', side)
          })}
          {isTouchPlate && (
            <div className="row">
              {this.renderNumber('toolDiameter', i18n._('Tool Diameter'), { min: 0 })}
            </div>
          )}
        </div>
      );
    }

    if (operation === PROBE_OPERATION_BORE || operation === PROBE_OPERATION_BOSS) {
      const isBoss = (operation === PROBE_OPERATION_BOSS);
      const hasSizes = isRectangle(params);
      const widthName = hasSizes ? i18n._('Width X (approx.)') : i18n._('Width (approx.)');
      const sizeName = (params.axes === 'xy' && !hasSizes) ? i18n._('Diameter (approx.)') : widthName;
      return (
        <div>
          {this.renderChoice({
            label: i18n._('Axes'),
            options: ['xy', 'x', 'y'],
            selected: params.axes,
            getName: (axes) => axes.toUpperCase(),
            onSelect: (axes) => this.setParam('axes', axes)
          })}
          {params.axes === 'xy' && this.renderChoice({
            label: i18n._('Shape'),
            options: [false, true],
            selected: params.isRectangular,
            getName: (isRectangular) => (isRectangular ? i18n._('Rectangular') : i18n._('Round')),
            onSelect: (isRectangular) => this.setParam('isRectangular', isRectangular)
          })}
          <div className="row">
            {this.renderNumber('diameter', sizeName, { min: 0.1 })}
            {hasSizes && this.renderNumber('sizeY', i18n._('Width Y (approx.)'), { min: 0.1 })}
          </div>
          {isBoss && (
            <div className="row">
              {this.renderNumber('clearance', i18n._('Clearance'), { min: 0.1, help: getClearanceHelp() })}
              {this.renderNumber('depth', i18n._('Depth'), { min: 0.1, help: getDepthHelp() })}
            </div>
          )}
          {!hasSizes && <p className={styles.hint}>{getSingleAxisHelp(operation)}</p>}
        </div>
      );
    }

    return (
      <div>
        {this.renderChoice({
          label: i18n._('Probe from'),
          options: [false, true],
          selected: params.isInside,
          getName: (isInside) => (isInside ? i18n._('Inside a pocket') : i18n._('Outside')),
          onSelect: (isInside) => this.setParam('isInside', isInside)
        })}
        {this.renderChoice({
          label: i18n._('Corner'),
          options: CORNERS,
          selected: params.corner,
          getName: getCornerName,
          onSelect: (corner) => this.setParam('corner', corner),
          className: styles.corners
        })}
        <div className="row">
          {params.isInside
            ? this.renderNumber('pocketSize', i18n._('Pocket width (approx.)'), { min: 0.1 })
            : this.renderNumber('sideDistance', i18n._('Sideways move'), { min: 0.1, help: getSideDistanceHelp() })}
        </div>
      </div>
    );
  }

  renderWorkPosition(operation) {
    const { wcs, canSelectWCS } = this.props;
    const { params, measureOnlyOperations, targetWCS } = this.state;
    const isMeasureOnly = measureOnlyOperations.includes(operation);
    const title = getWorkPositionTitle(operation);

    return (
      <div>
        <div className="form-group">
          <label className="checkbox-inline">
            <input type="checkbox" checked={!isMeasureOnly} onChange={() => this.toggleMeasureOnly(operation)} />
            {i18n._('Set the work position')}
          </label>
          {!isMeasureOnly && (canSelectWCS || targetWCS) && (
            <select
              className={classNames('form-control', 'input-sm', styles.wcs)}
              aria-label={i18n._('Work Coordinate System')}
              value={targetWCS}
              onChange={(event) => this.setState({ targetWCS: event.target.value })}
            >
              <option value="">{i18n._('{{wcs}} (active)', { wcs })}</option>
              {GRBL_WCS.filter(item => item !== wcs || item === targetWCS).map(item => <option key={item} value={item}>{item}</option>)}
            </select>
          )}
        </div>
        {!isMeasureOnly && (
          <div className={styles.workPosition} role="group" aria-label={title}>
            <div>{title}</div>
            <div className="row">
              {getWorkPositionFields(operation, params).map(({ key, axis }) => (
                this.renderNumber(key, axis, { help: getWorkPositionHelp(operation, axis) })
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  render() {
    const { units, canClick, isProbeActive, onSelect } = this.props;
    const {
      profiles, routines, params, measureOnlyOperations, targetWCS, isProbeTested, modal, editedProfile,
      editedRoutine, error
    } = this.state;
    const profile = this.getProfile();
    const operation = profile && this.getOperation(profile);
    const isMeasureOnly = measureOnlyOperations.includes(operation);
    const operationParams = profile && getOperationParams(operation, profile, params, isMeasureOnly);
    const request = operationParams && {
      operation,
      profileId: profile.id,
      params: operationParams,
      // Other controllers than Grbl refuse a work coordinate system that is not the active one
      ...(!isMeasureOnly && targetWCS && { wcs: targetWCS })
    };
    const routine = this.getRoutine();
    const needsProfile = !profile && Boolean(routine) && get(profiles, 'length', 0) > 0;
    // Only Grbl reports the probe input
    const needsTest = profile && profile.isTestRequired && (isProbeActive !== null) && !isProbeTested;

    return (
      <div>
        {modal === MODAL_EDIT_PROFILE && (
          <EditProfile
            profile={editedProfile}
            units={units}
            onSave={this.saveProfile}
            onDelete={this.deleteProfile}
            onClose={this.closeModal}
          />
        )}
        {modal === MODAL_EDIT_ROUTINE && (
          <EditRoutine
            routine={editedRoutine || { ...request, name: '' }}
            onSave={this.saveRoutine}
            onDelete={this.deleteRoutine}
            onClose={this.closeModal}
          />
        )}
        {error && <div className="alert alert-danger" role="alert">{error}</div>}
        {(profile || routines.length > 0) && this.renderRoutines(request)}
        {needsProfile && (
          <div className="alert alert-warning" role="alert">
            {i18n._('The probe of this routine is missing or not set up for the operation. Choose another probe.')}
          </div>
        )}
        <div className="form-group">
          <label className="control-label">{i18n._('Probe')}</label>
          <div className={styles.profile}>
            {(profile || needsProfile) && (
              <select
                className="form-control input-sm"
                aria-label={i18n._('Probe')}
                value={profile ? profile.id : ''}
                onChange={(event) => this.setState({ profileId: event.target.value, isProbeTested: false })}
              >
                {needsProfile && <option value="">{i18n._('Choose a probe')}</option>}
                {profiles.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
              </select>
            )}
            {profile && (
              <button
                type="button"
                className="btn btn-sm btn-default"
                aria-label={i18n._('Edit Probe')}
                title={i18n._('Edit Probe')}
                onClick={() => this.openProfile(profile)}
              >
                <i aria-hidden="true" className="fa fa-edit" />
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm btn-default"
              aria-label={i18n._('New Probe')}
              title={i18n._('New Probe')}
              disabled={!profiles}
              onClick={() => this.openProfile(null)}
            >
              <i aria-hidden="true" className="fa fa-plus" />
              {!profile && !needsProfile && <span> {i18n._('New Probe')}</span>}
            </button>
          </div>
        </div>
        {profile && (
          <div>
            {this.renderProbeInput()}
            {this.renderChoice({
              label: i18n._('Operation'),
              options: profile.operations,
              selected: operation,
              getName: getOperationName,
              onSelect: (item) => this.setState({ operation: item })
            })}
            <ProbeDiagram
              operation={operation}
              profile={profile}
              params={{ ...params, ...getWorkPositions(operation, params), isMeasureOnly }}
              units={units}
            />
            {this.renderOperation(profile, operation)}
            {this.renderWorkPosition(operation)}
            <button
              type="button"
              className="btn btn-sm btn-default"
              disabled={!canClick || !request || needsTest}
              title={needsTest ? i18n._('Touch the probe by hand to test it') : undefined}
              // The dialog shows the name of the routine
              onClick={() => onSelect(routine && isSameRequest(request, routine) ? { ...request, routineName: routine.name } : request)}
            >
              {i18n._('Probe')}
            </button>
          </div>
        )}
      </div>
    );
  }
}

export default Wizard;
