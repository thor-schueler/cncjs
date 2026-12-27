/* eslint-env jest */
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import monitor from '../index';

// Pinning the random part of the temporary name is what lets a test put
// something at that path in advance.
const TEMP_HEX = 'ab'.repeat(16);

describe('monitor stays inside the watch directory', () => {
  let sandbox;
  let watchDirectory;
  let outsideFile;

  beforeAll(() => {
    // The watch directory has a sibling whose name starts with the same
    // characters, so a plain prefix comparison would let it through.
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'cncjs-confinement-'));
    watchDirectory = path.join(sandbox, 'watch');
    fs.mkdirSync(path.join(watchDirectory, 'parts', 'bracket'), { recursive: true });
    fs.mkdirSync(path.join(sandbox, 'watch-other'));
    fs.writeFileSync(path.join(watchDirectory, 'top.nc'), 'top');
    fs.writeFileSync(path.join(watchDirectory, '..dots.nc'), 'dots');
    fs.writeFileSync(path.join(watchDirectory, 'parts', 'bracket', 'op1.nc'), 'nested');
    fs.writeFileSync(path.join(sandbox, 'watch-other', 'other.nc'), 'other');
    monitor.start({ watchDirectory });

    return new Promise((resolve, reject) => {
      const deadline = Date.now() + 2000;
      const poll = () => {
        if (monitor.isConfigured()) {
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error('monitor did not become configured'));
          return;
        }
        setTimeout(poll, 20);
      };
      poll();
    });
  });

  beforeEach(() => {
    outsideFile = path.join(sandbox, 'outside.nc');
    fs.writeFileSync(outsideFile, 'outside');
  });

  afterAll(() => {
    monitor.stop();
    fs.rmSync(sandbox, { recursive: true, force: true });
  });

  const read = (file) => new Promise((resolve) => {
    monitor.readFile(file, (err, data) => resolve({ err, data }));
  });
  const write = (file, data) => new Promise((resolve) => {
    monitor.writeFile(file, data, resolve);
  });
  const tempFiles = () => fs.readdirSync(watchDirectory).filter(name => name.endsWith('.tmp'));

  describe('readFile', () => {
    test.each([
      ['top.nc', 'top'],
      ['./top.nc', 'top'],
      ['parts/bracket/op1.nc', 'nested'],
      ['./parts/bracket/op1.nc', 'nested'],
      ['parts/../top.nc', 'top'],
      ['..dots.nc', 'dots'],
    ])('reads %s', async (file, contents) => {
      expect(await read(file)).toEqual({ err: null, data: contents });
    });

    test.each([
      '../outside.nc',
      '/top.nc',
      '//top.nc',
      '/../outside.nc',
      'parts/../../outside.nc',
      '../watch-other/other.nc',
      '..',
      'top.nc\0',
      undefined,
      { file: 'top.nc' },
    ])('refuses %p', async (file) => {
      const { err, data } = await read(file);
      expect(err.code).toBe('EINVALIDNAME');
      expect(data).toBeUndefined();
    });

    test('refuses an absolute path even when it points into the watch directory', async () => {
      const { err } = await read(path.join(watchDirectory, 'top.nc'));
      expect(err.code).toBe('EINVALIDNAME');
    });

    test('reports a missing file as ENOENT', async () => {
      const { err } = await read('parts/missing.nc');
      expect(err.code).toBe('ENOENT');
    });
  });

  describe('writeFile', () => {
    test('writes, replaces and empties a file', async () => {
      for (const data of ['G0 X1\r\n', 'G0 X2 ; größer\r\n', '']) {
        // eslint-disable-next-line no-await-in-loop
        expect(await write('program.nc', data)).toBeFalsy();
        expect(fs.readFileSync(path.join(watchDirectory, 'program.nc'), 'utf8')).toBe(data);
      }
      expect(tempFiles()).toEqual([]);
    });

    test('replaces a symbolic link instead of writing to the file it points to', async () => {
      const link = path.join(watchDirectory, 'symlink.nc');
      fs.symlinkSync(outsideFile, link);

      expect(await write('symlink.nc', 'new')).toBeFalsy();
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(false);
      expect(fs.readFileSync(link, 'utf8')).toBe('new');
      expect(fs.readFileSync(outsideFile, 'utf8')).toBe('outside');
    });

    test('replaces a hard link instead of changing its other names', async () => {
      const link = path.join(watchDirectory, 'hardlink.nc');
      fs.linkSync(outsideFile, link);

      expect(await write('hardlink.nc', 'new')).toBeFalsy();
      expect(fs.readFileSync(link, 'utf8')).toBe('new');
      expect(fs.readFileSync(outsideFile, 'utf8')).toBe('outside');
    });

    test('reports data that is not text and leaves the existing file alone', async () => {
      await write('kept.nc', 'kept');
      const err = await write('kept.nc', { not: 'text' });
      expect(err).toBeTruthy();
      expect(fs.readFileSync(path.join(watchDirectory, 'kept.nc'), 'utf8')).toBe('kept');
      expect(tempFiles()).toEqual([]);
    });
  });

  test('writeStream refuses a temporary path that already exists', async () => {
    const temp = path.join(watchDirectory, `.victim.nc.${TEMP_HEX}.tmp`);
    fs.symlinkSync(outsideFile, temp);
    const randomBytes = jest.spyOn(crypto, 'randomBytes')
      .mockImplementation(() => Buffer.from(TEMP_HEX, 'hex'));

    try {
      const err = await new Promise((resolve) => {
        monitor.writeStream('victim.nc', Readable.from(['new']), {}, resolve);
      });
      expect(err.code).toBe('EEXIST');
      expect(fs.lstatSync(temp).isSymbolicLink()).toBe(true);
      expect(fs.readFileSync(outsideFile, 'utf8')).toBe('outside');
      expect(fs.existsSync(path.join(watchDirectory, 'victim.nc'))).toBe(false);
    } finally {
      randomBytes.mockRestore();
      fs.unlinkSync(temp);
    }
  });
});
