/* eslint-env jest */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import monitor from '../index';

describe('monitor folders', () => {
  let sandbox;
  let watchDirectory;

  beforeEach(() => {
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'cncjs-folders-'));
    watchDirectory = path.join(sandbox, 'watch');
    fs.mkdirSync(path.join(watchDirectory, 'job', 'setup1'), { recursive: true });
    fs.mkdirSync(path.join(watchDirectory, 'done'));
    fs.writeFileSync(path.join(watchDirectory, 'job', 'setup1', 'op1.nc'), 'op1');
    fs.writeFileSync(path.join(watchDirectory, 'top.nc'), 'top');
    monitor.start({ watchDirectory });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    monitor.stop();
    fs.rmSync(sandbox, { recursive: true, force: true });
  });

  const at = (...names) => path.join(watchDirectory, ...names);
  // Everything in the sandbox, read from disk without the service
  const disk = () => fs.readdirSync(sandbox, { recursive: true }).sort();
  const INITIAL = ['watch', 'watch/done', 'watch/job', 'watch/job/setup1', 'watch/job/setup1/op1.nc', 'watch/top.nc'];
  const INVALID_PATHS = ['../outside', 'job/../../outside', '/job', '/', '', '.', './', '..', 'job/..', 'job/.', 'a\0', undefined, {}];

  const expectRefused = async (promise, expected) => {
    await expect(promise).rejects.toMatchObject(expected);
    expect(disk()).toEqual(INITIAL);
  };

  describe('createFolder', () => {
    test.each(['new', './new', 'new/', 'job/../new'])('creates %s', async (folder) => {
      await monitor.createFolder(folder);
      expect(disk()).toEqual([...INITIAL, 'watch/new'].sort());
      expect(fs.statSync(at('new')).isDirectory()).toBe(true);
    });

    test('creates the folders above it only when asked to', async () => {
      await expectRefused(monitor.createFolder('a/b/c'), { code: 'ENOENT', message: 'Folder not found' });
      await monitor.createFolder('a/b/c', { createFolders: true });
      expect(disk()).toEqual([...INITIAL, 'watch/a', 'watch/a/b', 'watch/a/b/c'].sort());
    });

    test('refuses a name that is taken', async () => {
      await expectRefused(monitor.createFolder('job'), { code: 'EEXIST' });
      await expectRefused(monitor.createFolder('job', { createFolders: true }), { code: 'EEXIST' });
      await expectRefused(monitor.createFolder('top.nc'), { code: 'EEXIST' });
    });

    test('refuses a path through a file', async () => {
      await expectRefused(monitor.createFolder('top.nc/new'), { code: 'ENOTDIR' });
      await expectRefused(monitor.createFolder('top.nc/new', { createFolders: true }), { code: 'ENOTDIR' });
      await expectRefused(monitor.createFolder('top.nc/a/new', { createFolders: true }), { code: 'ENOTDIR' });
    });

    test.each([...INVALID_PATHS, 'job\\new'])('refuses %p', async (folder) => {
      await expectRefused(monitor.createFolder(folder, { createFolders: true }), { code: 'EINVALIDNAME' });
    });
  });

  describe('renameFolder', () => {
    test('renames a folder with everything in it', async () => {
      await monitor.renameFolder('job', 'other');
      expect(disk()).toEqual(['watch', 'watch/done', 'watch/other', 'watch/other/setup1', 'watch/other/setup1/op1.nc', 'watch/top.nc']);
      expect(fs.readFileSync(at('other', 'setup1', 'op1.nc'), 'utf8')).toBe('op1');
    });

    test('moves a folder down and up', async () => {
      await monitor.renameFolder('job/', 'done/job/');
      expect(disk()).toEqual(['watch', 'watch/done', 'watch/done/job', 'watch/done/job/setup1', 'watch/done/job/setup1/op1.nc', 'watch/top.nc']);
      await monitor.renameFolder('done/job/setup1', 'setup1');
      expect(disk()).toEqual(['watch', 'watch/done', 'watch/done/job', 'watch/setup1', 'watch/setup1/op1.nc', 'watch/top.nc']);
    });

    // rename() of the system would replace an empty folder.
    test('refuses a name that is taken, even by an empty folder', async () => {
      await expectRefused(monitor.renameFolder('job', 'done'), { code: 'EEXIST' });
      await expectRefused(monitor.renameFolder('job', 'top.nc'), { code: 'EEXIST' });
    });

    test('loses nothing when the name is taken right after the check', async () => {
      const { lstat } = fs.promises;
      jest.spyOn(fs.promises, 'lstat').mockImplementation(async (target) => {
        try {
          return await lstat(target);
        } catch (err) {
          fs.mkdirSync(at('new'));
          fs.writeFileSync(at('new', 'late.nc'), 'late');
          throw err;
        }
      });
      await expect(monitor.renameFolder('job', 'new')).rejects.toMatchObject({ code: 'EEXIST' });
      expect(disk()).toEqual([...INITIAL, 'watch/new', 'watch/new/late.nc'].sort());
    });

    test('refuses to move a folder into itself', async () => {
      await expectRefused(monitor.renameFolder('job', 'job/setup1/job'), { code: 'EINVALIDNAME', message: 'A folder cannot be moved into itself' });
      await expectRefused(monitor.renameFolder('job', 'job/new'), { code: 'EINVALIDNAME' });
      await monitor.renameFolder('job', 'job2');
      expect(fs.existsSync(at('job2', 'setup1', 'op1.nc'))).toBe(true);
    });

    test('refuses to move a folder into itself through a link', async () => {
      fs.symlinkSync(at('job', 'setup1'), at('link'));
      await expect(monitor.renameFolder('job', 'link/job')).rejects.toMatchObject({ code: 'EINVALIDNAME' });
      expect(fs.existsSync(at('job', 'setup1', 'op1.nc'))).toBe(true);
    });

    test('leaves a folder alone that is moved to where it is', async () => {
      await monitor.renameFolder('job', './job/');
      expect(disk()).toEqual(INITIAL);
    });

    test('needs both folders to exist', async () => {
      await expectRefused(monitor.renameFolder('missing', 'done/missing'), { code: 'ENOENT' });
      await expectRefused(monitor.renameFolder('job', 'missing/job'), { code: 'ENOENT' });
      await expectRefused(monitor.renameFolder('job', 'top.nc/job'), { code: 'ENOTDIR' });
      await expectRefused(monitor.renameFolder('top.nc', 'done/top'), { code: 'ENOTDIR' });
      await expectRefused(monitor.renameFolder('top.nc/a', 'done/a'), { code: 'ENOENT' });
    });

    test('reports a move to another file system', async () => {
      jest.spyOn(fs.promises, 'rename').mockRejectedValue(Object.assign(new Error('cross-device'), { code: 'EXDEV' }));
      await expectRefused(monitor.renameFolder('job', 'done/job'), { code: 'EXDEV' });
    });

    test.each(INVALID_PATHS)('refuses %p on either side', async (folder) => {
      await expectRefused(monitor.renameFolder(folder, 'done/new'), { code: 'EINVALIDNAME' });
      await expectRefused(monitor.renameFolder('job', folder), { code: 'EINVALIDNAME' });
    });

    test('ends an upload into a folder that is moved away with an error', async () => {
      const readable = Readable.from((async function* () {
        yield 'first';
        await monitor.renameFolder('job', 'moved');
        yield 'second';
      }()));
      const err = await new Promise((resolve) => {
        monitor.writeStream('job/op2.nc', readable, {}, resolve);
      });
      expect(err).toMatchObject({ code: 'ENOENT' });
      expect(fs.existsSync(at('job'))).toBe(false);
      expect(fs.existsSync(at('moved', 'op2.nc'))).toBe(false);
    });
  });

  describe('deleteFolder', () => {
    test.each(['done', 'done/'])('deletes the empty folder %s', async (folder) => {
      await monitor.deleteFolder(folder);
      expect(disk()).toEqual(INITIAL.filter(name => name !== 'watch/done'));
    });

    test('refuses a folder with files or folders in it', async () => {
      await expectRefused(monitor.deleteFolder('job'), { code: 'ENOTEMPTY', message: 'Folder is not empty' });
      await expectRefused(monitor.deleteFolder('job/setup1'), { code: 'ENOTEMPTY', message: 'Folder is not empty' });
    });

    test('names the hidden files of a folder that looks empty', async () => {
      fs.writeFileSync(at('done', '.DS_Store'), '');
      await expect(monitor.deleteFolder('done')).rejects.toMatchObject({
        code: 'ENOTEMPTY',
        message: 'Folder contains hidden files: .DS_Store'
      });
      ['.a', '.b', '.c'].forEach(name => fs.writeFileSync(at('done', name), ''));
      await expect(monitor.deleteFolder('done')).rejects.toMatchObject({
        message: expect.stringMatching(/^Folder contains hidden files: (\.\w+, ){3}\.\.\.$/)
      });
      expect(fs.readdirSync(at('done')).sort()).toEqual(['.DS_Store', '.a', '.b', '.c']);

      fs.writeFileSync(at('done', 'op1.nc'), '');
      await expect(monitor.deleteFolder('done')).rejects.toMatchObject({ message: 'Folder is not empty' });
    });

    test('refuses a file and reports a missing folder', async () => {
      await expectRefused(monitor.deleteFolder('top.nc'), { code: 'ENOTDIR' });
      await expectRefused(monitor.deleteFolder('missing'), { code: 'ENOENT' });
      await expectRefused(monitor.deleteFolder('top.nc/a'), { code: 'ENOENT' });
    });

    test.each(INVALID_PATHS)('refuses %p', async (folder) => {
      await expectRefused(monitor.deleteFolder(folder), { code: 'EINVALIDNAME' });
    });
  });

  test('neither moves nor deletes a linked folder, but works inside it', async () => {
    const elsewhere = path.join(sandbox, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, at('nas'));
    await expect(monitor.deleteFolder('nas')).rejects.toMatchObject({ code: 'ENOTDIR', message: 'A link cannot be moved or deleted' });
    await expect(monitor.deleteFolder('nas/')).rejects.toMatchObject({ code: 'ENOTDIR' });
    await expect(monitor.renameFolder('nas', 'done/nas')).rejects.toMatchObject({ code: 'ENOTDIR' });
    expect(fs.lstatSync(at('nas')).isSymbolicLink()).toBe(true);

    await monitor.createFolder('nas/new');
    expect(fs.readdirSync(elsewhere)).toEqual(['new']);
    await monitor.deleteFolder('nas/new');
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });
});
