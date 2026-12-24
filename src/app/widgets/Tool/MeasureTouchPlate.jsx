import get from 'lodash/get';
import PropTypes from 'prop-types';
import React, { PureComponent } from 'react';
import api from 'app/api';
import { Button } from 'app/components/Buttons';
import Modal from 'app/components/Modal';
import i18n from 'app/lib/i18n';
import log from 'app/lib/log';
import { PROBE_OPERATION_TOOL_SETTER, PROBE_OPERATION_Z } from '../Probe/constants';
import LengthInput from '../Probe/LengthInput';
import ProbeDiagram from '../Probe/ProbeDiagram';
import { getWorkPositionHelp, getWorkPositionTitle, getWorkPositions } from '../Probe/wizardHelpers';

// Asks for the probe and the surface to measure the touch plate height with
class MeasureTouchPlate extends PureComponent {
  static propTypes = {
    config: PropTypes.object.isRequired,
    units: PropTypes.string.isRequired,
    // Whether the controller reports the probe as touching; null if it does not report the probe
    isProbeActive: PropTypes.bool,
    // Called with the request the user wants to run
    onSelect: PropTypes.func.isRequired,
    onClose: PropTypes.func.isRequired
  };

  state = {
    // The probes that can touch a surface; null until they are loaded
    profiles: null,
    profileId: this.props.config.get('touchPlateHeight.profileId', ''),
    // From the surface down to the zero point, in mm; null while the text is not a number. Not saved: it
    // belongs to the workpiece.
    zeroOffset: 0,
    // The user has touched the probe by hand and the controller has seen it
    isProbeTested: false,
    error: ''
  };

  isUnmounted = false;

  componentDidMount() {
    this.loadProfiles();
  }

  componentWillReceiveProps(nextProps) {
    if (nextProps.isProbeActive) {
      this.setState({ isProbeTested: true });
    }
  }

  componentWillUnmount() {
    this.isUnmounted = true;
  }

  loadProfiles = async () => {
    let profiles = [];
    let error = '';
    try {
      const res = await api.probeProfiles.fetch();
      profiles = res.body.records.filter(({ operations }) => operations.includes(PROBE_OPERATION_Z));
    } catch (res) {
      log.error('Failed to load the probe profiles');
      error = get(res, 'body.msg') || i18n._('An unexpected error has occurred.');
    }
    if (!this.isUnmounted) {
      this.setState({ profiles, error });
    }
  };

  handleSelect = (profile, params) => {
    this.props.config.set('touchPlateHeight.profileId', profile.id);
    this.props.onSelect({ operation: PROBE_OPERATION_TOOL_SETTER, profileId: profile.id, params });
  };

  render() {
    const { units, isProbeActive, onClose } = this.props;
    const { profiles, profileId, zeroOffset, isProbeTested, error } = this.state;
    const profile = profiles && (profiles.find(({ id }) => id === profileId) || profiles[0]);
    const params = getWorkPositions(PROBE_OPERATION_Z, { zeroOffset });
    // Only Grbl reports the probe input
    const needsTest = profile && profile.isTestRequired && (isProbeActive !== null) && !isProbeTested;

    return (
      <Modal disableOverlay size="sm" onClose={onClose}>
        <Modal.Header>
          <Modal.Title>{i18n._('Measure the touch plate height')}</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {error && <div className="alert alert-danger" role="alert">{error}</div>}
          {profiles && !profile && !error && (
            <div className="alert alert-warning" role="alert">
              {i18n._('This needs a probe that can touch a surface (Z). Create it in the wizard of the Probe widget.')}
            </div>
          )}
          {profile && (
            <div>
              <p>{i18n._('The same probe touches the workpiece and then the touch plate at the tool probe position. The height of the touch plate is the difference.')}</p>
              <div className="form-group">
                <label className="control-label">{i18n._('Probe')}</label>
                <select
                  className="form-control input-sm"
                  aria-label={i18n._('Probe')}
                  value={profile.id}
                  onChange={(event) => this.setState({ profileId: event.target.value, isProbeTested: false })}
                >
                  {profiles.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                </select>
              </div>
              <ProbeDiagram
                operation={PROBE_OPERATION_TOOL_SETTER}
                profile={profile}
                params={params}
                units={units}
              />
              <LengthInput
                label={getWorkPositionTitle(PROBE_OPERATION_Z)}
                help={getWorkPositionHelp(PROBE_OPERATION_Z, 'Z')}
                value={zeroOffset}
                units={units}
                onChange={(value) => this.setState({ zeroOffset: value })}
              />
              {needsTest && <div role="status">{i18n._('Touch the probe by hand to test it')}</div>}
            </div>
          )}
        </Modal.Body>
        <Modal.Footer>
          <Button onClick={onClose}>{i18n._('Cancel')}</Button>
          <Button
            btnStyle="primary"
            disabled={!profile || zeroOffset === null || needsTest}
            onClick={() => this.handleSelect(profile, params)}
          >
            {i18n._('Continue')}
          </Button>
        </Modal.Footer>
      </Modal>
    );
  }
}

export default MeasureTouchPlate;
