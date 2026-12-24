import PropTypes from 'prop-types';
import React, { PureComponent } from 'react';
import { Button } from 'app/components/Buttons';
import Modal from 'app/components/Modal';
import i18n from 'app/lib/i18n';

// Names a new routine, or renames or deletes a saved one
class EditRoutine extends PureComponent {
  static propTypes = {
    // The routine, without an ID for a new one
    routine: PropTypes.object.isRequired,
    // Return a promise that rejects with a message for the user
    onSave: PropTypes.func.isRequired,
    onDelete: PropTypes.func.isRequired,
    onClose: PropTypes.func.isRequired
  };

  state = {
    name: this.props.routine.name,
    isConfirmingDelete: false,
    error: ''
  };

  handleSave = async () => {
    try {
      await this.props.onSave({ ...this.props.routine, name: this.state.name });
    } catch (message) {
      this.setState({ error: message });
    }
  };

  handleDelete = async () => {
    try {
      await this.props.onDelete(this.props.routine);
    } catch (message) {
      this.setState({ error: message });
    }
  };

  render() {
    const { routine, onClose } = this.props;
    const { name, isConfirmingDelete, error } = this.state;
    const canSave = name.trim().length > 0;

    return (
      <Modal disableOverlay size="sm" onClose={onClose}>
        <Modal.Header>
          <Modal.Title>
            {routine.id ? i18n._('Edit Routine') : i18n._('Save as New Routine')}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {error && <div className="alert alert-danger" role="alert">{error}</div>}
          <div className="form-group">
            <label className="control-label">{i18n._('Name')}</label>
            <input
              type="text"
              className="form-control input-sm"
              aria-label={i18n._('Name')}
              value={name}
              onChange={(event) => this.setState({ name: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && canSave) {
                  this.handleSave();
                }
              }}
            />
          </div>
          {routine.id ? (
            <p>{i18n._('Macros that run this routine (%probe) need the new name if you change it.')}</p>
          ) : (
            <p>{i18n._('A routine saves the operation with its probe, sizes and offsets. If you change the probe later, the routine uses the new values.')}</p>
          )}
        </Modal.Body>
        <Modal.Footer>
          {routine.id && (
            <Button
              btnStyle="danger"
              className="pull-left"
              onClick={isConfirmingDelete ? this.handleDelete : () => this.setState({ isConfirmingDelete: true })}
            >
              {isConfirmingDelete ? i18n._('Delete this routine?') : i18n._('Delete')}
            </Button>
          )}
          <Button onClick={onClose}>{i18n._('Cancel')}</Button>
          <Button btnStyle="primary" disabled={!canSave} onClick={this.handleSave}>{i18n._('Save')}</Button>
        </Modal.Footer>
      </Modal>
    );
  }
}

export default EditRoutine;
