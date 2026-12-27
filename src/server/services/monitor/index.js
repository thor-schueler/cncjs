import crypto from 'crypto';
import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';
import { pipeline, Readable, Transform } from 'stream';
import debounce from 'lodash/debounce';
import FSMonitor from './FSMonitor';

const monitor = new FSMonitor();

const emitter = new EventEmitter();

// Errors carry a `code` so the API layer can map them to a status without
// matching on message text.
const failure = (code, message) => {
  const err = new Error(message);
  err.code = code;
  return err;
};

/**
 * @brief Resolves a path given relative to the watch directory, such as `parts/bracket/op1.nc`.
 *   The check works on the path only: a symbolic link inside the watch directory is accepted,
 *   because linking in a folder from elsewhere is a deliberate choice of whoever set it up.
 * @param root - the watch directory
 * @param relativePath - path relative to the watch directory, with or without a leading `./`; an
 *   empty path stands for the watch directory itself
 * @return the absolute path, or null if the given path is not valid, is itself absolute, or leads
 *   outside the watch directory
 */
const resolvePathInRoot = (root, relativePath) => {
  if (typeof relativePath !== 'string' || relativePath.includes('\0')) {
    return null;
  }
  // Checked on its own: an absolute path that happens to point into the watch directory would
  // pass the check below.
  if (path.isAbsolute(relativePath)) {
    return null;
  }
  const base = path.resolve(root);
  const resolved = path.resolve(base, relativePath);
  const fromBase = path.relative(base, resolved);
  // `path.relative()` returns an absolute path for another drive on Windows. A file name may
  // itself start with two dots, so only a leading `..` component means outside.
  if (path.isAbsolute(fromBase) || fromBase.split(path.sep)[0] === '..') {
    return null;
  }
  return resolved;
};

// Changes that have not been announced yet
const changedFiles = new Set();

// Writing one file or copying a folder causes many changes in a row, and every client reads the
// folder again when it hears of one. So wait for a short pause, but not forever.
const announceChanges = debounce(() => {
  const files = [...changedFiles];
  changedFiles.clear();
  files.forEach(file => emitter.emit('change', { file }));
}, 300, { maxWait: 2000 });

/**
 * @brief Announces changed files or folders to the clients after a short pause. Every operation in
 *   this file that changes something calls it, because the watcher does not notice changes on a
 *   network share, for example. Where it does, the same path is still announced only once.
 * @param files - absolute paths of what was created, changed or removed
 */
const announceChange = (...files) => {
  files.forEach(file => changedFiles.add(file));
  announceChanges();
};

monitor.on('change', file => announceChange(file));

const start = ({ watchDirectory }) => {
  monitor.watch(watchDirectory);
};

const stop = () => {
  monitor.unwatch();
  announceChanges.cancel();
  changedFiles.clear();
};

const isConfigured = () => Boolean(monitor.root);

/**
 * @brief Tells what kind of entry a stat result describes.
 * @param stats - the result of `fs.stat()`, which follows symbolic links
 * @return 'f' for a file, 'd' for a folder, 'b', 'c', 'p' or 's' for a block device, character
 *   device, FIFO or socket, or '' for anything else
 */
const getEntryType = (stats) => {
  if (stats.isFile()) {
    return 'f';
  }
  if (stats.isDirectory()) {
    return 'd';
  }
  if (stats.isBlockDevice()) {
    return 'b';
  }
  if (stats.isCharacterDevice()) {
    return 'c';
  }
  if (stats.isFIFO()) {
    return 'p';
  }
  if (stats.isSocket()) {
    return 's';
  }
  return '';
};

/**
 * @brief Describes one entry of a folder.
 * @param folder - absolute path of the folder
 * @param name - name of the entry
 * @return a promise of { name, type, size, atime, mtime, ctime }, or of null if the entry cannot
 *   be examined: it was removed after the folder was read, or is a link that leads nowhere
 */
const describeEntry = async (folder, name) => {
  try {
    const stats = await fs.promises.stat(path.join(folder, name));
    return {
      name,
      type: getEntryType(stats),
      size: stats.size,
      atime: stats.atime,
      mtime: stats.mtime,
      ctime: stats.ctime
    };
  } catch (err) {
    return null;
  }
};

/**
 * @brief Lists one folder of the watch directory as it is on disk now. Names starting with a dot
 *   are left out; that includes the temporary file of an upload in progress.
 * @param folder - path relative to the watch directory; an empty path is the watch directory itself
 * @return a promise of the entries, see `describeEntry()`; empty without a watch directory. It
 *   rejects with err.code EINVALIDNAME for a path that is absolute or leads outside the watch
 *   directory, ENOENT for a missing folder and ENOTDIR for a path that is not a folder
 */
const getFiles = async (folder) => {
  if (!monitor.root) {
    return [];
  }

  const target = resolvePathInRoot(monitor.root, folder);
  if (!target) {
    throw failure('EINVALIDNAME', 'Invalid folder path');
  }

  let names;
  try {
    names = await fs.promises.readdir(target);
  } catch (err) {
    throw toPathError(err);
  }

  const entries = await Promise.all(
    names
      .filter(name => !name.startsWith('.'))
      .map(name => describeEntry(target, name))
  );
  return entries.filter(entry => entry !== null);
};

/**
 * @brief Reads a text file from the watch directory or one of its subfolders.
 * @param file - path relative to the watch directory
 * @param callback - called with (err, data); err.code is ENOTCONFIGURED without a watch directory
 *   and EINVALIDNAME for a path that is absolute or leads outside it
 */
const readFile = (file, callback) => {
  const root = monitor.root;

  if (!root) {
    callback(failure('ENOTCONFIGURED', 'Watch directory is not configured'));
    return;
  }

  const target = resolvePathInRoot(root, file);
  if (!target) {
    callback(failure('EINVALIDNAME', 'Invalid file path'));
    return;
  }

  fs.readFile(target, 'utf8', (err, data) => {
    if (err) {
      callback(toFileError(err));
      return;
    }
    callback(null, data);
  });
};

/**
 * @brief Resolves the path of a file to act on. The path is never corrected: dropping a part that
 *   is not acceptable would act on a different file than the caller named.
 * @param root - the watch directory
 * @param file - path relative to the watch directory; it must end with the name of the file
 * @return the absolute path, or null if the path is not valid, see `resolvePathInRoot()`
 */
const resolveFileInRoot = (root, file) => {
  const target = resolvePathInRoot(root, file);
  if (!target) {
    return null;
  }
  const name = file.split(/[/\\]/).pop();
  return ['', '.', '..'].includes(name) ? null : target;
};

/**
 * @brief Resolves the path of a file to create. In addition to `resolveFileInRoot()`, it refuses a
 *   backslash where that is not a separator. A path built on Windows, such as `parts\op1.nc`,
 *   would otherwise become a file of that name in the wrong folder on Linux.
 * @param root - the watch directory
 * @param file - path relative to the watch directory
 * @return the absolute path, or null if the path is not valid
 */
const resolveNewFileInRoot = (root, file) => {
  const target = resolveFileInRoot(root, file);
  return target && path.sep === '/' && file.includes('\\') ? null : target;
};

/**
 * @brief Resolves the path of a folder to act on. It follows the same rules as the path of a file,
 *   except that it may end with a slash. The watch directory itself is refused.
 * @param root - the watch directory
 * @param folder - path relative to the watch directory
 * @param resolve - `resolveFileInRoot` for an existing folder, or `resolveNewFileInRoot`
 * @return the absolute path, or null if the path is not valid
 */
const resolveFolderInRoot = (root, folder, resolve) => {
  return typeof folder === 'string' ? resolve(root, folder.replace(/\/+$/, '')) : null;
};

/**
 * @brief Turns the system error for an unusable path into one that can be shown to the caller.
 * @param err - an error of an operation on an entry of a folder
 * @return an error with code ENOENT if the folder is missing, ENOTDIR if it is not a folder, or
 *   EINVALIDNAME if a name in the path is too long; any other error unchanged
 */
const toPathError = (err) => {
  if (err.code === 'ENOENT') {
    return failure('ENOENT', 'Folder not found');
  }
  if (err.code === 'ENOTDIR') {
    return failure('ENOTDIR', 'Not a folder');
  }
  if (err.code === 'ENAMETOOLONG') {
    return failure('EINVALIDNAME', 'Name is too long');
  }
  return err;
};

/**
 * @brief Does the same as `toPathError()` for an operation on an existing file. A folder on the way
 *   that is missing, or is a file, means there is no such file either.
 * @param err - an error of an operation on the file
 * @return an error with code ENOENT or EINVALIDNAME; any other error unchanged
 */
const toFileError = (err) => {
  return ['ENOENT', 'ENOTDIR'].includes(err.code)
    ? failure('ENOENT', 'File not found')
    : toPathError(err);
};

// Stat a file inside the watch directory, rejecting anything that is not a
// plain file. Shared by rename and delete so both refuse directories the same
// way.
//
// `lstat()` rather than `stat()`: `stat()` follows symbolic links, so a symlink
// pointing at a regular file would satisfy `isFile()` and be accepted — which
// is the wrong answer for an operation meant to act on plain files in this
// directory, and lets a link stand in for a file somewhere else entirely.
const statFileInRoot = (file, callback) => {
  const root = monitor.root;

  if (!root) {
    callback(failure('ENOTCONFIGURED', 'Watch directory is not configured'));
    return;
  }

  const target = resolveFileInRoot(root, file);
  if (!target) {
    callback(failure('EINVALIDNAME', 'Invalid file path'));
    return;
  }

  fs.lstat(target, (err, stats) => {
    if (err) {
      callback(toFileError(err));
      return;
    }
    if (!stats.isFile()) {
      callback(failure('ENOTFILE', 'Not a file'));
      return;
    }
    callback(null, target);
  });
};

// Filesystems that support ordinary reads, writes and deletes but no hard
// links — FAT32 and exFAT removable media, some network mounts — reject
// `link()` outright. A watch directory on a USB stick is an ordinary setup, so
// rename falls back rather than failing on those.
const NO_HARDLINK_SUPPORT = ['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'];

// Claim `toPath` for `fromPath`'s contents without overwriting anything.
//
// `fs.link()` is preferred because it fails with EEXIST *atomically*: a
// stat-then-rename check cannot, since the target may appear in between.
// Where hard links are unsupported, `copyFile()` with COPYFILE_EXCL still
// refuses to overwrite, though the check and the write are no longer one
// operation.
const claimName = (fromPath, toPath, callback) => {
  fs.link(fromPath, toPath, (linkErr) => {
    if (!linkErr) {
      callback(null);
      return;
    }
    if (linkErr.code === 'EEXIST') {
      callback(failure('EEXIST', 'A file or folder of that name already exists'));
      return;
    }
    if (NO_HARDLINK_SUPPORT.indexOf(linkErr.code) < 0) {
      callback(toPathError(linkErr));
      return;
    }
    fs.copyFile(fromPath, toPath, fs.constants.COPYFILE_EXCL, (copyErr) => {
      if (copyErr) {
        callback(copyErr.code === 'EEXIST'
          ? failure('EEXIST', 'A file or folder of that name already exists')
          : toPathError(copyErr));
        return;
      }
      callback(null);
    });
  });
};

// Rename a file within the watch directory, or move it to another folder of it.
// The folder has to exist.
//
// Unlike writing, this must not overwrite: `fs.rename()` would silently
// replace an existing target, destroying a program the caller never named. The
// new name is claimed first (see `claimName`), and the original removed only
// once that has succeeded.
const renameFile = (file, to, callback) => {
  statFileInRoot(file, (err, fromPath) => {
    if (err) {
      callback(err);
      return;
    }

    const toPath = resolveNewFileInRoot(monitor.root, to);
    if (!toPath) {
      callback(failure('EINVALIDNAME', 'Invalid target path'));
      return;
    }
    if (toPath === fromPath) {
      callback(null);
      return;
    }

    claimName(fromPath, toPath, (claimErr) => {
      if (claimErr) {
        callback(claimErr);
        return;
      }
      fs.unlink(fromPath, (unlinkErr) => {
        if (!unlinkErr) {
          announceChange(fromPath, toPath);
          callback(null);
          return;
        }
        // The new name exists but the old one could not be removed. Give the
        // new name back so the directory is left as it was found.
        fs.unlink(toPath, (rollbackErr) => {
          if (rollbackErr) {
            announceChange(toPath);
            // Both removals failed, so both names now refer to the file and
            // the caller must be told rather than shown the original error.
            callback(failure('EPARTIAL',
              `Renamed to ${to} but ${file} could not be removed; both names now exist`));
            return;
          }
          callback(unlinkErr);
        });
      });
    });
  });
};

/**
 * @brief Finds an existing folder that is to be moved or deleted.
 * @param folder - path relative to the watch directory
 * @return a promise of the absolute path. It rejects with err.code ENOTCONFIGURED, EINVALIDNAME,
 *   ENOENT for a missing folder, or ENOTDIR for a file or a symbolic link: a link stands for a
 *   folder that was set up somewhere else
 */
const findFolder = async (folder) => {
  if (!monitor.root) {
    throw failure('ENOTCONFIGURED', 'Watch directory is not configured');
  }
  const target = resolveFolderInRoot(monitor.root, folder, resolveFileInRoot);
  if (!target) {
    throw failure('EINVALIDNAME', 'Invalid folder path');
  }

  let stats;
  try {
    stats = await fs.promises.lstat(target);
  } catch (err) {
    throw err.code === 'ENOTDIR' ? failure('ENOENT', 'Folder not found') : toPathError(err);
  }
  if (stats.isSymbolicLink()) {
    throw failure('ENOTDIR', 'A link cannot be moved or deleted');
  }
  if (!stats.isDirectory()) {
    throw failure('ENOTDIR', 'Not a folder');
  }
  return target;
};

/**
 * @brief Creates a folder in the watch directory.
 * @param folder - path relative to the watch directory
 * @param options.createFolders - whether to create the folders above it that are missing
 * @return a promise that rejects with err.code ENOTCONFIGURED, EINVALIDNAME, EEXIST for a name that
 *   is taken, or ENOENT or ENOTDIR for a folder above it that is missing or not a folder
 */
const createFolder = async (folder, { createFolders = false } = {}) => {
  if (!monitor.root) {
    throw failure('ENOTCONFIGURED', 'Watch directory is not configured');
  }
  const target = resolveFolderInRoot(monitor.root, folder, resolveNewFileInRoot);
  if (!target) {
    throw failure('EINVALIDNAME', 'Invalid folder path');
  }

  if (createFolders) {
    try {
      const firstCreatedFolder = await fs.promises.mkdir(path.dirname(target), { recursive: true });
      if (firstCreatedFolder) {
        announceChange(firstCreatedFolder);
      }
    } catch (err) {
      // EEXIST: the name of a folder above is taken by a file
      throw err.code === 'EEXIST' ? failure('ENOTDIR', 'Not a folder') : toPathError(err);
    }
  }
  try {
    await fs.promises.mkdir(target);
  } catch (err) {
    throw err.code === 'EEXIST'
      ? failure('EEXIST', 'A file or folder of that name already exists')
      : toPathError(err);
  }
  announceChange(target);
};

/**
 * @brief Renames a folder of the watch directory, or moves it with everything in it to another
 *   folder, which has to exist. A name that is taken is refused; folders are not merged.
 *
 *   The name is checked first because `fs.rename()` replaces an empty folder. Should one be created
 *   right after the check, replacing it loses nothing, and the system refuses to replace anything
 *   else.
 * @param folder - path relative to the watch directory
 * @param to - the new path, relative to the watch directory
 * @return a promise that rejects like `findFolder()`, or with err.code EEXIST for a name that is
 *   taken, EINVALIDNAME for a move into the folder itself, ENOENT or ENOTDIR for a target folder
 *   that is missing or not a folder, or EXDEV for a move to another file system through a link
 */
const renameFolder = async (folder, to) => {
  const fromPath = await findFolder(folder);
  const toPath = resolveFolderInRoot(monitor.root, to, resolveNewFileInRoot);
  if (!toPath) {
    throw failure('EINVALIDNAME', 'Invalid target path');
  }
  if (toPath === fromPath) {
    return;
  }
  if (toPath.startsWith(fromPath + path.sep)) {
    throw failure('EINVALIDNAME', 'A folder cannot be moved into itself');
  }

  let isTaken = true;
  try {
    await fs.promises.lstat(toPath);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      throw toPathError(err);
    }
    isTaken = false;
  }
  if (isTaken) {
    throw failure('EEXIST', 'A file or folder of that name already exists');
  }

  try {
    await fs.promises.rename(fromPath, toPath);
  } catch (err) {
    switch (err.code) {
    case 'EEXIST':
    case 'ENOTEMPTY':
      throw failure('EEXIST', 'A file or folder of that name already exists');
    case 'EINVAL': // the target leads back into the folder through a link
      throw failure('EINVALIDNAME', 'A folder cannot be moved into itself');
    case 'EXDEV':
      throw failure('EXDEV', 'A folder cannot be moved to another drive');
    default:
      throw toPathError(err);
    }
  }
  announceChange(fromPath, toPath);
};

/**
 * @brief Deletes an empty folder of the watch directory. `fs.rmdir()` itself refuses a folder that
 *   is not empty, so nothing that appears in the meantime can be lost. Do not add `recursive`.
 * @param folder - path relative to the watch directory
 * @return a promise that rejects like `findFolder()`, or with err.code ENOTEMPTY. The message then
 *   names hidden files if there is nothing else, because the folder looks empty in a listing
 */
const deleteFolder = async (folder) => {
  const target = await findFolder(folder);

  try {
    await fs.promises.rmdir(target);
  } catch (err) {
    if (!['ENOTEMPTY', 'EEXIST'].includes(err.code)) {
      throw toPathError(err);
    }
    const names = await fs.promises.readdir(target);
    const isLookingEmpty = names.length > 0 && names.every(name => name.startsWith('.'));
    const more = names.length > 3 ? ', ...' : '';
    throw failure('ENOTEMPTY', isLookingEmpty
      ? `Folder contains hidden files: ${names.slice(0, 3).join(', ')}${more}`
      : 'Folder is not empty');
  }
  announceChange(target);
};

// Delete a file within the watch directory. Files only — a directory is
// refused rather than removed.
const deleteFile = (file, callback) => {
  statFileInRoot(file, (err, target) => {
    if (err) {
      callback(err);
      return;
    }
    fs.unlink(target, (unlinkErr) => {
      if (unlinkErr) {
        callback(unlinkErr);
        return;
      }
      announceChange(target);
      callback(null);
    });
  });
};

// Fail the stream once more than `maxFileSize` bytes have passed through.
// Counting here rather than trusting Content-Length means a body that lies
// about its length, or sends none at all, is still bounded.
const createLimitStream = (maxFileSize) => {
  let size = 0;

  return new Transform({
    transform(chunk, encoding, callback) {
      size += chunk.length;

      if (size > maxFileSize) {
        const err = new Error('Payload too large');
        err.code = 'ETOOLARGE';
        callback(err);
        return;
      }

      callback(null, chunk);
    }
  });
};

/**
 * @brief Checks that a file can be written before any of its data is read.
 * @param file - path relative to the watch directory
 * @param options.overwrite - whether an existing file may be replaced
 * @param options.createFolders - whether to create the folders of the path that are missing
 * @param callback - called with (err, target), where target is the absolute path to write to
 */
const prepareTarget = (file, { overwrite, createFolders }, callback) => {
  if (!monitor.root) {
    callback(failure('ENOTCONFIGURED', 'Watch directory is not configured'));
    return;
  }

  const target = resolveNewFileInRoot(monitor.root, file);
  if (!target) {
    callback(failure('EINVALIDNAME', 'Invalid file path'));
    return;
  }

  const checkExisting = () => {
    fs.lstat(target, (err, stats) => {
      // A missing file is what a new one needs. A missing folder shows when the file is opened.
      if (err) {
        callback(err.code === 'ENOENT' ? null : toPathError(err), target);
        return;
      }
      if (stats.isDirectory()) {
        callback(failure('EEXIST', 'A folder of that name already exists'));
        return;
      }
      if (!overwrite) {
        callback(failure('EEXIST', 'A file or folder of that name already exists'));
        return;
      }
      callback(null, target);
    });
  };

  if (!createFolders) {
    checkExisting();
    return;
  }
  fs.mkdir(path.dirname(target), { recursive: true }, (err, firstCreatedFolder) => {
    if (err) {
      // EEXIST: the folder's own name is taken by a file
      callback(err.code === 'EEXIST' ? failure('ENOTDIR', 'Not a folder') : toPathError(err));
      return;
    }
    // The folders stay even if the upload fails later.
    if (firstCreatedFolder) {
      announceChange(firstCreatedFolder);
    }
    checkExisting();
  });
};

/**
 * @brief Streams a readable (e.g. a request body) into the watch directory without holding the
 *   whole file in memory. It writes to a temporary file in the same folder first and puts that in
 *   place on completion, so a partly written file never appears under its final name.
 *
 *   `pipeline()` owns the lifecycle: it propagates errors in either direction, applies
 *   backpressure, destroys every participating stream when one fails, and reports a client that
 *   disconnects mid-upload as a premature close. The temporary file is removed on any of those.
 *   Folders created for the file stay.
 *
 *   The temporary name is random and claimed exclusively (`wx`). A name built from the pid and the
 *   clock can be prepared in advance by anything that can write into the watch directory: a
 *   symbolic link at that path would send the upload outside. A path that already exists is
 *   refused instead, and left alone. It does not contain the file's own name, which may already be
 *   as long as the file system allows.
 * @param file - path relative to the watch directory
 * @param readable - the stream to read from
 * @param options.maxFileSize - size in bytes above which the file is refused
 * @param options.overwrite - whether an existing file is replaced; if not, it is left alone even
 *   when it appears during the upload
 * @param options.createFolders - whether to create the folders of the path that are missing
 * @param callback - called with an error, or null when the file is in place. err.code is
 *   ENOTCONFIGURED, EINVALIDNAME, ENOENT or ENOTDIR for a folder that is missing or not a folder,
 *   EEXIST for a name that is taken, or ETOOLARGE
 */
const writeStream = (
  file,
  readable,
  { maxFileSize = Infinity, overwrite = true, createFolders = false },
  callback
) => {
  prepareTarget(file, { overwrite, createFolders }, (prepareErr, target) => {
    if (prepareErr) {
      callback(prepareErr);
      return;
    }

    const temp = path.join(path.dirname(target), `.${crypto.randomBytes(16).toString('hex')}.tmp`);
    // Reports the outcome once the temporary file is gone.
    const finish = (err) => {
      fs.unlink(temp, () => {
        callback(err);
      });
    };

    fs.open(temp, 'wx', (openErr, fd) => {
      if (openErr) {
        callback(toPathError(openErr));
        return;
      }

      pipeline(
        readable,
        createLimitStream(maxFileSize),
        fs.createWriteStream(temp, { fd }),
        (err) => {
          if (err) {
            finish(err);
            return;
          }
          if (!overwrite) {
            claimName(temp, target, (claimErr) => {
              if (!claimErr) {
                announceChange(target);
              }
              finish(claimErr);
            });
            return;
          }
          fs.rename(temp, target, (renameErr) => {
            if (renameErr) {
              // The folder may have been moved during the upload.
              finish(toPathError(renameErr));
              return;
            }
            announceChange(target);
            callback(null);
          });
        }
      );
    });
  });
};

/**
 * @brief Writes a text file into the watch directory. The data goes through the same temporary
 *   file as an upload: writing straight to the file would follow a symbolic link, or change the
 *   other names of a hard link, outside the watch directory.
 * @param file - path relative to the watch directory
 * @param data - the text to write
 * @param options.overwrite - see `writeStream()`
 * @param options.createFolders - see `writeStream()`
 * @param callback - see `writeStream()`
 */
const writeFile = (file, data, { overwrite, createFolders }, callback) => {
  writeStream(file, Readable.from([data]), { overwrite, createFolders }, callback);
};

const on = (...args) => {
  emitter.on(...args);
};

const removeListener = (...args) => {
  emitter.removeListener(...args);
};

export default {
  start,
  stop,
  isConfigured,
  getFiles,
  readFile,
  writeFile,
  writeStream,
  renameFile,
  deleteFile,
  createFolder,
  renameFolder,
  deleteFolder,
  on,
  removeListener
};
