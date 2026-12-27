/* eslint-env jest */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import monitor from '../index';

// Names that are allowed on Linux and may mean something elsewhere: in a URL, a shell, a glob
// pattern, a regular expression, a template or HTML.
const NAMES = [
  'with space', ' leading space', 'trailing space ', 'two  spaces', 'dots..inside', 'trailing.', 'x..',
  'part [v2]', 'part {a,b}', 'part (1)', '!part', '#part', '-rf', '~', '$HOME', '$&', '`id`',
  '100%', '%20', '%2e%2e%2f', 'a+b', 'a&b=c', 'a?b', 'a*b', '*', 'a;b', 'a|b', 'a:b', 'a,b', 'a@b', '^a$',
  '\'single\'', '"double"', '<b>bold', 'tab\there', 'line\nbreak',
  'Größe Übermaß', 'Ø6 Fräser', 'pièce', 'деталь', '部品', '🔩 bolt',
  'u\u0308 decomposed', 'constructor', '__proto__', 'null', 'CON',
];

describe('monitor with special characters in names', () => {
  let watchDirectory;

  beforeEach(() => {
    watchDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'cncjs names [x] '));
    fs.mkdirSync(path.join(watchDirectory, 'target'));
    monitor.start({ watchDirectory });
  });

  afterEach(() => {
    monitor.stop();
    fs.rmSync(watchDirectory, { recursive: true, force: true });
  });

  const call = (operation, ...args) => new Promise((resolve) => {
    monitor[operation](...args, (err, data) => resolve(err || data || 'done'));
  });
  const upload = (file, options) => call('writeStream', file, Readable.from([file]), { createFolders: true, ...options });
  const names = async (folder) => (await monitor.getFiles(folder)).map(({ name }) => name);

  test.each(NAMES)('uploads, lists, reads, moves and deletes %j', async (name) => {
    const folder = `${name}/${name}`;
    const file = `${folder}/${name}.nc`;
    const moved = `target/${name}.nc`;

    expect(await upload(file)).toBe('done');
    expect(await upload(file, { overwrite: false })).toMatchObject({ code: 'EEXIST' });
    expect((await names('')).sort()).toEqual([name, 'target'].sort());
    expect(await names(name)).toEqual([name]);
    expect(await names(folder)).toEqual([`${name}.nc`]);
    expect(await call('readFile', file)).toBe(file);

    expect(await call('renameFile', file, moved)).toBe('done');
    expect(await names(folder)).toEqual([]);
    expect(await names('target')).toEqual([`${name}.nc`]);

    expect(await call('deleteFile', moved)).toBe('done');
    expect(await names('target')).toEqual([]);
  });

  test('does not mix up names that a pattern would match', async () => {
    await upload('a*.nc');
    await upload('ab.nc');
    expect(await call('deleteFile', 'a*.nc')).toBe('done');
    expect(await names('')).toEqual(['ab.nc', 'target']);
  });

  // The limit is 255 bytes, not characters.
  test.each([
    ['a'.repeat(252)], ['部'.repeat(84)]
  ])('accepts a name of 255 bytes', async (stem) => {
    const file = `${stem}.nc`;
    expect(Buffer.byteLength(file)).toBe(255);
    expect(await upload(file)).toBe('done');
    expect(await upload(file)).toBe('done');
    expect(await call('renameFile', file, `target/${file}`)).toBe('done');
    expect(await call('deleteFile', `target/${file}`)).toBe('done');
  });

  test('refuses a longer name', async () => {
    const file = `${'a'.repeat(253)}.nc`;
    await upload('op1.nc');
    expect(await upload(file)).toMatchObject({ code: 'EINVALIDNAME', message: 'Name is too long' });
    expect(await upload(`${file}/op1.nc`)).toMatchObject({ code: 'EINVALIDNAME' });
    expect(await call('renameFile', 'op1.nc', file)).toMatchObject({ code: 'EINVALIDNAME' });
    expect(await call('renameFile', file, 'op2.nc')).toMatchObject({ code: 'EINVALIDNAME' });
    expect(await call('deleteFile', file)).toMatchObject({ code: 'EINVALIDNAME' });
    expect(await call('readFile', file)).toMatchObject({ code: 'EINVALIDNAME' });
    await expect(monitor.getFiles(file)).rejects.toMatchObject({ code: 'EINVALIDNAME' });
  });
});
