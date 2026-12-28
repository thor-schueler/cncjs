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
