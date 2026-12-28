import classNames from 'classnames';
import path from 'path';
import PropTypes from 'prop-types';
import React, { PureComponent } from 'react';
import i18n from 'app/lib/i18n';
import log from 'app/lib/log';
import { getParentFolders } from './watch-directory-nodes';
import styles from './watch-directory.styl';

// Asks for the folder that a file or folder of the watch directory is moved to
class WatchDirectoryFolderPicker extends PureComponent {
    static propTypes = {
      // What is moved. All paths are relative to the watch directory, which itself is the empty path.
      item: PropTypes.shape({
        type: PropTypes.string.isRequired, // 'd' for a folder
        folder: PropTypes.string.isRequired, // Path of the folder it is in
        name: PropTypes.string.isRequired
      }).isRequired,
      // Paths of the folders that are open at first
      initialOpenFolders: PropTypes.arrayOf(PropTypes.string).isRequired,
      // Takes the path of a folder and returns a promise of its entries
      listFolder: PropTypes.func.isRequired,
      saving: PropTypes.bool,
      // Called when another folder is chosen
      onChange: PropTypes.func.isRequired,
      // Called with the path of the chosen folder
      onSubmit: PropTypes.func.isRequired,
      onCancel: PropTypes.func.isRequired
    };

    static defaultProps = {
      saving: false
    };

    formEl = null;

    state = {
      openFolders: ['', ...this.props.initialOpenFolders],
      // Names of the folders in a folder, by its path. A folder is missing until it is loaded.
      subfolders: {},
      chosenFolder: null
    };

    async componentDidMount() {
      this.formEl.focus();
      await this.loadOpenFolders();
    }

    componentDidUpdate(prevProps) {
      // It was not moved, possibly because the folders are out of date
      if (prevProps.saving && !this.props.saving) {
        this.formEl.focus();
        this.loadOpenFolders();
      }
    }

    loadOpenFolders() {
      return Promise.all(this.state.openFolders.map(this.loadFolder));
    }

    loadFolder = async (folder) => {
      let names = [];
      try {
        const entries = await this.props.listFolder(folder);
        names = entries.filter(({ type }) => type === 'd').map(({ name }) => name);
      } catch (err) { // It may have been removed meanwhile
        log.error('Failed to list a folder of the watch directory:', err);
      }
      if (this.formEl) { // Not closed meanwhile
        this.setState(({ subfolders }) => ({ subfolders: { ...subfolders, [folder]: names } }));
      }
    };

    /**
     * @brief Gives the rows to show, which are the folders in the open ones.
     * @param folder - path of the folder to start with
     * @return the paths of this folder and of the folders shown below it, in this order
     */
    getVisibleFolders(folder) {
      const { openFolders, subfolders } = this.state;
      const isOpen = openFolders.includes(folder) && !this.isItem(folder);
      const names = (isOpen && subfolders[folder]) || [];
      return names.reduce(
        (folders, name) => folders.concat(this.getVisibleFolders(path.join(folder, name))),
        [folder]
      );
    }

    isItem(folder) {
      const { item } = this.props;
      return item.type === 'd' && folder === path.join(item.folder, item.name);
    }

    /**
     * @brief Tells why the item cannot be moved to a folder.
     * @param folder - path of the folder
     * @return the reason, or an empty string if it can be moved there
     */
    getObstacle(folder) {
      if (folder === this.props.item.folder) {
        return i18n._('Already here');
      }
      return this.isItem(folder) ? i18n._('Cannot be moved into itself') : '';
    }

    toggleFolder(folder) {
      const { openFolders } = this.state;
      if (openFolders.includes(folder)) {
        this.setState({ openFolders: openFolders.filter(openFolder => openFolder !== folder) });
      } else {
        this.setState({ openFolders: [...openFolders, folder] });
        this.loadFolder(folder);
      }
    }

    handleKeyDown = (event) => {
      if (event.key === 'Escape' && !this.props.saving) {
        event.stopPropagation();
        this.props.onCancel();
      }
    };

    handleSubmit = (event) => {
      event.preventDefault();
      this.props.onSubmit(this.state.chosenFolder);
    };

    renderFolder(folder) {
      const { openFolders, subfolders, chosenFolder } = this.state;
      const { saving, onChange } = this.props;
      const name = folder ? path.basename(folder) : i18n._('Watch Directory');
      const isOpen = openFolders.includes(folder);
      const isEmpty = subfolders[folder] && subfolders[folder].length === 0;
      const canToggle = Boolean(folder) && !isEmpty && !this.isItem(folder);
      const obstacle = this.getObstacle(folder);
      const isChosen = folder === chosenFolder;
      const depth = folder ? getParentFolders(folder).length + 1 : 0;

      return (
        <div
          key={folder}
          className={classNames(styles.pickerFolder, { [styles.pickerFolderChosen]: isChosen })}
          style={{ paddingLeft: depth * 18 }}
        >
          {canToggle ? (
            <button
              type="button"
              className={styles.pickerArrow}
              aria-label={name}
              aria-expanded={isOpen}
              onClick={() => this.toggleFolder(folder)}
            >
              <i aria-hidden="true" className={classNames('fa fa-fw', isOpen ? 'fa-chevron-down' : 'fa-chevron-right')} />
            </button>
          ) : (
            <span className={styles.pickerArrow} />
          )}
          <label className={classNames({ [styles.pickerFolderDisabled]: obstacle })}>
            <input
              type="radio"
              name="watch-directory-folder"
              checked={isChosen}
              disabled={saving || Boolean(obstacle)}
              onChange={() => {
                this.setState({ chosenFolder: folder });
                onChange();
              }}
            />
            <i aria-hidden="true" className={classNames('fa fa-fw', folder ? 'fa-folder-o' : 'fa-home')} />
            <span className={styles.pickerFolderName} title={folder || name}>{name}</span>
            {obstacle && <span className={styles.pickerObstacle}>{obstacle}</span>}
          </label>
        </div>
      );
    }

    render() {
      const { item, saving, onCancel } = this.props;
      const { chosenFolder } = this.state;
      const folders = this.getVisibleFolders('');
      const canSubmit = !saving && folders.includes(chosenFolder) && !this.getObstacle(chosenFolder);
      const title = i18n._('Move {{name}} to:', { name: item.name, interpolation: { escapeValue: false } });

      return (
        // The key handler only serves the fields and buttons in the form
        // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
        <form
          ref={(node) => {
            this.formEl = node;
          }}
          className={styles.picker}
          tabIndex={-1}
          aria-label={title}
          onSubmit={this.handleSubmit}
          onKeyDown={this.handleKeyDown}
        >
          <div className={styles.pickerTitle} title={item.name}>{title}</div>
          <div className={styles.pickerFolders} role="radiogroup" aria-label={title}>
            {folders.map(folder => this.renderFolder(folder))}
          </div>
          <div className={styles.pickerButtons}>
            <button
              type="button"
              className="btn btn-default"
              onClick={onCancel}
              disabled={saving}
            >
              {i18n._('Back')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={!canSubmit}>
              {i18n._('Move here')}
            </button>
          </div>
        </form>
      );
    }
}

export default WatchDirectoryFolderPicker;
