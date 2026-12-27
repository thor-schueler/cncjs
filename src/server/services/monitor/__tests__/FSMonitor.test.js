/* eslint-env jest */
import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import FSMonitor from '../FSMonitor';

const wait = (ms) => new Promise(resolve => {
  setTimeout(resolve, ms);
});

const setPlatform = (platform) => {
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...original, value: platform });
  return () => Object.defineProperty(process, 'platform', original);
};

describe('FSMonitor', () => {
  let sandbox;
  let root;
  let monitor;
  let changes;

  beforeEach(() => {
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'cncjs-fsmonitor-'));
    root = path.join(sandbox, 'watch');
    fs.mkdirSync(root);
    changes = [];
    monitor = new FSMonitor();
    monitor.on('change', file => changes.push(path.relative(root, file)));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    monitor.unwatch();
    fs.rmSync(sandbox, { recursive: true, force: true });
  });

  const mkdir = (folder) => fs.mkdirSync(path.join(root, folder), { recursive: true });
  const write = (file) => fs.writeFileSync(path.join(root, file), 'G0 X1\n');
  const watchedFolders = () => [...monitor.watchers.keys()].map(folder => path.relative(root, folder)).sort();
  const start = async () => {
    monitor.watch(root);
    await wait(100);
    changes = [];
  };
  // Runs an action and returns what was announced until things have settled.
  const changesAfter = async (action) => {
    changes = [];
    action();
    await wait(150);
    return changes;
  };

  test('is configured as soon as it watches, and keeps the root when it stops', () => {
    monitor.watch(root);
    expect(monitor.root).toBe(root);
    monitor.unwatch();
    expect(monitor.root).toBe(root);
  });

  test('announces files that are created, changed and removed in a subfolder', async () => {
    mkdir('parts/bracket');
    await start();
    const file = path.join('parts', 'bracket', 'op1.nc');
    expect(await changesAfter(() => write(file))).toContain(file);
    expect(await changesAfter(() => fs.appendFileSync(path.join(root, file), 'G0 X2\n'))).toContain(file);
    expect(await changesAfter(() => fs.unlinkSync(path.join(root, file)))).toContain(file);
  });

  test('announces a new folder tree and then changes at every level of it', async () => {
    await start();
    expect(await changesAfter(() => {
      mkdir('job/setup1');
      write('job/setup1/op1.nc');
    })).toContain('job');
    expect(await changesAfter(() => write('job/a.nc'))).toContain(path.join('job', 'a.nc'));
    expect(await changesAfter(() => write('job/setup1/op2.nc'))).toContain(path.join('job', 'setup1', 'op2.nc'));
  });

  test('follows a folder that is moved', async () => {
    mkdir('before/sub');
    await start();
    const moved = await changesAfter(() => fs.renameSync(path.join(root, 'before'), path.join(root, 'after')));
    expect(moved).toEqual(expect.arrayContaining(['before', 'after']));
    expect(watchedFolders()).toEqual(['', 'after', path.join('after', 'sub')]);
    expect(await changesAfter(() => write('after/sub/a.nc'))).toContain(path.join('after', 'sub', 'a.nc'));
  });

  test('watches a folder that replaces another one of the same name', async () => {
    mkdir('job/old');
    await start();
    await changesAfter(() => {
      fs.rmSync(path.join(root, 'job'), { recursive: true });
      mkdir('job/new');
    });
    expect(watchedFolders()).toEqual(['', 'job', path.join('job', 'new')]);
    expect(await changesAfter(() => write('job/new/a.nc'))).toContain(path.join('job', 'new', 'a.nc'));
  });

  test('releases the watchers of a removed folder tree', async () => {
    mkdir('job/setup1');
    await start();
    await changesAfter(() => fs.rmSync(path.join(root, 'job'), { recursive: true }));
    expect(watchedFolders()).toEqual(['']);
  });

  test('announces a removed folder only under its own path', async () => {
    mkdir('job/setup1');
    await start();
    const removed = await changesAfter(() => fs.rmSync(path.join(root, 'job'), { recursive: true }));
    expect([...new Set(removed)].sort()).toEqual(['job', path.join('job', 'setup1')]);
  });

  test('still announces an entry that has the name of its folder', async () => {
    mkdir('job');
    await start();
    expect(await changesAfter(() => mkdir('job/job'))).toContain(path.join('job', 'job'));
    expect(await changesAfter(() => write('job/job/a.nc'))).toContain(path.join('job', 'job', 'a.nc'));
    expect(await changesAfter(() => fs.rmSync(path.join(root, 'job', 'job'), { recursive: true })))
      .toContain(path.join('job', 'job'));
    expect(watchedFolders()).toEqual(['', 'job']);
  });

  test('ignores names that start with a dot', async () => {
    mkdir('.hidden/sub');
    await start();
    expect(await changesAfter(() => {
      write('.op1.nc.0123.tmp');
      write('.hidden/a.nc');
      fs.unlinkSync(path.join(root, '.op1.nc.0123.tmp'));
    })).toEqual([]);
    expect(watchedFolders()).toEqual(['']);
  });

  test('watches a linked folder without its subfolders', async () => {
    const elsewhere = path.join(sandbox, 'elsewhere');
    fs.mkdirSync(path.join(elsewhere, 'sub'), { recursive: true });
    fs.symlinkSync(elsewhere, path.join(root, 'before'));
    await start();
    await changesAfter(() => fs.symlinkSync(elsewhere, path.join(root, 'later')));
    expect(watchedFolders()).toEqual(['', 'before', 'later']);
    expect(await changesAfter(() => fs.writeFileSync(path.join(elsewhere, 'a.nc'), 'G0')))
      .toEqual(expect.arrayContaining([path.join('before', 'a.nc'), path.join('later', 'a.nc')]));
  });

  test('does not follow a link back to the root in circles', async () => {
    mkdir('parts');
    fs.symlinkSync(root, path.join(root, 'parts', 'loop'));
    await start();
    expect(watchedFolders()).toEqual(['', 'parts', path.join('parts', 'loop')]);
  });

  test('stops announcing when it stops watching, also while folders are being read', async () => {
    mkdir('job/setup1');
    monitor.watch(root);
    monitor.unwatch();
    await wait(100);
    expect(watchedFolders()).toEqual([]);
    expect(await changesAfter(() => write('job/setup1/a.nc'))).toEqual([]);
  });

  test('leaves out a folder that cannot be watched and goes on with the others', async () => {
    const { watch } = fs;
    jest.spyOn(fs, 'watch').mockImplementation((folder, ...args) => {
      if (path.basename(folder) === 'locked') {
        throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      }
      return watch(folder, ...args);
    });
    mkdir('locked');
    mkdir('open');
    await start();
    expect(watchedFolders()).toEqual(['', 'open']);

    await changesAfter(() => mkdir('new/locked'));
    expect(watchedFolders()).toEqual(['', 'new', 'open']);
    expect(await changesAfter(() => write('new/a.nc'))).toContain(path.join('new', 'a.nc'));
  });

  // A recursive watcher looks simpler, but Node.js emulates it on Linux and throws where nothing can
  // catch it, which ends the server. See hasNativeRecursiveWatch() before changing this.
  test('never asks for a recursive watcher on linux', async () => {
    const restorePlatform = setPlatform('linux');
    try {
      const spy = jest.spyOn(fs, 'watch');
      mkdir('job/setup1');
      await start();
      await changesAfter(() => mkdir('later/setup1'));
      expect(spy.mock.calls.length).toBeGreaterThanOrEqual(5);
      spy.mock.calls.forEach(([, options]) => expect(options.recursive).toBe(false));
    } finally {
      monitor.unwatch();
      restorePlatform();
    }
  });

  test('survives an error of a watcher', async () => {
    mkdir('job');
    await start();
    monitor.watchers.get(path.join(root, 'job')).emit('error', new Error('watch failed'));
    expect(watchedFolders()).toEqual(['']);
    expect(await changesAfter(() => write('a.nc'))).toContain('a.nc');
  });

  test('announces the folder itself when the system does not name the entry', () => {
    monitor.handleEvent(root, 'rename', null);
    expect(changes).toEqual(['']);
  });

  test.each(['win32', 'darwin'])('leaves the subfolders to the system on %s', async (platform) => {
    const restorePlatform = setPlatform(platform);
    try {
      mkdir('job');
      const spy = jest.spyOn(fs, 'watch')
        .mockImplementation(() => Object.assign(new EventEmitter(), { close: () => {} }));
      await start();
      expect(spy.mock.calls).toEqual([[root, { recursive: true }, expect.any(Function)]]);

      changes = [];
      monitor.handleEvent(root, 'rename', path.join('job', 'a.nc'));
      monitor.handleEvent(root, 'rename', path.join('job', '.a.nc.0123.tmp'));
      expect(changes).toEqual([path.join('job', 'a.nc')]);
    } finally {
      monitor.unwatch();
      restorePlatform();
    }
  });
});
