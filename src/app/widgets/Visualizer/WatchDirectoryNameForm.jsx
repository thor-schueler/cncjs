import PropTypes from 'prop-types';
import React, { PureComponent } from 'react';
import i18n from 'app/lib/i18n';
import styles from './watch-directory.styl';

// The field in which a file or folder of the watch directory is named, in place of its name
class WatchDirectoryNameForm extends PureComponent {
    static propTypes = {
      initialName: PropTypes.string.isRequired,
      // Number of characters of the initial name that are selected, so that typing replaces them
      selectionLength: PropTypes.number.isRequired,
      saving: PropTypes.bool,
      // Whether the name was refused
      invalid: PropTypes.bool,
      // Called when the name is edited
      onChange: PropTypes.func.isRequired,
      // Called with the name, without spaces around it
      onSubmit: PropTypes.func.isRequired,
      onCancel: PropTypes.func.isRequired
    };

    static defaultProps = {
      saving: false,
      invalid: false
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
      this.props.onChange();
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
      const { saving, invalid } = this.props;
      const canSubmit = !saving && !['', '.', '..'].includes(this.state.name.trim());

      return (
        <form className={styles.nameForm} onSubmit={this.handleSubmit}>
          <input
            ref={(node) => {
              this.inputEl = node;
            }}
            type="text"
            className="form-control"
            aria-label={i18n._('Name')}
            aria-invalid={invalid}
            autoComplete="off"
            spellCheck={false}
            value={this.state.name}
            disabled={saving}
            onChange={this.handleChange}
            onKeyDown={this.handleKeyDown}
          />
          <button type="submit" className="btn btn-primary" disabled={!canSubmit}>
            {i18n._('Save')}
          </button>
        </form>
      );
    }
}

export default WatchDirectoryNameForm;
