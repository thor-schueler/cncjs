/* eslint-env jest */
import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import monitor from '../index';

const wait = (ms) => new Promise(resolve => {
  setTimeout(resolve, ms);
});

// On a network share, the system reports no changes. So every operation is run
// twice: with a watcher that never reports anything, and with a working one,
// which must not lead to a second announcement.
describe.each([
  ['a silent watcher', true],
  ['a working watcher', false]
])('monitor announces its own changes with %s', (title, isSilent) => {
  let watchDirectory;
  let events;
  const onChange = ({ file }) => events.push(path.relative(watchDirectory, file));

  beforeEach(() => {
    watchDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'cncjs-announce-'));
    fs.mkdirSync(path.join(watchDirectory, 'job'));
    fs.mkdirSync(path.join(watchDirectory, 'done'));
    fs.writeFileSync(path.join(watchDirectory, 'job', 'op1.nc'), 'op1');
    if (isSilent) {
      jest.spyOn(fs, 'watch')
        .mockImplementation(() => Object.assign(new EventEmitter(), { close: () => {} }));
    }
    events = [];
    monitor.start({ watchDirectory });
    monitor.on('change', onChange);
  });

  afterEach(() => {
    monitor.removeListener('change', onChange);
    monitor.stop();
    jest.restoreAllMocks();
    fs.rmSync(watchDirectory, { recursive: true, force: true });
  });

  const call = (operation, ...args) => new Promise((resolve) => {
    monitor[operation](...args, err => resolve(err));
  });
  const upload = (file, options) => call('writeStream', file, Readable.from(['new']), options);

  test.each([
    ['a new file', () => upload('job/op2.nc', {}), ['job/op2.nc']],
    ['a replaced file', () => upload('job/op1.nc', {}), ['job/op1.nc']],
    ['a new file with overwrite: false', () => upload('job/op2.nc', { overwrite: false }), ['job/op2.nc']],
    ['a file with new folders', () => upload('a/b/op.nc', { createFolders: true }), ['a', 'a/b/op.nc']],
    ['a text file', () => call('writeFile', 'job/op2.nc', 'text', {}), ['job/op2.nc']],
    ['a moved file', () => call('renameFile', 'job/op1.nc', 'done/op1.nc'), ['done/op1.nc', 'job/op1.nc']],
    ['a deleted file', () => call('deleteFile', 'job/op1.nc'), ['job/op1.nc']],
    ['a new folder', () => monitor.createFolder('new'), ['new']],
    ['new folders', () => monitor.createFolder('a/b/c', { createFolders: true }), ['a', 'a/b/c']],
    ['a moved folder', () => monitor.renameFolder('job', 'done/job'), ['done/job', 'job']],
    ['a deleted folder', () => monitor.deleteFolder('done'), ['done']],
  ])('announces %s', async (what, change, expected) => {
    expect(await change()).toBeFalsy();
    await wait(600);
    expect(events).toEqual(expect.arrayContaining(expected));
    expect(new Set(events).size).toBe(events.length);
    if (isSilent) {
      expect(events.sort()).toEqual(expected);
    }
  });

  test('announces nothing when an operation is refused', async () => {
    expect(await upload('job/op1.nc', { overwrite: false })).toMatchObject({ code: 'EEXIST' });
    expect(await upload('missing/op1.nc', {})).toMatchObject({ code: 'ENOENT' });
    expect(await call('renameFile', 'job/op1.nc', 'done')).toMatchObject({ code: 'EEXIST' });
    expect(await call('deleteFile', 'job/missing.nc')).toMatchObject({ code: 'ENOENT' });
    await expect(monitor.createFolder('job')).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(monitor.renameFolder('job', 'done')).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(monitor.deleteFolder('job')).rejects.toMatchObject({ code: 'ENOTEMPTY' });
    await wait(600);
    expect(events).toEqual([]);
  });

  test('announces folders that stay behind when the upload fails', async () => {
    expect(await upload('a/b/op.nc', { createFolders: true, maxFileSize: 1 })).toMatchObject({ code: 'ETOOLARGE' });
    await wait(600);
    expect(events).toContain('a');
    expect(events).not.toContain('a/b/op.nc');
  });
});
