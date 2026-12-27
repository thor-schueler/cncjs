import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';
import logger from '../../lib/logger';

const log = logger('service:monitor');

/**
 * @brief Tells whether the operating system itself can watch a folder with all its subfolders.
 *
 *   DO NOT use `fs.watch()` with `recursive: true` where this returns false, even though it works
 *   at first sight and would replace most of this file. Linux has no recursive watch, so Node.js
 *   emulates it in JavaScript (lib/internal/fs/recursive_watch.js). When a folder appears that
 *   cannot be watched, the emulation throws from inside its own event callback:
 *
 *   - EACCES for a folder cncjs may not read, such as `lost+found` on a USB stick
 *   - ENOSPC when the system runs out of inotify watches
 *
 *   No `try`/`catch` or `error` listener here can catch that. It ends the cncjs process, possibly
 *   in the middle of a job. Seen with Node.js 24.24.0. To check another version, run as a user
 *   other than root:
 *
 *     fs.watch(folder, { recursive: true }).on('error', () => {});
 *     setTimeout(() => fs.mkdirSync(`${folder}/locked`, { mode: 0 }), 100);
 *
 * @return true on Windows and macOS
 */
const hasNativeRecursiveWatch = () => ['darwin', 'win32'].includes(process.platform);

/**
 * @brief Tells whether a path has a component that starts with a dot. These are not listed, so
 *   their changes are of no interest; this includes the temporary file of an upload in progress.
 * @param relativePath - path relative to the watched folder
 * @return true if any component is hidden
 */
const isHiddenPath = (relativePath) => {
  return relativePath.split(path.sep).some(name => name.startsWith('.'));
};

/**
 * @brief Examines a path that may be gone or out of reach by now.
 * @param stat - `fs.promises.stat` to follow a symbolic link, or `fs.promises.lstat` not to
 * @param target - absolute path
 * @return a promise of the `fs.Stats`, or of null if the path cannot be examined
 */
const getStats = async (stat, target) => {
  try {
    return await stat(target);
  } catch (err) {
    return null;
  }
};

/**
 * Announces changes in a folder and its subfolders with a `change` event that carries the absolute
 * path of what changed. A new folder is announced by itself: what it contains by then may not be
 * announced separately, so a listener reads the folder rather than collecting the paths.
 */
class FSMonitor extends EventEmitter {
    root = '';

    // The open watcher of each watched folder, by absolute path
    watchers = new Map();

    /**
     * @brief Starts watching a folder and its subfolders, in place of the one watched before.
     * @param root - the folder to watch
     */
    watch(root) {
      this.unwatch();
      this.root = root;

      if (hasNativeRecursiveWatch()) {
        this.openWatcher(root, { recursive: true });
      } else {
        // One watcher per folder on purpose: a recursive one can crash the server here, see
        // hasNativeRecursiveWatch().
        this.watchFolderTree(root);
      }
    }

    /**
     * @brief Stops watching. The root stays set, because files can still be listed and read.
     */
    unwatch() {
      this.watchers.forEach(watcher => watcher.close());
      this.watchers.clear();
    }

    /**
     * @brief Opens a watcher. A folder that cannot be watched is logged and left out: it can still
     *   be listed, only without announcing its changes.
     * @param folder - absolute path of the folder
     * @param options.recursive - whether to include all subfolders; needs hasNativeRecursiveWatch()
     * @return the watcher, or null if the folder cannot be watched
     */
    openWatcher(folder, { recursive = false } = {}) {
      let watcher;
      try {
        watcher = fs.watch(folder, { recursive }, (eventType, name) => {
          this.handleEvent(folder, eventType, name);
        });
      } catch (err) {
        this.logWatchError(folder, err);
        return null;
      }

      watcher.on('error', (err) => {
        this.logWatchError(folder, err);
        watcher.close();
        if (this.watchers.get(folder) === watcher) {
          this.watchers.delete(folder);
        }
      });
      this.watchers.set(folder, watcher);
      return watcher;
    }

    /**
     * @brief Logs why a folder is not watched. A folder that is gone again is not worth a warning.
     * @param folder - absolute path of the folder
     * @param err - the error
     */
    logWatchError(folder, err) {
      if (err.code === 'ENOENT') {
        return;
      }
      log.warn(`Changes in ${JSON.stringify(folder)} are not announced: ${err.message}`);
    }

    /**
     * @brief Watches a folder and each of its subfolders with a watcher of its own.
     * @param folder - absolute path of the folder
     */
    async watchFolderTree(folder) {
      if (this.watchers.has(folder)) {
        return;
      }
      const watcher = this.openWatcher(folder);
      if (!watcher) {
        return;
      }

      let entries;
      try {
        entries = await fs.promises.readdir(folder, { withFileTypes: true });
      } catch (err) {
        this.logWatchError(folder, err);
        return;
      }
      // The folder may have been moved, removed or replaced while it was read.
      if (this.watchers.get(folder) !== watcher) {
        return;
      }
      entries
        .filter(entry => !isHiddenPath(entry.name))
        .forEach(entry => this.watchEntry(folder, entry.name, entry));
    }

    /**
     * @brief Watches an entry of a watched folder if it is a folder itself. A symbolic link to a
     *   folder is watched without its subfolders, so links cannot form an endless loop.
     * @param folder - absolute path of the watched folder
     * @param name - name of the entry
     * @param entry - its `fs.Dirent`, or its `fs.Stats` from `lstat()`
     */
    async watchEntry(folder, name, entry) {
      const target = path.join(folder, name);

      if (entry.isDirectory()) {
        this.watchFolderTree(target);
        return;
      }
      if (!entry.isSymbolicLink()) {
        return;
      }
      const stats = await getStats(fs.promises.stat, target);
      if (stats && stats.isDirectory() && this.watchers.has(folder) && !this.watchers.has(target)) {
        this.openWatcher(target);
      }
    }

    /**
     * @brief Closes the watchers of a folder and all its subfolders.
     * @param folder - absolute path of the folder
     */
    unwatchFolderTree(folder) {
      this.watchers.forEach((watcher, watchedFolder) => {
        if (watchedFolder === folder || watchedFolder.startsWith(folder + path.sep)) {
          watcher.close();
          this.watchers.delete(watchedFolder);
        }
      });
    }

    /**
     * @brief Announces a change and keeps the watchers in step with the folders.
     * @param folder - absolute path of the watched folder
     * @param eventType - 'rename' when an entry appeared or disappeared, 'change' when it changed
     * @param name - path of the entry relative to the folder, or null if the system did not tell
     */
    async handleEvent(folder, eventType, name) {
      if (name === null) {
        this.emit('change', folder);
        return;
      }
      if (isHiddenPath(name)) {
        return;
      }

      const target = path.join(folder, name);
      if (eventType !== 'rename' || hasNativeRecursiveWatch()) {
        this.emit('change', target);
        return;
      }

      // Linux reports a removed folder to its own watcher too, under the folder's own name. That
      // looks like an entry of that name inside it, which would announce a path that never existed.
      if (name === path.basename(folder) && !await getStats(fs.promises.lstat, folder)) {
        this.unwatchFolderTree(folder);
        this.emit('change', folder);
        return;
      }
      this.emit('change', target);

      // A folder may have been replaced by another one of the same name, whose changes the old
      // watcher would not see, so it is always watched anew.
      this.unwatchFolderTree(target);
      const stats = await getStats(fs.promises.lstat, target);
      if (stats && this.watchers.has(folder)) {
        this.watchEntry(folder, name, stats);
      }
    }
}

export default FSMonitor;
