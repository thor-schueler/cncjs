import PropTypes from 'prop-types';
import React, { PureComponent } from 'react';
import Space from 'app/components/Space';
import i18n from 'app/lib/i18n';
import styles from './watch-directory.styl';

// Asks for the name of a file or folder, to create or rename it
class WatchDirectoryNameForm extends PureComponent {
    static propTypes = {
      // Tells what the name is for
      label: PropTypes.string.isRequired,
      initialName: PropTypes.string,
      // Number of characters of the initial name that are selected, so that typing replaces them
      selectionLength: PropTypes.number,
      submitLabel: PropTypes.string.isRequired,
      saving: PropTypes.bool,
      // Why the name was not accepted
      error: PropTypes.string,
      // Called with the name, without spaces around it
      onSubmit: PropTypes.func.isRequired,
      onCancel: PropTypes.func.isRequired
    };

    static defaultProps = {
      initialName: '',
      selectionLength: 0,
      saving: false,
      error: ''
    };

    inputEl = null;

    state = {
      name: this.props.initialName
    };

    componentDidMount() {
      this.inputEl.focus();
      this.inputEl.setSelectionRange(0, this.props.selectionLength);
    }

    componentDidUpdate(prevProps) {
      // The field was disabled while saving and lost the focus
      if (prevProps.saving && !this.props.saving) {
        this.inputEl.focus();
      }
    }

    handleChange = (event) => {
      this.setState({ name: event.target.value });
    };

    handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        this.props.onCancel();
      }
    };

    handleSubmit = (event) => {
      event.preventDefault();
      this.props.onSubmit(this.state.name.trim());
    };

    render() {
      const { label, submitLabel, saving, error, onCancel } = this.props;
      const name = this.state.name.trim();
      const hasSlash = /[/\\]/.test(name);
      const canSubmit = !saving && !hasSlash && !['', '.', '..'].includes(name);
      const message = hasSlash ? i18n._('A name cannot contain a slash or backslash.') : error;

      return (
        <form className={styles.nameForm} onSubmit={this.handleSubmit}>
          <div className={styles.nameFormFields}>
            <span className={styles.nameFormLabel} title={label}>{label}</span>
            <Space width="8" />
            <input
              ref={(node) => {
                this.inputEl = node;
              }}
              type="text"
              className="form-control"
              aria-label={label}
              aria-invalid={Boolean(message)}
              autoComplete="off"
              spellCheck={false}
              value={this.state.name}
              disabled={saving}
              onChange={this.handleChange}
              onKeyDown={this.handleKeyDown}
            />
            <button type="submit" className="btn btn-primary" disabled={!canSubmit}>
              {submitLabel}
            </button>
            <button
              type="button"
              className="btn btn-default"
              onClick={onCancel}
              disabled={saving}
            >
              {i18n._('Cancel')}
            </button>
          </div>
          {message && (
            <div role="alert" className={styles.nameFormError}>{message}</div>
          )}
        </form>
      );
    }
}

export default WatchDirectoryNameForm;
