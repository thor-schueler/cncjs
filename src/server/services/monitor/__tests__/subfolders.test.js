/* eslint-env jest */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import monitor from '../index';

describe('monitor files in subfolders', () => {
  let sandbox;
  let watchDirectory;

  beforeEach(() => {
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'cncjs-subfolders-'));
    watchDirectory = path.join(sandbox, 'watch');
    fs.mkdirSync(path.join(watchDirectory, 'parts', 'bracket'), { recursive: true });
    fs.mkdirSync(path.join(watchDirectory, 'done'));
    fs.writeFileSync(path.join(watchDirectory, 'top.nc'), 'top');
    fs.writeFileSync(path.join(watchDirectory, 'parts', 'op1.nc'), 'op1');
    monitor.start({ watchDirectory });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    monitor.stop();
    fs.rmSync(sandbox, { recursive: true, force: true });
  });

  const read = (file) => fs.readFileSync(path.join(watchDirectory, file), 'utf8');
  // Everything below the watch directory, including temporary files left behind
  const tree = () => fs.readdirSync(watchDirectory, { recursive: true }).sort();
  const upload = (file, options = {}, data = 'new') => new Promise((resolve) => {
    monitor.writeStream(file, Readable.from([data]), options, resolve);
  });
  const rename = (file, to) => new Promise((resolve) => {
    monitor.renameFile(file, to, resolve);
  });
  const remove = (file) => new Promise((resolve) => {
    monitor.deleteFile(file, resolve);
  });

  // Paths that must never lead to a change, whatever the operation
  const INVALID_PATHS = [
    '../outside.nc', 'parts/../../outside.nc', '/top.nc', '', '.', './', 'parts/', 'parts/.', 'parts/..', 'a.nc\0', undefined
  ];

  describe('upload', () => {
    test.each([
      ['parts/bracket/op1.nc'], ['./parts/op2.nc'], ['parts/../done/op3.nc']
    ])('writes %s', async (file) => {
      expect(await upload(file)).toBeNull();
      expect(read(file)).toBe('new');
      expect(tree().filter(name => name.endsWith('.tmp'))).toEqual([]);
    });

    test('replaces an existing file by default', async () => {
      expect(await upload('parts/op1.nc')).toBeNull();
      expect(read('parts/op1.nc')).toBe('new');
    });

    test('takes the same options for text', async () => {
      const write = (options) => new Promise((resolve) => {
        monitor.writeFile('job/op1.nc', 'text', options, resolve);
      });
      expect(await write({})).toMatchObject({ code: 'ENOENT' });
      expect(await write({ createFolders: true })).toBeNull();
      expect(await write({ overwrite: false })).toMatchObject({ code: 'EEXIST' });
      expect(read('job/op1.nc')).toBe('text');
    });

    test('keeps an existing file with overwrite: false', async () => {
      const before = tree();
      expect(await upload('parts/op1.nc', { overwrite: false })).toMatchObject({ code: 'EEXIST' });
      expect(read('parts/op1.nc')).toBe('op1');
      expect(tree()).toEqual(before);
      expect(await upload('parts/op2.nc', { overwrite: false })).toBeNull();
      expect(read('parts/op2.nc')).toBe('new');
    });

    test('keeps a file that appears during the upload with overwrite: false', async () => {
      const target = path.join(watchDirectory, 'parts', 'late.nc');
      const readable = Readable.from((function* () {
        yield 'new';
        fs.writeFileSync(target, 'somebody else');
      }()));
      const err = await new Promise((resolve) => {
        monitor.writeStream('parts/late.nc', readable, { overwrite: false }, resolve);
      });
      expect(err).toMatchObject({ code: 'EEXIST' });
      expect(read('parts/late.nc')).toBe('somebody else');
      expect(tree().filter(name => name.endsWith('.tmp'))).toEqual([]);
    });

    test('works with overwrite: false where hard links are not supported', async () => {
      jest.spyOn(fs, 'link').mockImplementation((from, to, callback) => {
        callback(Object.assign(new Error('not supported'), { code: 'EPERM' }));
      });
      expect(await upload('parts/op2.nc', { overwrite: false })).toBeNull();
      expect(read('parts/op2.nc')).toBe('new');
      expect(tree().filter(name => name.endsWith('.tmp'))).toEqual([]);
    });

    test('creates missing folders only when asked to', async () => {
      const before = tree();
      expect(await upload('job/setup1/op1.nc')).toMatchObject({ code: 'ENOENT', message: 'Folder not found' });
      expect(tree()).toEqual(before);
      expect(await upload('job/setup1/op1.nc', { createFolders: true })).toBeNull();
      expect(await upload('job/setup1/op2.nc', { createFolders: true })).toBeNull();
      expect(read('job/setup1/op1.nc')).toBe('new');
    });

    test('accepts several uploads into the same new folder at once', async () => {
      const files = ['a', 'b', 'c', 'd'].map(name => `job/setup1/${name}.nc`);
      const results = await Promise.all(files.map(file => upload(file, { createFolders: true }, file)));
      expect(results).toEqual([null, null, null, null]);
      files.forEach(file => expect(read(file)).toBe(file));
    });

    test.each([
      [{}], [{ createFolders: true }]
    ])('refuses a path through a file with %p', async (options) => {
      const before = tree();
      expect(await upload('top.nc/op1.nc', options)).toMatchObject({ code: 'ENOTDIR' });
      expect(await upload('top.nc/sub/op1.nc', options)).toMatchObject({ code: 'ENOTDIR' });
      expect(tree()).toEqual(before);
    });

    test('refuses the name of a folder', async () => {
      expect(await upload('parts')).toMatchObject({ code: 'EEXIST' });
      expect(tree()).toContain(path.join('parts', 'op1.nc'));
    });

    test.each([...INVALID_PATHS, 'parts\\op1.nc'])('refuses %p', async (file) => {
      const before = tree();
      expect(await upload(file, { createFolders: true })).toMatchObject({ code: 'EINVALIDNAME' });
      expect(tree()).toEqual(before);
      expect(fs.readdirSync(sandbox)).toEqual(['watch']);
    });
  });

  describe('rename and move', () => {
    test.each([
      ['parts/op1.nc', 'parts/op2.nc'],
      ['parts/op1.nc', 'done/op1.nc'],
      ['parts/op1.nc', 'op1.nc'],
      ['./parts/op1.nc', './done/other.nc'],
    ])('moves %s to %s', async (file, to) => {
      expect(await rename(file, to)).toBeNull();
      expect(read(to)).toBe('op1');
      expect(fs.existsSync(path.join(watchDirectory, file))).toBe(false);
    });

    test('never overwrites', async () => {
      fs.writeFileSync(path.join(watchDirectory, 'done', 'op1.nc'), 'finished');
      expect(await rename('parts/op1.nc', 'done/op1.nc')).toMatchObject({ code: 'EEXIST' });
      expect(await rename('parts/op1.nc', 'done')).toMatchObject({ code: 'EEXIST' });
      expect(read('parts/op1.nc')).toBe('op1');
      expect(read('done/op1.nc')).toBe('finished');
    });

    test('leaves a file alone that is moved to where it is', async () => {
      expect(await rename('parts/op1.nc', './parts/../parts/op1.nc')).toBeNull();
      expect(read('parts/op1.nc')).toBe('op1');
    });

    test('needs the folder to exist', async () => {
      expect(await rename('parts/op1.nc', 'nowhere/op1.nc')).toMatchObject({ code: 'ENOENT', message: 'Folder not found' });
      expect(await rename('parts/op1.nc', 'top.nc/op1.nc')).toMatchObject({ code: 'ENOTDIR' });
      expect(read('parts/op1.nc')).toBe('op1');
    });

    test('moves files only', async () => {
      expect(await rename('parts/bracket', 'done/bracket')).toMatchObject({ code: 'ENOTFILE' });
      expect(await rename('parts/missing.nc', 'done/a.nc')).toMatchObject({ code: 'ENOENT', message: 'File not found' });
      expect(await rename('top.nc/a.nc', 'done/a.nc')).toMatchObject({ code: 'ENOENT' });
    });

    test.each(INVALID_PATHS)('refuses %p on either side', async (file) => {
      const before = tree();
      expect(await rename(file, 'done/a.nc')).toMatchObject({ code: 'EINVALIDNAME' });
      expect(await rename('top.nc', file)).toMatchObject({ code: 'EINVALIDNAME' });
      expect(tree()).toEqual(before);
      expect(fs.readdirSync(sandbox)).toEqual(['watch']);
    });

    test('refuses a backslash in the target', async () => {
      expect(await rename('top.nc', 'done\\top.nc')).toMatchObject({ code: 'EINVALIDNAME' });
      expect(read('top.nc')).toBe('top');
    });
  });

  describe('delete', () => {
    test('deletes only the file it names', async () => {
      fs.writeFileSync(path.join(watchDirectory, 'op1.nc'), 'same name at the top');
      expect(await remove('parts/op1.nc')).toBeNull();
      expect(tree()).toEqual(['done', 'op1.nc', 'parts', path.join('parts', 'bracket'), 'top.nc']);
    });

    test('refuses a folder and reports a missing file', async () => {
      expect(await remove('parts/bracket')).toMatchObject({ code: 'ENOTFILE' });
      expect(await remove('parts/missing.nc')).toMatchObject({ code: 'ENOENT' });
      expect(await remove('missing/op1.nc')).toMatchObject({ code: 'ENOENT' });
    });

    test.each(INVALID_PATHS)('refuses %p', async (file) => {
      const before = tree();
      expect(await remove(file)).toMatchObject({ code: 'EINVALIDNAME' });
      expect(tree()).toEqual(before);
    });
  });
});
