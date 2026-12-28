import path from 'path';
import PropTypes from 'prop-types';
import React, { PureComponent } from 'react';
import i18n from 'app/lib/i18n';
import { getParentFolders } from './watch-directory-nodes';
import styles from './watch-directory.styl';

// Shows the path of the target folder. Each folder in it can be clicked to select it.
class WatchDirectoryBreadcrumb extends PureComponent {
    static propTypes = {
      // Path of the target folder; empty for the watch directory itself
      folder: PropTypes.string.isRequired,
      // Whether the target folder itself is selected, and not a file in it
      isSelected: PropTypes.bool.isRequired,
      disabled: PropTypes.bool,
      // Called with the path of the folder that was clicked
      onSelectFolder: PropTypes.func.isRequired
    };

    static defaultProps = {
      disabled: false
    };

    navEl = null;

    componentDidMount() {
      this.fitTopName();
      window.addEventListener('resize', this.fitTopName);
    }

    componentDidUpdate() {
      this.fitTopName();
    }

    componentWillUnmount() {
      window.removeEventListener('resize', this.fitTopName);
    }

    /**
     * @brief Shows the name of the watch directory next to its icon only if no folder name has to be
     *   shortened for it.
     */
    fitTopName = () => {
      const { classList } = this.navEl;
      classList.remove(styles.withoutTopName); // To measure with the name
      const folderEls = Array.from(this.navEl.getElementsByClassName(styles.breadcrumbFolder));
      if (folderEls.some(el => el.scrollWidth > el.clientWidth)) {
        classList.add(styles.withoutTopName);
      }
    };

    renderLevel(folderPath) {
      const { folder, isSelected, disabled, onSelectFolder } = this.props;
      const isTarget = folderPath === folder;
      const label = folderPath || i18n._('Watch Directory');
      const props = {
        className: folderPath ? styles.breadcrumbFolder : styles.breadcrumbTop,
        title: label,
        'aria-label': label
      };
      const content = folderPath ? path.basename(folderPath) : [
        <i key="icon" aria-hidden="true" className="fa fa-home" />,
        <span key="name" className={styles.breadcrumbTopName}>{label}</span>
      ];

      return isTarget && isSelected ? (
        <span {...props} aria-current="location">{content}</span>
      ) : (
        <button
          {...props}
          type="button"
          disabled={disabled}
          onClick={() => onSelectFolder(folderPath)}
        >
          {content}
        </button>
      );
    }

    render() {
      const { folder } = this.props;
      // The empty path is the watch directory itself
      const folders = folder ? ['', ...getParentFolders(folder), folder] : [''];

      return (
        <nav
          ref={(node) => {
            this.navEl = node;
          }}
          className={styles.breadcrumb}
          aria-label={i18n._('Target folder:')}
        >
          {folders.map(folderPath => (
            <div
              key={folderPath}
              className={folderPath ? styles.breadcrumbLevel : styles.breadcrumbTopLevel}
            >
              {folderPath && <i aria-hidden="true" className="fa fa-angle-right" />}
              {this.renderLevel(folderPath)}
            </div>
          ))}
        </nav>
      );
    }
}

export default WatchDirectoryBreadcrumb;
