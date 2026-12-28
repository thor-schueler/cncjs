import classNames from 'classnames';
import isEqual from 'lodash/isEqual';
import path from 'path';
import PropTypes from 'prop-types';
import React, { PureComponent } from 'react';
import ReactDOM from 'react-dom';
import InfiniteTree from 'react-infinite-tree';
import api from 'app/api';
import Modal from 'app/components/Modal';
import Space from 'app/components/Space';
import controller from 'app/lib/controller';
import i18n from 'app/lib/i18n';
import log from 'app/lib/log';
import renderer from './renderer';
import styles from './renderer.styl';
import {
  getNodeId,
  getNodePath,
  getTargetFolder,
  loadTreeNodes,
  toTreeNode
} from './watch-directory-nodes';
import { uploadFiles } from './watch-directory-upload';
import watchDirectoryStyles from './watch-directory.styl';

class WatchDirectory extends PureComponent {
    static propTypes = {
      state: PropTypes.object,
      actions: PropTypes.object
    };

    tableNode = null;

    treeNode = null;

    uploadInputEl = null;

    dropzoneNode = null;

    // Number of the latest refresh. The result of an earlier one is dropped.
    latestRefresh = 0;

    state = {
      dragging: false,
      uploading: false,
      uploadProgress: 0,
      // Files that were not uploaded because they exist, until the user decides: { folder, files }
      existing: null,
      // Files that could not be uploaded: [{ file, message }]
      failed: [],
      refreshing: false
    };

    componentDidMount() {
      this.addResizeEventListener();
      this.addDropZoneEventListeners();
      this.refresh();
      controller.addListener('watchdir:change', this.handleWatchDirChange);
    }

    componentWillUnmount() {
      this.removeResizeEventListener();
      this.removeDropZoneEventListeners();
      controller.removeListener('watchdir:change', this.handleWatchDirChange);
      clearTimeout(this.watchDirChangeTimer);
      // Drops the result of a refresh that is still under way
      ++this.latestRefresh;
    }

    addDropZoneEventListeners() {
      this.dropzoneNode.addEventListener('dragover', this.handleDragOver);
      this.dropzoneNode.addEventListener('dragleave', this.handleDragLeave);
      this.dropzoneNode.addEventListener('drop', this.handleDrop);
      this.dropzoneNode.addEventListener('click', this.handleClickDropzone);
    }

    removeDropZoneEventListeners() {
      this.dropzoneNode.removeEventListener('dragover', this.handleDragOver);
      this.dropzoneNode.removeEventListener('dragleave', this.handleDragLeave);
      this.dropzoneNode.removeEventListener('drop', this.handleDrop);
      this.dropzoneNode.removeEventListener('click', this.handleClickDropzone);
    }

    addResizeEventListener() {
      window.addEventListener('resize', this.fitHeaderColumns);
    }

    removeResizeEventListener() {
      window.removeEventListener('resize', this.fitHeaderColumns);
    }

    /**
     * @brief Lists a folder of the watch directory.
     * @param folder - path relative to the watch directory
     * @return a promise of its entries
     */
    listFolder = async (folder) => {
      const res = await api.watch.getFiles({ path: folder });
      return res.body.files;
    };

    /**
     * @brief Gives the folders that are open, including those that are just being opened.
     * @return a Set of their node ids
     */
    getOpenNodeIds() {
      const openNodes = this.treeNode.tree.nodes.filter(node => node.state.open || node.state.loading);
      return new Set(openNodes.map(node => node.id));
    }

    /**
     * @brief Loads the tree again. Folders stay open, and the selection and the scroll position are
     *   kept as far as they still exist.
     */
    refresh = async () => {
      const currentRefresh = ++this.latestRefresh;
      this.setState({ refreshing: true });

      try {
        let openNodeIds;
        let nodes;
        // Load again if a folder was opened or closed meanwhile, so that this is not undone.
        do {
          openNodeIds = this.getOpenNodeIds();
          // eslint-disable-next-line no-await-in-loop
          nodes = await loadTreeNodes('', openNodeIds, this.listFolder);
          if (currentRefresh !== this.latestRefresh) {
            return;
          }
        } while (!isEqual(openNodeIds, this.getOpenNodeIds()));

        this.replaceNodes(nodes, openNodeIds);
      } catch (err) {
        log.error('Failed to list the watch directory:', err);
      }

      if (currentRefresh === this.latestRefresh) {
        this.setState({ refreshing: false });
      }
    };

    /**
     * @brief Replaces the contents of the tree.
     * @param nodes - the new tree nodes
     * @param openNodeIds - Set of the node ids of the folders to keep open
     */
    replaceNodes(nodes, openNodeIds) {
      const tree = this.treeNode.tree;
      const selectedNode = tree.getSelectedNode();
      const scrollTop = tree.scrollTop();

      tree.loadData(nodes);
      // The tree opens a folder by itself only if there is something in it.
      tree.nodes
        .filter(node => openNodeIds.has(node.id) && !node.state.open)
        .forEach(node => tree.openNode(node));

      const nodeToSelect = selectedNode && tree.getNodeById(selectedNode.id);
      if (nodeToSelect) {
        tree.selectNode(nodeToSelect, { autoScroll: false, silent: true });
      }
      tree.scrollTop(scrollTop);
      this.props.actions.updateModalParams({ selectedNode: tree.getSelectedNode() });
      this.fitHeaderColumns();
    }

    /**
     * @brief Opens a folder, or closes it if it is open.
     * @param node - the tree node of the folder
     */
    toggleFolder(node) {
      const tree = this.treeNode.tree;
      if (node.state.open) {
        tree.closeNode(node);
      } else {
        tree.openNode(node);
      }
    }

    handleClickUpload = () => {
      this.uploadInputEl.value = null;
      this.uploadInputEl.click();
    };

    handleChangeUploadFiles = (event) => {
      const files = Array.from(event.target.files || []);
      this.upload(files, this.getTargetFolder());
    };

    handleDragOver = (event) => {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      if (!this.state.dragging) {
        this.setState({ dragging: true });
      }
    };

    handleDragLeave = (event) => {
      event.preventDefault();
      if (!this.dropzoneNode || !this.dropzoneNode.contains(event.relatedTarget)) {
        this.setState({ dragging: false });
      }
    };

    handleDrop = (event) => {
      event.preventDefault();
      this.setState({ dragging: false });
      const files = Array.from(event.dataTransfer.files || []);
      this.upload(files, this.getTargetFolder());
    };

    handleClickDropzone = (event) => {
      // Clicking the empty space below the files deselects the current one
      if (!event.target.closest('[data-id], thead')) {
        this.treeNode.tree.selectNode(null);
      }
    };

    handleClickTree = (event) => {
      const row = event.target.closest('[data-id]');
      // The second click of a double click has no effect here
      if (!row || event.detail > 1) {
        return;
      }
      // The tree itself handles a click on the arrow. The class name is not a valid selector.
      const [toggler] = row.getElementsByClassName(styles.treeToggler);
      if (toggler && toggler.contains(event.target)) {
        return;
      }
      const tree = this.treeNode.tree;
      const node = tree.getNodeById(row.getAttribute('data-id'));
      if (node && node.props.type === 'd') {
        // Opening the folder replaces the clicked row, so the tree would not select it afterwards
        tree.selectNode(node);
        this.toggleFolder(node);
      }
    };

    handleWatchDirChange = () => {
      // Coalesce bursts of file system events before refreshing
      clearTimeout(this.watchDirChangeTimer);
      this.watchDirChangeTimer = setTimeout(() => {
        this.refresh();
      }, 200);
    };

    handleClickReplace = () => {
      const { folder, files } = this.state.existing;
      this.upload(files, folder, { overwrite: true });
    };

    handleClickKeepExisting = () => {
      this.setState({ existing: null });
    };

    handleClickDismissFailed = () => {
      this.setState({ failed: [] });
    };

    handleClickUseTopLevel = () => {
      this.treeNode.tree.selectNode(null);
    };

    /**
     * @brief Gives the folder that uploads go to: the selected folder, or that of the selected file.
     * @return the path relative to the watch directory; empty for the watch directory itself
     */
    getTargetFolder() {
      return getTargetFolder(this.treeNode.tree.getSelectedNode());
    }

    /**
     * @brief Uploads files, and keeps those that exist or fail in the state to be shown.
     * @param files - the `File` objects
     * @param folder - path of the folder to upload to, relative to the watch directory
     * @param options.overwrite - whether to replace existing files
     */
    async upload(files, folder, { overwrite = false } = {}) {
      if (files.length === 0 || this.state.uploading) {
        return;
      }
      this.setState({ uploading: true, uploadProgress: 0, existing: null, failed: [] });

      const { existing, failed } = await uploadFiles(files, {
        overwrite,
        uploadFile: (file, onProgress) => api.watch.uploadFile({
          file: path.join(folder, file.name),
          data: file,
          overwrite,
          onProgress
        }),
        onProgress: (uploadProgress) => this.setState({ uploadProgress })
      });
      failed.forEach(({ file, message }) => {
        log.error(`Failed to upload ${JSON.stringify(file.name)} to the watch directory: ${message}`);
      });

      const tree = this.treeNode && this.treeNode.tree;
      if (!tree) { // The dialog was closed meanwhile
        return;
      }
      this.setState({
        uploading: false,
        uploadProgress: 0,
        existing: existing.length > 0 ? { folder, files: existing } : null,
        failed
      });
      // Show what was uploaded into a closed folder
      const folderNode = tree.getNodeById(getNodeId(folder));
      if (folderNode && !folderNode.state.open) {
        tree.openNode(folderNode);
      }
    }

    addColumnGroup() {
      if (!this.treeNode) {
        return;
      }

      this.treeNode.tree.scrollElement.style.height = '240px';
      // Keep a constant vertical scrollbar gutter so it never covers the table
      this.treeNode.tree.scrollElement.style.overflowY = 'scroll';
      this.treeNode.tree.scrollElement.style.overflowX = 'hidden';
      const table = this.treeNode.tree.contentElement.parentNode;
      const colgroup = document.createElement('colgroup');
      table.appendChild(colgroup);

      for (let i = 0; i < 4; ++i) {
        const col = document.createElement('col');
        colgroup.appendChild(col);
      }
    }

    // An arrow function because it is also a listener for the `resize` event
    fitHeaderColumns = () => {
      const ready = this.tableNode && this.treeNode;
      if (!ready) {
        return;
      }

      const elTable = ReactDOM.findDOMNode(this.tableNode);
      const elTree = this.treeNode.tree.options.el;
      const tableHeaders = elTable.querySelectorAll('tr > th');
      const colgroup = elTree.querySelector('colgroup');
      const row = elTree.querySelector('tbody > tr');

      // Measure the natural width of each column
      const widths = [];
      let i = 0;
      let child = row.firstChild;
      let col = colgroup.firstChild;
      while (child && col) {
        widths.push(Math.max(child.clientWidth, tableHeaders[i].clientWidth));
        ++i;

        child = child.nextSibling;
        col = col.nextSibling;
      }

      // Reserve 8px on the right edge for the vertical scrollbar
      const available = elTree.clientWidth - 8;

      // Keep compact columns bounded so the name column gets the remaining space.
      const maxColumnRatios = [0, 0.24, 0.14, 0.1];
      for (let column = 1; column < widths.length; ++column) {
        widths[column] = Math.min(
          widths[column],
          Math.round(available * maxColumnRatios[column])
        );
      }

      const othersTotal = widths.slice(1).reduce((sum, width) => sum + width, 0);
      widths[0] = Math.max(Math.round(available * 0.4), available - othersTotal);

      i = 0;
      child = row.firstChild;
      col = colgroup.firstChild;
      while (child && col) {
        col.style.minWidth = widths[i] + 'px';
        col.style.width = widths[i] + 'px';
        tableHeaders[i].style.width = widths[i] + 'px';
        ++i;

        child = child.nextSibling;
        col = col.nextSibling;
      }
    };

    render() {
      const { state, actions } = this.props;
      const { selectedNode = null } = state.modal.params;
      const { dragging, uploading, uploadProgress, existing, failed, refreshing } = this.state;
      const targetFolder = getTargetFolder(selectedNode);
      const canUpload = selectedNode && selectedNode.props.type === 'f';

      return (
        <Modal disableOverlay size="md" style={{ width: '80vw' }} onClose={actions.closeModal}>
          <Modal.Header>
            <Modal.Title>{i18n._('Watch Directory')}</Modal.Title>
          </Modal.Header>
          <Modal.Body>
            <div className={watchDirectoryStyles.toolbar}>
              <input
                ref={(node) => {
                  this.uploadInputEl = node;
                }}
                type="file"
                multiple={true}
                style={{ display: 'none' }}
                onChange={this.handleChangeUploadFiles}
              />
              <button
                type="button"
                className="btn btn-default"
                onClick={this.handleClickUpload}
                disabled={uploading}
              >
                <i aria-hidden="true" className="fa fa-upload" />
                <Space width="4" />
                {i18n._('Upload')}
              </button>
              {uploading && (
                <i aria-hidden="true" className="fa fa-circle-o-notch fa-spin" style={{ marginLeft: 8 }} />
              )}
              <button
                type="button"
                className="btn btn-default"
                style={{ marginLeft: 'auto' }}
                title={i18n._('Refresh')}
                aria-label={i18n._('Refresh')}
                onClick={this.refresh}
              >
                <i aria-hidden="true" className={classNames('fa fa-refresh', { 'fa-spin': refreshing })} />
              </button>
            </div>
            <div className={watchDirectoryStyles.target}>
              {i18n._('Target folder:')}
              <Space width="4" />
              <strong title={targetFolder}>{targetFolder || i18n._('Top level')}</strong>
              {targetFolder && (
                <button
                  type="button"
                  className="btn btn-link"
                  onClick={this.handleClickUseTopLevel}
                >
                  {i18n._('Use top level')}
                </button>
              )}
            </div>
            <div
              ref={(node) => {
                this.dropzoneNode = node;
              }}
              className={classNames(watchDirectoryStyles.dropzone, {
                [watchDirectoryStyles.dropzoneOver]: dragging
              })}
            >
              <table
                ref={node => {
                  this.tableNode = node;
                }}
                style={{
                  width: '100%'
                }}
              >
                <thead>
                  <tr>
                    <th style={{ paddingLeft: 20 }}>{i18n._('Name')}</th>
                    <th>{i18n._('Date modified')}</th>
                    <th>{i18n._('Type')}</th>
                    <th>{i18n._('Size')}</th>
                  </tr>
                </thead>
              </table>
              <InfiniteTree
                style={{ height: 240 }}
                ref={node => {
                  if (!this.treeNode) {
                    this.treeNode = node;
                    this.addColumnGroup();
                  }
                }}
                noDataClass={styles.noData}
                togglerClass={styles.treeToggler}
                autoOpen={true}
                layout="table"
                loadNodes={async (parentNode, done) => {
                  const folder = getNodePath(parentNode);
                  let nodes = [];
                  let error = null;
                  try {
                    nodes = (await this.listFolder(folder)).map(entry => toTreeNode(folder, entry));
                  } catch (err) {
                    // The folder may have been removed meanwhile. The tree shows its loading
                    // indicator until `done()` is called.
                    log.error('Failed to list a folder of the watch directory:', err);
                    error = err;
                  }
                  // A refresh may have replaced the node. The tree would mix up the old and the new one.
                  const tree = this.treeNode && this.treeNode.tree;
                  if (tree && tree.getNodeById(parentNode.id) === parentNode) {
                    done(error, nodes);
                  }
                }}
                rowRenderer={renderer}
                shouldSelectNode={(node) => {
                  const tree = this.treeNode.tree;
                  if (node && (node === tree.getSelectedNode())) {
                    return false; // Prevent from deselecting the current node
                  }
                  return true;
                }}
                onContentDidUpdate={() => {
                  this.fitHeaderColumns();
                }}
                onKeyDown={(event) => {
                  // Prevent the default scroll
                  event.preventDefault();

                  const tree = this.treeNode.tree;
                  const node = tree.getSelectedNode();
                  const nodeIndex = tree.getSelectedIndex();

                  if (event.keyCode === 13) { // Enter
                    if (!node) {
                      return;
                    }
                    if (node.props.type === 'd') {
                      this.toggleFolder(node);
                      return;
                    }
                    actions.loadFile(getNodePath(node));
                    actions.closeModal();
                  } else if (event.keyCode === 37) { // Left
                    tree.closeNode(node);
                  } else if (event.keyCode === 38) { // Up
                    const prevNode = tree.nodes[nodeIndex - 1] || node;
                    tree.selectNode(prevNode);
                  } else if (event.keyCode === 39) { // Right
                    tree.openNode(node);
                  } else if (event.keyCode === 40) { // Down
                    const nextNode = tree.nodes[nodeIndex + 1] || node;
                    tree.selectNode(nextNode);
                  }
                }}
                onClick={this.handleClickTree}
                onSelectNode={(node) => {
                  actions.updateModalParams({ selectedNode: node });
                }}
                onDoubleClick={(event) => {
                  event.stopPropagation();

                  // Call setTimeout(fn, 0) to make sure it returns the last selected node
                  setTimeout(() => {
                    const tree = this.treeNode.tree;
                    const node = tree.getSelectedNode();

                    // The first click has already opened or closed a folder
                    if (node && node.props.type === 'f') {
                      actions.loadFile(getNodePath(node));
                      actions.closeModal();
                    }
                  }, 0);
                }}
              />
              {dragging && (
                <div className={watchDirectoryStyles.dropzoneHint}>
                  <i aria-hidden="true" className="fa fa-upload" />
                  <Space width="8" />
                  {i18n._('Drop files to upload')}
                </div>
              )}
              {uploading && (
                <div className={watchDirectoryStyles.dropzoneHint}>
                  <div className={watchDirectoryStyles.progressLabel}>
                    <i aria-hidden="true" className="fa fa-circle-o-notch fa-spin" />
                    <Space width="8" />
                    {i18n._('Uploading...')} {uploadProgress}%
                  </div>
                  <div className="progress" style={{ marginBottom: 0 }}>
                    <div
                      className="progress-bar"
                      role="progressbar"
                      aria-label={i18n._('Uploading...')}
                      aria-valuenow={uploadProgress}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      style={{ width: uploadProgress + '%' }}
                    />
                  </div>
                </div>
              )}
            </div>
            {existing && (
              <div role="alert" className={classNames(watchDirectoryStyles.message, watchDirectoryStyles.messageWarning)}>
                <div className={watchDirectoryStyles.messageText}>
                  {i18n._('Already in {{folder}}:', {
                    folder: existing.folder || i18n._('Top level'),
                    interpolation: { escapeValue: false }
                  })}
                  {' '}
                  <strong>{existing.files.map(file => file.name).join(', ')}</strong>
                </div>
                <button
                  type="button"
                  className="btn btn-default"
                  onClick={this.handleClickKeepExisting}
                >
                  {i18n._('Keep existing')}
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={this.handleClickReplace}
                >
                  {i18n._('Replace')}
                </button>
              </div>
            )}
            {failed.length > 0 && (
              <div role="alert" className={classNames(watchDirectoryStyles.message, watchDirectoryStyles.messageError)}>
                <div className={watchDirectoryStyles.messageText}>
                  {i18n._('Could not be uploaded:')}
                  {failed.map(({ file, message }) => (
                    <div key={file.name}>
                      <strong>{file.name}</strong>
                      {message && ` (${message})`}
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  className="btn btn-default"
                  onClick={this.handleClickDismissFailed}
                >
                  {i18n._('OK')}
                </button>
              </div>
            )}
          </Modal.Body>
          <Modal.Footer>
            <button
              type="button"
              className="btn btn-default"
              onClick={actions.closeModal}
            >
              {i18n._('Cancel')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                const tree = this.treeNode.tree;
                const node = tree.getSelectedNode();

                if (node) {
                  actions.loadFile(getNodePath(node));
                  actions.closeModal();
                }
              }}
              disabled={!canUpload}
            >
              {i18n._('Load G-code')}
            </button>
          </Modal.Footer>
        </Modal>
      );
    }
}

export default WatchDirectory;
