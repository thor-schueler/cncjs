import path from 'path';

/**
 * @brief Gives the tree node id of a file or folder. The tree component puts the id into a CSS
 *   selector without escaping it, so a name such as `0.25" pocket.nc` would break the selector.
 * @param filePath - path relative to the watch directory
 * @return the id, which contains neither quotes nor backslashes
 */
export const getNodeId = (filePath) => encodeURIComponent(filePath);

/**
 * @brief Gives the path of a tree node.
 * @param node - the tree node
 * @return the path relative to the watch directory
 */
export const getNodePath = (node) => path.join(node.props.path, node.name);

/**
 * @brief Gives the folder that an upload goes to.
 * @param node - the selected tree node, or null
 * @return the path of the selected folder, or of the folder of the selected file, relative to the
 *   watch directory; empty for the watch directory itself
 */
export const getTargetFolder = (node) => {
  if (!node) {
    return '';
  }
  return node.props.type === 'd' ? getNodePath(node) : node.props.path;
};

// Node id of the row for a folder that is not created yet. No path has this id, because
// `getNodeId()` encodes slashes.
export const NEW_FOLDER_NODE_ID = '/';

/**
 * @brief Adds the row for a folder that is not created yet, as the first one of its folder.
 * @param nodes - the tree nodes
 * @param folder - path of the folder it is to be created in; empty for the watch directory itself
 * @return new tree nodes; without the row if the folder is not among them
 */
export const addNewFolderNode = (nodes, folder) => {
  const newFolderNode = { id: NEW_FOLDER_NODE_ID, name: '', props: { type: 'd', path: folder } };
  if (!folder) {
    return [newFolderNode, ...nodes];
  }
  return nodes.map((node) => {
    const nodePath = getNodePath(node);
    if (nodePath === folder) {
      return { ...node, children: [newFolderNode, ...(node.children || [])] };
    }
    return folder.startsWith(`${nodePath}/`) && node.children
      ? { ...node, children: addNewFolderNode(node.children, folder) }
      : node;
  });
};

/**
 * @brief Gives the folders that a file or folder is in.
 * @param filePath - path relative to the watch directory
 * @return the paths of these folders, outermost first, without the watch directory itself
 */
export const getParentFolders = (filePath) => {
  const names = filePath.split('/').slice(0, -1);
  return names.map((name, index) => names.slice(0, index + 1).join('/'));
};

/**
 * @brief Gives the path that a file or folder has after a folder or the file itself was moved.
 * @param filePath - path relative to the watch directory
 * @param from - the path of what was moved
 * @param to - its new path
 * @return the new path; the same path if it is not affected
 */
export const getMovedPath = (filePath, from, to) => {
  const isAffected = filePath === from || filePath.startsWith(`${from}/`);
  return isAffected ? to + filePath.slice(from.length) : filePath;
};

/**
 * @brief Converts an entry of a folder listing to a tree node.
 * @param folder - path of the folder relative to the watch directory
 * @param entry - the entry as listed by the server: name, type, size and times
 * @return the tree node; the contents of a folder are loaded when it is opened
 */
export const toTreeNode = (folder, { name, ...props }) => ({
  id: getNodeId(path.join(folder, name)),
  name,
  props: { ...props, path: folder },
  loadOnDemand: props.type === 'd'
});

/**
 * @brief Loads the tree nodes of a folder, and with them the contents of the folders that are open.
 * @param folder - path relative to the watch directory; an empty path is the watch directory itself
 * @param openNodeIds - Set of the node ids of the open folders
 * @param listFolder - function that takes a path and returns a promise of its entries
 * @return a promise of the tree nodes. It rejects if the folder itself cannot be listed; an open
 *   folder in it that cannot be listed, for example because it was just removed, is left closed
 */
export const loadTreeNodes = async (folder, openNodeIds, listFolder) => {
  const entries = await listFolder(folder);

  return Promise.all(entries.map(async (entry) => {
    const node = toTreeNode(folder, entry);
    if (!node.loadOnDemand || !openNodeIds.has(node.id)) {
      return node;
    }
    try {
      return { ...node, children: await loadTreeNodes(getNodePath(node), openNodeIds, listFolder) };
    } catch (err) {
      return node;
    }
  }));
};
