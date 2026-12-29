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
import WatchDirectoryBreadcrumb from './WatchDirectoryBreadcrumb';
import WatchDirectoryDeletePrompt from './WatchDirectoryDeletePrompt';
import WatchDirectoryFolderPicker from './WatchDirectoryFolderPicker';
import WatchDirectoryNameForm from './WatchDirectoryNameForm';
import {
  NEW_FOLDER_NODE_ID,
  addNewFolderNode,
  getMovedPath,
  getNodeId,
  getNodePath,
  getParentFolders,
  getTargetFolder,
  loadTreeNodes,
  toTreeNode
} from './watch-directory-nodes';
import { uploadFiles } from './watch-directory-upload';
import watchDirectoryStyles from './watch-directory.styl';

/**
 * @brief Gives the reason why a request failed.
 * @param res - the response; undefined if there is none
 * @return the message of the server, or that it did not answer
 */
const getErrorMessage = (res) => {
  const { body } = { ...res };
  return (body && body.msg) || i18n._('The server did not answer.');
};

class WatchDirectory extends PureComponent {
    static propTypes = {
      state: PropTypes.object,
      actions: PropTypes.object
    };

    tableNode = null;

    treeNode = null;

    uploadInputEl = null;

    dropzoneNode = null;

    nameFormEl = null;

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
      // The file or folder that is being named: { type, folder, name, saving, error }. `name` is the
      // current name of what is renamed, and empty for a new folder.
      naming: null,
      // The file or folder for which a new folder is being chosen: { type, folder, name, saving, error }
      moving: null,
      // The file or folder that the user is asked about deleting: { type, folder, name, saving, error }
      deleting: null,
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
      // `scroll` does not bubble
      this.dropzoneNode.addEventListener('scroll', this.positionNameForm, true);
    }

    removeDropZoneEventListeners() {
      this.dropzoneNode.removeEventListener('dragover', this.handleDragOver);
      this.dropzoneNode.removeEventListener('dragleave', this.handleDragLeave);
      this.dropzoneNode.removeEventListener('drop', this.handleDrop);
      this.dropzoneNode.removeEventListener('click', this.handleClickDropzone);
      this.dropzoneNode.removeEventListener('scroll', this.positionNameForm, true);
    }

    addResizeEventListener() {
      window.addEventListener('resize', this.handleResize);
    }

    removeResizeEventListener() {
      window.removeEventListener('resize', this.handleResize);
    }

    handleResize = () => {
      this.fitHeaderColumns();
      this.positionNameForm();
    };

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
     * @brief Gives the paths of the open folders.
     */
    getOpenFolders() {
      return this.treeNode.tree.nodes.filter(node => node.state.open).map(getNodePath);
    }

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
     * @param options.foldersToOpen - paths of folders to open in addition
     * @param options.pathToSelect - path of a file or folder to select and scroll to
     * @return a promise of whether the tree is up to date; it is not if another refresh took over
     */
    refresh = async ({ foldersToOpen = [], pathToSelect = null } = {}) => {
      const nodeIdsToOpen = foldersToOpen.map(getNodeId);
      const getNodeIdsToLoad = () => new Set([...this.getOpenNodeIds(), ...nodeIdsToOpen]);
      const currentRefresh = ++this.latestRefresh;
      this.setState({ refreshing: true });

      try {
        let openNodeIds;
        let nodes;
        // Load again if a folder was opened or closed meanwhile, so that this is not undone.
        do {
          openNodeIds = getNodeIdsToLoad();
          // eslint-disable-next-line no-await-in-loop
          nodes = await loadTreeNodes('', openNodeIds, this.listFolder);
          if (currentRefresh !== this.latestRefresh) {
            return false;
          }
        } while (!isEqual(openNodeIds, getNodeIdsToLoad()));

        const { naming } = this.state;
        const isNewFolder = naming && !naming.name;
        this.replaceNodes(
          isNewFolder ? addNewFolderNode(nodes, naming.folder) : nodes,
          openNodeIds,
          pathToSelect
        );
      } catch (err) {
        log.error('Failed to list the watch directory:', err);
      }

      if (currentRefresh !== this.latestRefresh) {
        return false;
      }
      this.setState({ refreshing: false });
      return true;
    };

    /**
     * @brief Loads the tree again, and once more if another refresh took over, for example because
     *   the server announced a change.
     * @param options - see `refresh()`
     * @return a promise that resolves when the options have been applied or the dialog was closed
     */
    async refreshCompletely(options) {
      let isUpToDate = false;
      while (!isUpToDate && this.isOpen()) {
        // eslint-disable-next-line no-await-in-loop
        isUpToDate = await this.refresh(options);
      }
    }

    /**
     * @brief Replaces the contents of the tree.
     * @param nodes - the new tree nodes
     * @param openNodeIds - Set of the node ids of the folders to keep open
     * @param pathToSelect - path of the file or folder to select and scroll to, or null to keep the
     *   selection and the scroll position
     */
    replaceNodes(nodes, openNodeIds, pathToSelect) {
      const tree = this.treeNode.tree;
      const selectedNode = tree.getSelectedNode();
      const scrollTop = tree.scrollTop();

      tree.loadData(nodes);
      // The tree opens a folder by itself only if there is something in it.
      tree.nodes
        .filter(node => openNodeIds.has(node.id) && !node.state.open)
        .forEach(node => tree.openNode(node));

      const newNode = pathToSelect && tree.getNodeById(getNodeId(pathToSelect));
      const nodeToSelect = newNode || (selectedNode && tree.getNodeById(selectedNode.id));
      if (nodeToSelect) {
        tree.selectNode(nodeToSelect, { autoScroll: false, silent: true });
      }
      tree.scrollTop(scrollTop);
      if (newNode) {
        this.scrollIntoView(newNode);
      }
      this.props.actions.updateModalParams({ selectedNode: tree.getSelectedNode() });
      this.fitHeaderColumns();
      this.positionNameForm();

      const { naming } = this.state;
      if (naming && !naming.saving && !this.getNamedNode()) { // It was removed meanwhile
        this.stopNaming();
      }
      const isMissing = ({ folder, name }) => !tree.getNodeById(getNodeId(path.join(folder, name)));
      const { moving, deleting } = this.state;
      if (moving && !moving.saving && isMissing(moving)) {
        this.handleCancelMoving();
      }
      if (deleting && !deleting.saving && isMissing(deleting)) {
        this.handleCancelDeleting();
      }
    }

    /**
     * @brief Finds the row of a tree node.
     * @param node - the tree node
     * @return the element, or null if there is none, because the tree leaves out rows far away
     */
    getRow(node) {
      return this.treeNode.tree.contentElement.querySelector(`[data-id="${node.id}"]`);
    }

    /**
     * @brief Tells whether the row of a tree node is completely visible.
     * @param node - the tree node
     * @return false also if the tree has left out the row
     */
    isInView(node) {
      const { scrollElement } = this.treeNode.tree;
      const row = this.getRow(node);
      if (!row) {
        return false;
      }
      const rowRect = row.getBoundingClientRect();
      const viewRect = scrollElement.getBoundingClientRect();
      return rowRect.top >= viewRect.top && rowRect.bottom <= viewRect.bottom;
    }

    /**
     * @brief Scrolls to the row of a tree node if it is not completely visible.
     * @param node - the tree node
     */
    scrollIntoView(node) {
      if (!this.isInView(node)) {
        this.treeNode.tree.scrollToNode(node);
      }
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
      const isInForm = Boolean(event.target.closest('form'));
      if (!isInForm && !event.target.closest('[data-id], thead')) {
        this.treeNode.tree.selectNode(null);
      }
      // Clicking elsewhere in the list cancels the naming. The tree handles the click with a delay,
      // and needs the clicked row for that, so the rows must not be redrawn before.
      if (!isInForm && this.state.naming) {
        setTimeout(this.handleCancelNaming, 0);
      }
      // It also dismisses the question about deleting
      const { deleting } = this.state;
      if (deleting && !deleting.saving) {
        this.handleCancelDeleting();
      }
    };

    handleClickTree = (event) => {
      const row = event.target.closest('[data-id]');
      if (!row) {
        return;
      }
      // The class name is not a valid selector
      const [toggler] = row.getElementsByClassName(styles.treeToggler);
      const isArrow = Boolean(toggler && toggler.contains(event.target));
      if (isArrow) {
        // The tree would toggle the folder a second time
        event.stopPropagation();
      } else if (event.detail > 1) { // The second click of a double click on the name
        return;
      }
      const tree = this.treeNode.tree;
      const node = tree.getNodeById(row.getAttribute('data-id'));
      if (node && node.props.type === 'd' && node.id !== NEW_FOLDER_NODE_ID) {
        // Opening the folder replaces the clicked row, so the tree would not select it afterwards.
        // Closing it with the arrow keeps the selection; if that is in the folder, the tree selects
        // the folder instead.
        if (!isArrow || !node.state.open) {
          tree.selectNode(node);
        }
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

    /**
     * @brief Selects a folder in the tree and scrolls to it.
     * @param folder - path relative to the watch directory; empty to select nothing, which stands
     *   for the watch directory itself
     */
    handleSelectFolder = (folder) => {
      const { tree } = this.treeNode;
      const node = folder ? tree.getNodeById(getNodeId(folder)) : null;
      tree.selectNode(node, { autoScroll: false });
      if (node) {
        this.scrollIntoView(node);
      }
    };

    handleClickNewFolder = () => {
      const folder = this.getTargetFolder();
      this.setState({
        naming: { type: 'd', folder, name: '', saving: false, error: '' }
      }, async () => {
        const foldersToOpen = folder ? [...getParentFolders(folder), folder] : [];
        await this.refreshCompletely({ foldersToOpen });
        if (this.isOpen() && this.state.naming) {
          if (this.getNamedNode()) {
            this.scrollToNamedNode();
          } else { // The folder could not be listed
            this.stopNaming();
          }
        }
      });
    };

    handleClickRename = () => {
      const { name, props } = this.treeNode.tree.getSelectedNode();
      this.setState({
        naming: { type: props.type, folder: props.path, name, saving: false, error: '' }
      }, () => this.scrollToNamedNode());
    };

    handleChangeName = () => {
      const { naming } = this.state;
      if (naming.error) {
        this.setState({ naming: { ...naming, error: '' } });
      }
    };

    handleCancelNaming = () => {
      const { naming } = this.state;
      if (this.isOpen() && naming && !naming.saving) {
        this.stopNaming();
      }
    };

    /**
     * @brief Removes the name field, and the row for a new folder.
     */
    stopNaming() {
      const { tree } = this.treeNode;
      const newFolderNode = tree.getNodeById(NEW_FOLDER_NODE_ID);
      this.setState({ naming: null });
      if (newFolderNode) {
        tree.removeNode(newFolderNode);
      }
    }

    /**
     * @brief Finds the tree node of what is being named.
     * @return the tree node, or null if there is none
     */
    getNamedNode() {
      const { folder, name } = this.state.naming;
      const nodeId = name ? getNodeId(path.join(folder, name)) : NEW_FOLDER_NODE_ID;
      return this.treeNode.tree.getNodeById(nodeId);
    }

    scrollToNamedNode() {
      const node = this.getNamedNode();
      if (node) {
        this.scrollIntoView(node);
      }
    }

    // The dialog is rendered in a portal, so the field does not exist yet in `componentDidUpdate()`
    setNameFormEl = (node) => {
      this.nameFormEl = node;
      this.positionNameForm();
    };

    /**
     * @brief Places the name field over the name in the row of what is being named.
     */
    positionNameForm = () => {
      if (!this.nameFormEl || !this.isOpen()) {
        return;
      }
      const node = this.getNamedNode();
      const row = node && this.getRow(node);
      if (!row) {
        this.nameFormEl.style.top = '-100px'; // Out of view. Hiding it would take the focus away.
        return;
      }
      const [nameEl] = row.getElementsByClassName(styles.treeName);
      const layerRect = this.nameFormEl.parentNode.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      const { left } = nameEl.getBoundingClientRect();
      const { right } = row.firstChild.getBoundingClientRect();
      Object.assign(this.nameFormEl.style, {
        top: `${rowRect.top - layerRect.top}px`,
        left: `${left - layerRect.left}px`,
        width: `${right - left}px`,
        height: `${rowRect.height}px`
      });
    };

    /**
     * @brief Creates or renames what is being named, and then shows and selects it.
     * @param newName - the name that was entered
     */
    handleSubmitName = async (newName) => {
      const { naming } = this.state;
      const { type, folder, name } = naming;
      if (newName === name) {
        this.stopNaming();
        return;
      }
      if (/[/\\]/.test(newName)) { // It would be moved to another folder
        this.setState({
          naming: { ...naming, error: i18n._('A name cannot contain a slash or backslash.') }
        });
        return;
      }
      this.setState({ naming: { ...naming, saving: true, error: '' } });

      await this.savePath({
        type,
        oldPath: name && path.join(folder, name),
        newPath: path.join(folder, newName),
        onSaved: () => this.stopNaming(),
        onError: (error) => this.setState({ naming: { ...naming, saving: false, error } })
      });
    };

    handleClickMove = () => {
      const { name, props } = this.treeNode.tree.getSelectedNode();
      this.setState({
        moving: { type: props.type, folder: props.path, name, saving: false, error: '' }
      });
    };

    handleCancelMoving = () => {
      this.setState({ moving: null });
    };

    handleChangeMoveFolder = () => {
      const { moving } = this.state;
      if (moving.error) {
        this.setState({ moving: { ...moving, error: '' } });
      }
    };

    /**
     * @brief Moves the file or folder to another folder, and then shows and selects it there.
     * @param newFolder - path of the folder that was chosen
     */
    handleSubmitMove = async (newFolder) => {
      const { moving } = this.state;
      const { type, folder, name } = moving;
      this.setState({ moving: { ...moving, saving: true, error: '' } });

      await this.savePath({
        type,
        oldPath: path.join(folder, name),
        newPath: path.join(newFolder, name),
        onSaved: () => this.setState({ moving: null }),
        onError: (error) => this.setState({ moving: { ...moving, saving: false, error } })
      });
    };

    handleClickDelete = async () => {
      const { name, props } = this.treeNode.tree.getSelectedNode();
      const deleting = { type: props.type, folder: props.path, name, saving: false, error: '' };

      if (props.type === 'd') {
        try {
          const entries = await this.listFolder(path.join(props.path, name));
          if (entries.length > 0) {
            deleting.error = i18n._('{{name}} is not empty. Move or delete its contents first.', {
              name,
              interpolation: { escapeValue: false }
            });
          }
        } catch (err) { // The server checks it again before it deletes the folder
          log.error('Failed to list a folder of the watch directory:', err);
        }
        const { naming, moving } = this.state;
        if (!this.isOpen() || naming || moving) {
          return;
        }
      }

      this.setState({ deleting });
    };

    handleCancelDeleting = () => {
      this.setState({ deleting: null });
    };

    /**
     * @brief Deletes the file or folder that the user was asked about, and selects the folder it was
     *   in, so that uploads still go to the same folder.
     */
    handleConfirmDelete = async () => {
      const { deleting } = this.state;
      const { type, folder, name } = deleting;
      const deletedPath = path.join(folder, name);
      this.setState({ deleting: { ...deleting, saving: true } });

      try {
        if (type === 'd') {
          await api.watch.deleteFolder({ folder: deletedPath });
        } else {
          await api.watch.deleteFile({ file: deletedPath });
        }
      } catch (res) {
        const error = getErrorMessage(res);
        log.error(`Failed to delete ${JSON.stringify(deletedPath)} from the watch directory: ${error}`);
        if (this.isOpen()) {
          this.setState({ deleting: { ...deleting, error } });
          this.refresh(); // The list may be out of date
        }
        return;
      }

      if (!this.isOpen()) {
        return;
      }
      this.setState({ deleting: null });
      const { tree } = this.treeNode;
      tree.selectNode(folder ? tree.getNodeById(getNodeId(folder)) : null, { autoScroll: false });
      await this.refresh();
    };

    /**
     * @brief Creates a folder, or renames or moves a file or folder, and then shows and selects it.
     * @param options.type - 'd' for a folder
     * @param options.oldPath - the current path; empty for a new folder
     * @param options.newPath - the path to give it
     * @param options.onSaved - called when it has the new path, before the list is loaded again
     * @param options.onError - called with the reason if it could not be saved
     */
    async savePath({ type, oldPath, newPath, onSaved, onError }) {
      // Taken now, because the folders are no longer in the tree if it is loaded again meanwhile
      const openFolders = this.getOpenFolders();

      try {
        if (!oldPath) {
          await api.watch.createFolder({ folder: newPath });
        } else if (type === 'd') {
          await api.watch.renameFolder({ folder: oldPath, to: newPath });
        } else {
          await api.watch.renameFile({ file: oldPath, to: newPath });
        }
      } catch (res) {
        const error = getErrorMessage(res);
        log.error(`Failed to save ${JSON.stringify(newPath)} in the watch directory: ${error}`);
        if (this.isOpen()) {
          onError(error);
          this.refresh(); // The list may be out of date
        }
        return;
      }

      if (!this.isOpen()) {
        return;
      }
      const getNewPath = (filePath) => (oldPath ? getMovedPath(filePath, oldPath, newPath) : filePath);
      onSaved();
      this.setState(({ existing }) => ({
        existing: existing && { ...existing, folder: getNewPath(existing.folder) }
      }));

      const foldersToOpen = [...openFolders.map(getNewPath), ...getParentFolders(newPath)];
      await this.refreshCompletely({ foldersToOpen, pathToSelect: newPath });
    }

    /**
     * @brief Tells whether the dialog is still open. It may be closed while a request is under way.
     * @return true or false
     */
    isOpen() {
      return Boolean(this.treeNode && this.treeNode.tree);
    }

    /**
     * @brief Gives the folder that uploads and new folders go to: the selected folder, or that of the selected file.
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

      if (!this.isOpen()) {
        return;
      }
      this.setState({
        uploading: false,
        uploadProgress: 0,
        existing: existing.length > 0 ? { folder, files: existing } : null,
        failed
      });
      // Show what was uploaded into a closed folder
      const tree = this.treeNode.tree;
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

      // The rows end at the scrollbar, whose width depends on the browser
      const available = this.treeNode.tree.scrollElement.clientWidth;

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
        // The name column gives way if the others need more room for their text
        col.style.minWidth = (i > 0) ? widths[i] + 'px' : 0;
        col.style.width = widths[i] + 'px';
        ++i;

        child = child.nextSibling;
        col = col.nextSibling;
      }

      // The browser may still widen a column to fit its text, so the headers take the actual widths
      const columnWidths = Array.from(row.children, cell => cell.getBoundingClientRect().width);
      elTable.style.tableLayout = 'fixed';
      elTable.style.width = row.getBoundingClientRect().width + 'px';
      columnWidths.forEach((width, column) => {
        tableHeaders[column].style.width = width + 'px';
      });
    };

    render() {
      const { state, actions } = this.props;
      const { selectedNode = null } = state.modal.params;
      const { dragging, uploading, uploadProgress, existing, failed, naming, moving, deleting, refreshing } = this.state;
      const isBusy = uploading || Boolean(naming || moving || deleting);
      const { error = '' } = naming || moving || {};
      const targetFolder = getTargetFolder(selectedNode);
      const canUpload = selectedNode && selectedNode.props.type === 'f';
      const isNamingFile = Boolean(naming) && naming.type !== 'd';
      const targetFolderHint = `${i18n._('Target folder:')} ${targetFolder || i18n._('Watch Directory')}`;
      const initialName = naming ? (naming.name || i18n._('New folder')) : '';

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
                title={targetFolderHint}
                onClick={this.handleClickUpload}
                disabled={isBusy}
              >
                <i aria-hidden="true" className="fa fa-upload" />
                <Space width="4" />
                {i18n._('Upload')}
              </button>
              <button
                type="button"
                className="btn btn-default"
                title={targetFolderHint}
                onClick={this.handleClickNewFolder}
                disabled={isBusy}
              >
                <i aria-hidden="true" className="fa fa-folder-o" />
                <Space width="4" />
                {i18n._('New folder')}
              </button>
              <button
                type="button"
                className="btn btn-default"
                onClick={this.handleClickRename}
                disabled={!selectedNode || isBusy}
              >
                {i18n._('Rename')}
              </button>
              <button
                type="button"
                className="btn btn-default"
                onClick={this.handleClickMove}
                disabled={!selectedNode || isBusy}
              >
                {i18n._('Move to…')}
              </button>
              <button
                type="button"
                className="btn btn-default"
                onClick={this.handleClickDelete}
                disabled={!selectedNode || isBusy}
              >
                {i18n._('Delete')}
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
                onClick={() => this.refresh()}
                disabled={Boolean(moving)}
              >
                <i aria-hidden="true" className={classNames('fa fa-refresh', { 'fa-spin': refreshing })} />
              </button>
            </div>
            <div
              className={classNames(watchDirectoryStyles.panel, {
                [watchDirectoryStyles.panelCovered]: moving
              })}
            >
              <WatchDirectoryBreadcrumb
                folder={targetFolder}
                isSelected={!selectedNode || selectedNode.props.type === 'd'}
                disabled={Boolean(naming || deleting)}
                onSelectFolder={this.handleSelectFolder}
              />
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
                      <th style={{ paddingLeft: 21 }}>{i18n._('Name')}</th>
                      <th>{i18n._('Date modified')}</th>
                      <th>{i18n._('Type')}</th>
                      <th>{i18n._('Size')}</th>
                    </tr>
                  </thead>
                </table>
                <div className={watchDirectoryStyles.tree}>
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
                      if (node && node.id === NEW_FOLDER_NODE_ID) {
                        return false;
                      }
                      if (node && (node === tree.getSelectedNode())) {
                        return false; // Prevent from deselecting the current node
                      }
                      return true;
                    }}
                    onClusterDidChange={this.positionNameForm}
                    onContentDidUpdate={() => {
                      this.fitHeaderColumns();
                      this.positionNameForm();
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
                  {naming && (
                    <div className={watchDirectoryStyles.nameFormLayer}>
                      <div
                        ref={this.setNameFormEl}
                        className={watchDirectoryStyles.nameFormPosition}
                      >
                        <WatchDirectoryNameForm
                          initialName={initialName}
                          selectionLength={isNamingFile ? path.parse(initialName).name.length : initialName.length}
                          saving={naming.saving}
                          invalid={Boolean(naming.error)}
                          onChange={this.handleChangeName}
                          onSubmit={this.handleSubmitName}
                          onCancel={this.handleCancelNaming}
                        />
                      </div>
                    </div>
                  )}
                </div>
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
              {moving && (
                <WatchDirectoryFolderPicker
                  item={moving}
                  initialOpenFolders={this.getOpenFolders()}
                  listFolder={this.listFolder}
                  saving={moving.saving}
                  onChange={this.handleChangeMoveFolder}
                  onSubmit={this.handleSubmitMove}
                  onCancel={this.handleCancelMoving}
                />
              )}
            </div>
            {error && (
              <div role="alert" className={classNames(watchDirectoryStyles.message, watchDirectoryStyles.messageError)}>
                <div className={watchDirectoryStyles.messageText}>{error}</div>
              </div>
            )}
            {deleting && (
              <WatchDirectoryDeletePrompt
                name={deleting.name}
                saving={deleting.saving}
                error={deleting.error}
                onConfirm={this.handleConfirmDelete}
                onDismiss={this.handleCancelDeleting}
              />
            )}
            {existing && (
              <div role="alert" className={classNames(watchDirectoryStyles.message, watchDirectoryStyles.messageWarning)}>
                <div className={watchDirectoryStyles.messageText}>
                  {i18n._('Already in {{folder}}:', {
                    folder: existing.folder || i18n._('Watch Directory'),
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
            <div className={watchDirectoryStyles.note}>
              {i18n._('Changes made by another computer on a network share may not appear until you refresh.')}
            </div>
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
              disabled={!canUpload || Boolean(moving)}
            >
              {i18n._('Load G-code')}
            </button>
          </Modal.Footer>
        </Modal>
      );
    }
}

export default WatchDirectory;
