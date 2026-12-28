import path from 'path';
import PropTypes from 'prop-types';
import React from 'react';
import i18n from 'app/lib/i18n';
import { getParentFolders } from './watch-directory-nodes';
import styles from './watch-directory.styl';

// Shows the path of the target folder. Each folder in it can be clicked to select it.
const WatchDirectoryBreadcrumb = ({ folder, isSelected, disabled, onSelectFolder }) => {
  // The empty path is the watch directory itself
  const folders = folder ? ['', ...getParentFolders(folder), folder] : [''];

  return (
    <nav className={styles.breadcrumb} aria-label={i18n._('Target folder:')}>
      {folders.map((folderPath) => {
        const isTarget = folderPath === folder;
        const name = folderPath ? path.basename(folderPath) : './';
        const props = {
          className: folderPath ? styles.breadcrumbFolder : styles.breadcrumbTop,
          title: folderPath || i18n._('Top level')
        };
        const label = isTarget ? <strong>{name}</strong> : name;

        return [
          folderPath && (
            <span key={`separator ${folderPath}`} aria-hidden="true" className={styles.breadcrumbSeparator}>›</span>
          ),
          isTarget && isSelected ? (
            <span key={folderPath} {...props} aria-current="location">{label}</span>
          ) : (
            <button
              key={folderPath}
              {...props}
              type="button"
              disabled={disabled}
              onClick={() => onSelectFolder(folderPath)}
            >
              {label}
            </button>
          )
        ];
      })}
    </nav>
  );
};

WatchDirectoryBreadcrumb.propTypes = {
  // Path of the target folder; empty for the watch directory itself
  folder: PropTypes.string.isRequired,
  // Whether the target folder itself is selected, and not a file in it
  isSelected: PropTypes.bool.isRequired,
  disabled: PropTypes.bool,
  // Called with the path of the folder that was clicked
  onSelectFolder: PropTypes.func.isRequired
};

export default WatchDirectoryBreadcrumb;
