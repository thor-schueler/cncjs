import classNames from 'classnames';
import PropTypes from 'prop-types';
import React, { PureComponent } from 'react';
import i18n from 'app/lib/i18n';
import styles from './watch-directory.styl';

// Asks whether to delete a file or folder of the watch directory, or tells why it was not deleted
class WatchDirectoryDeletePrompt extends PureComponent {
    static propTypes = {
      // Name of the file or folder
      name: PropTypes.string.isRequired,
      saving: PropTypes.bool,
      // Why it cannot be deleted
      error: PropTypes.string,
      onConfirm: PropTypes.func.isRequired,
      // Called to keep the file or folder, or when the error was read
      onDismiss: PropTypes.func.isRequired
    };

    static defaultProps = {
      saving: false,
      error: ''
    };

    dismissButtonEl = null;

    componentDidMount() {
      this.dismissButtonEl.focus();
    }

    componentDidUpdate(prevProps) {
      // The button was disabled while deleting and lost the focus
      if (prevProps.saving && !this.props.saving) {
        this.dismissButtonEl.focus();
      }
    }

    handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        this.props.onDismiss();
      }
    };

    render() {
      const { name, saving, error, onConfirm, onDismiss } = this.props;

      return (
        <div role="alert" className={classNames(styles.message, styles.messageError)}>
          <div className={styles.messageText}>
            {error || i18n._('Delete {{name}}? This cannot be undone.', { name, interpolation: { escapeValue: false } })}
          </div>
          <button
            ref={(node) => {
              this.dismissButtonEl = node;
            }}
            type="button"
            className="btn btn-default"
            disabled={saving}
            onClick={onDismiss}
            onKeyDown={this.handleKeyDown}
          >
            {error ? i18n._('OK') : i18n._('Keep')}
          </button>
          {!error && (
            <button
              type="button"
              className="btn btn-danger"
              disabled={saving}
              onClick={onConfirm}
              onKeyDown={this.handleKeyDown}
            >
              {i18n._('Delete')}
            </button>
          )}
        </div>
      );
    }
}

export default WatchDirectoryDeletePrompt;
