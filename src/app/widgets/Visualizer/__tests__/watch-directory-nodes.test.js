/* eslint-env jest */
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
} from '../watch-directory-nodes';

const file = (name) => ({ name, type: 'f', size: 1 });
const folder = (name) => ({ name, type: 'd', size: 4096 });

describe('getNodeId', () => {
  test.each(['0.25" pocket.nc', 'a\\b.nc', 'line\nbreak.nc', 'part [v2]/Größe.nc'])('is safe in a quoted selector for %p', (filePath) => {
    expect(getNodeId(filePath)).not.toMatch(/["\\\n]/);
    expect(decodeURIComponent(getNodeId(filePath))).toBe(filePath);
  });

  test('differs for paths that differ only in special characters', () => {
    const ids = ['a b', 'a%20b', 'a+b', 'a/b', 'a%2Fb'].map(getNodeId);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('toTreeNode', () => {
  test('converts a file and a folder', () => {
    expect(toTreeNode('job/s1', file('op1.nc'))).toEqual({
      id: getNodeId('job/s1/op1.nc'),
      name: 'op1.nc',
      props: { type: 'f', size: 1, path: 'job/s1' },
      loadOnDemand: false
    });
    expect(toTreeNode('', folder('job'))).toMatchObject({ id: 'job', props: { path: '' }, loadOnDemand: true });
  });

  test('keeps the path of the node', () => {
    expect(getNodePath(toTreeNode('job [v2]', file(' op "1".nc')))).toBe('job [v2]/ op "1".nc');
    expect(getNodePath(toTreeNode('', file('op1.nc')))).toBe('op1.nc');
  });
});

describe('getTargetFolder', () => {
  test('is the selected folder, or the folder of the selected file', () => {
    expect(getTargetFolder(null)).toBe('');
    expect(getTargetFolder(toTreeNode('job', folder('s1')))).toBe('job/s1');
    expect(getTargetFolder(toTreeNode('job/s1', file('op1.nc')))).toBe('job/s1');
    expect(getTargetFolder(toTreeNode('', file('top.nc')))).toBe('');
  });
});

describe('loadTreeNodes', () => {
  const listing = {
    '': [folder('done'), folder('job'), file('top.nc')],
    'job': [folder('s1'), folder('s2'), file('a.nc')],
    'job/s1': [file('op1.nc')],
    'job/s2': [file('op2.nc')],
    'done': [],
  };
  const listFolder = jest.fn((path) => (listing[path]
    ? Promise.resolve(listing[path])
    : Promise.reject(new Error('Folder not found'))));
  // The tree as paths, with the contents of an open folder nested below it
  const outline = (nodes) => nodes.map(node => (node.children
    ? { [getNodePath(node)]: outline(node.children) }
    : getNodePath(node)));
  const open = (...paths) => new Set(paths.map(getNodeId));

  beforeEach(() => listFolder.mockClear());

  test('lists only the watch directory when no folder is open', async () => {
    expect(outline(await loadTreeNodes('', open(), listFolder))).toEqual(['done', 'job', 'top.nc']);
    expect(listFolder.mock.calls).toEqual([['']]);
  });

  test('includes the contents of open folders at every level, in order', async () => {
    const nodes = await loadTreeNodes('', open('job', 'job/s1', 'done'), listFolder);
    expect(outline(nodes)).toEqual([
      { done: [] },
      { job: [{ 'job/s1': ['job/s1/op1.nc'] }, 'job/s2', 'job/a.nc'] },
      'top.nc'
    ]);
    expect(listFolder).toHaveBeenCalledTimes(4);
  });

  test('does not list an open folder whose parent is closed or gone', async () => {
    await loadTreeNodes('', open('job/s1', 'gone', 'gone/s1'), listFolder);
    expect(listFolder.mock.calls).toEqual([['']]);
  });

  test('leaves an open folder closed that cannot be listed', async () => {
    const vanished = (path) => (path === 'job' ? Promise.reject(new Error('Folder not found')) : listFolder(path));
    const nodes = await loadTreeNodes('', open('job', 'done'), vanished);
    expect(outline(nodes)).toEqual([{ done: [] }, 'job', 'top.nc']);
    expect(nodes[1].loadOnDemand).toBe(true);
  });

  test('rejects when the watch directory itself cannot be listed', async () => {
    await expect(loadTreeNodes('missing', open(), listFolder)).rejects.toThrow('Folder not found');
  });
});

describe('getParentFolders', () => {
  test('gives the folders above a path, outermost first', () => {
    expect(getParentFolders('a/b/op1.nc')).toEqual(['a', 'a/b']);
    expect(getParentFolders('op1.nc')).toEqual([]);
  });
});

describe('getMovedPath', () => {
  test('changes the path itself and everything in it', () => {
    expect(getMovedPath('a/b', 'a/b', 'a/c')).toBe('a/c');
    expect(getMovedPath('a/b/s1/op1.nc', 'a/b', 'c')).toBe('c/s1/op1.nc');
  });

  test('leaves other paths alone, also those that start the same', () => {
    expect(getMovedPath('a/b2/op1.nc', 'a/b', 'a/c')).toBe('a/b2/op1.nc');
    expect(getMovedPath('a', 'a/b', 'a/c')).toBe('a');
    expect(getMovedPath('', 'a', 'b')).toBe('');
  });
});

describe('addNewFolderNode', () => {
  const folderB = {
    ...toTreeNode('a', folder('b')),
    children: [toTreeNode('a/b', file('op1.nc'))]
  };
  const folderA = {
    ...toTreeNode('', folder('a')),
    children: [folderB, toTreeNode('a', folder('b2'))]
  };
  const nodes = [folderA, toTreeNode('', file('top.nc'))];
  const names = (list) => list.map(({ name, children }) => (children ? [name, names(children)] : name));

  test('adds the row as the first one of the folder', () => {
    expect(names(addNewFolderNode(nodes, ''))).toEqual(['', ['a', [['b', ['op1.nc']], 'b2']], 'top.nc']);
    expect(names(addNewFolderNode(nodes, 'a/b'))).toEqual([['a', [['b', ['', 'op1.nc']], 'b2']], 'top.nc']);
    expect(names(addNewFolderNode(nodes, 'a/b2'))).toEqual([['a', [['b', ['op1.nc']], ['b2', ['']]]], 'top.nc']);
  });

  test('leaves the nodes alone if the folder is missing', () => {
    expect(addNewFolderNode(nodes, 'a/c')).toEqual(nodes);
  });

  test('uses an id that no path can have', () => {
    expect(getNodeId('/')).not.toBe(NEW_FOLDER_NODE_ID);
  });
});
