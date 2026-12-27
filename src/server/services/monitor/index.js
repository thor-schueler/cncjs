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

monitor.on('change', (file) => {
  changedFiles.add(file);
  announceChanges();
});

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
    if (err.code === 'ENOENT') {
      throw failure('ENOENT', 'Folder not found');
    }
    if (err.code === 'ENOTDIR') {
      throw failure('ENOTDIR', 'Not a folder');
    }
    throw err;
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

  fs.readFile(target, 'utf8', callback);
};

// Resolve a name to a path inside the watch directory, or null if it does not
// name a file directly inside it.
//
// `writeFile()` strips directory components with `path.basename()`, which is
// right when creating a file: the caller gets the file they asked for, in the
// only directory this service writes to. Renaming and deleting must refuse
// instead, because the same silent correction would act on a *different*
// existing file than the caller named — `../../program.nc` becoming
// `program.nc` deletes the wrong file rather than failing.
const resolveInRoot = (root, name) => {
  if (!name || typeof name !== 'string' || name !== path.basename(name)) {
    return null;
  }
  const base = path.resolve(root);
  const resolved = path.resolve(base, name);
  if (path.dirname(resolved) !== base) {
    return null;
  }
  return resolved;
};

// Stat a name inside the watch directory, rejecting anything that is not a
// plain file. Shared by rename and delete so both refuse directories the same
// way.
//
// `lstat()` rather than `stat()`: `stat()` follows symbolic links, so a symlink
// pointing at a regular file would satisfy `isFile()` and be accepted — which
// is the wrong answer for an operation meant to act on plain files in this
// directory, and lets a link stand in for a file somewhere else entirely.
const statFileInRoot = (name, callback) => {
  const root = monitor.root;

  if (!root) {
    callback(failure('ENOTCONFIGURED', 'Watch directory is not configured'));
    return;
  }

  const target = resolveInRoot(root, name);
  if (!target) {
    callback(failure('EINVALIDNAME', 'Invalid file name'));
    return;
  }

  fs.lstat(target, (err, stats) => {
    if (err) {
      callback(err.code === 'ENOENT' ? failure('ENOENT', 'File not found') : err);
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
      callback(failure('EEXIST', 'Target file already exists'));
      return;
    }
    if (NO_HARDLINK_SUPPORT.indexOf(linkErr.code) < 0) {
      callback(linkErr);
      return;
    }
    fs.copyFile(fromPath, toPath, fs.constants.COPYFILE_EXCL, (copyErr) => {
      if (copyErr) {
        callback(copyErr.code === 'EEXIST'
          ? failure('EEXIST', 'Target file already exists')
          : copyErr);
        return;
      }
      callback(null);
    });
  });
};

// Rename a file within the watch directory.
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

    const toPath = resolveInRoot(monitor.root, to);
    if (!toPath) {
      callback(failure('EINVALIDNAME', 'Invalid file name'));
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
          callback(null);
          return;
        }
        // The new name exists but the old one could not be removed. Give the
        // new name back so the directory is left as it was found.
        fs.unlink(toPath, (rollbackErr) => {
          if (rollbackErr) {
            // Both removals failed, so both names now refer to the file and
            // the caller must be told rather than shown the original error.
            callback(failure('EPARTIAL',
              `Renamed to ${path.basename(toPath)} but ${path.basename(fromPath)} could not be removed; both names now exist`));
            return;
          }
          callback(unlinkErr);
        });
      });
    });
  });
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
      callback(unlinkErr || null);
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

// Stream a readable (e.g. a request body) into the watch directory without
// holding the whole file in memory. Writes to a temporary name first and
// renames into place on completion, so a partially written file never appears
// under its final name inside the watched directory.
//
// `pipeline()` owns the lifecycle: it propagates errors in either direction,
// applies backpressure, destroys every participating stream when one fails,
// and reports a client that disconnects mid-upload as a premature close. The
// temporary file is removed on any of those, so a failed or abandoned upload
// leaves nothing behind.
//
// The temporary name is random and claimed exclusively (`wx`). A name built from
// the pid and the clock can be prepared in advance by anything that can write
// into the watch directory: a symbolic link at that path would send the upload
// outside. A path that already exists is refused instead, and left alone.
const writeStream = (file, readable, { maxFileSize = Infinity } = {}, callback) => {
  const root = monitor.root;

  if (!root) {
    callback(new Error('Watch directory is not configured'));
    return;
  }

  // Strip any directory components to prevent writing outside of the watched directory
  const filename = path.basename(file);
  const target = path.join(root, filename);
  const temp = path.join(root, `.${filename}.${crypto.randomBytes(16).toString('hex')}.tmp`);

  fs.open(temp, 'wx', (openErr, fd) => {
    if (openErr) {
      callback(openErr);
      return;
    }

    pipeline(
      readable,
      createLimitStream(maxFileSize),
      fs.createWriteStream(temp, { fd }),
      (err) => {
        if (err) {
          fs.unlink(temp, () => {
            callback(err);
          });
          return;
        }

        fs.rename(temp, target, (renameErr) => {
          if (renameErr) {
            fs.unlink(temp, () => {
              callback(renameErr);
            });
            return;
          }

          callback(null);
        });
      }
    );
  });
};

/**
 * @brief Writes a text file into the watch directory, replacing a file of the same name. The data
 *   goes through the same temporary file as an upload: writing straight to the file would follow
 *   a symbolic link, or change the other names of a hard link, outside the watch directory.
 * @param file - file name; directory components are stripped
 * @param data - the text to write
 * @param callback - called with an error, or null when the file is in place
 */
const writeFile = (file, data, callback) => {
  writeStream(file, Readable.from([data]), {}, callback);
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
  on,
  removeListener
};
