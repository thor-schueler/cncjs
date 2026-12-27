/* eslint-env jest */
import fs from 'fs';
import os from 'os';
import path from 'path';
import monitor from '../index';

describe('monitor.getFiles', () => {
  let sandbox;
  let watchDirectory;

  beforeAll(() => {
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'cncjs-list-'));
    watchDirectory = path.join(sandbox, 'watch');
    fs.mkdirSync(watchDirectory);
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

  afterEach(() => {
    fs.readdirSync(watchDirectory).forEach((name) => {
      fs.rmSync(path.join(watchDirectory, name), { recursive: true, force: true });
    });
  });

  afterAll(() => {
    monitor.stop();
    fs.rmSync(sandbox, { recursive: true, force: true });
  });

  const write = (file, contents = 'G0 X1\n') => {
    const target = path.join(watchDirectory, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  };
  const list = async (folder) => {
    const entries = await monitor.getFiles(folder);
    return entries.map(({ name, type }) => `${type} ${name}`).sort();
  };

  // The watcher reports a new folder without its contents, so a listing that
  // relied on it showed such a folder as empty.
  test('lists a folder tree that was just created', async () => {
    write('job/setup1/op1.nc');
    expect(await list('')).toEqual(['d job']);
    expect(await list('job')).toEqual(['d setup1']);
    expect(await list('job/setup1')).toEqual(['f op1.nc']);
  });

  test('follows a folder that is moved and a file that is removed', async () => {
    write('before/a.nc');
    write('before/b.nc');
    fs.renameSync(path.join(watchDirectory, 'before'), path.join(watchDirectory, 'after'));
    fs.unlinkSync(path.join(watchDirectory, 'after', 'b.nc'));
    expect(await list('')).toEqual(['d after']);
    expect(await list('after')).toEqual(['f a.nc']);
  });

  test('reports size and times', async () => {
    write('a.nc', '12345');
    const [entry] = await monitor.getFiles('');
    const stats = fs.statSync(path.join(watchDirectory, 'a.nc'));
    expect(entry).toEqual({
      name: 'a.nc',
      type: 'f',
      size: 5,
      atime: stats.atime,
      mtime: stats.mtime,
      ctime: stats.ctime
    });
  });

  test('accepts ./ and a trailing slash', async () => {
    write('parts/a.nc');
    expect(await list('./')).toEqual(['d parts']);
    expect(await list('./parts')).toEqual(['f a.nc']);
    expect(await list('parts/')).toEqual(['f a.nc']);
  });

  // The path used to be part of a glob pattern.
  test.each(['part [v2]', 'part {a,b}', 'part (1)', '!part', '#part'])('lists a folder named %p', async (folder) => {
    write(`${folder}/a.nc`);
    expect(await list(folder)).toEqual(['f a.nc']);
  });

  test('treats a wildcard as a plain name', async () => {
    write('parts/a.nc');
    await expect(monitor.getFiles('*')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  test('leaves out names that start with a dot', async () => {
    write('.a.nc.0123.tmp');
    write('.hidden/a.nc');
    write('a.nc');
    expect(await list('')).toEqual(['f a.nc']);
  });

  test('follows symbolic links and leaves out one that leads nowhere', async () => {
    const elsewhere = path.join(sandbox, 'elsewhere');
    fs.mkdirSync(elsewhere, { recursive: true });
    fs.writeFileSync(path.join(elsewhere, 'nas.nc'), 'G0');
    fs.symlinkSync(elsewhere, path.join(watchDirectory, 'nas'));
    fs.symlinkSync(path.join(elsewhere, 'nas.nc'), path.join(watchDirectory, 'link.nc'));
    fs.symlinkSync(path.join(elsewhere, 'gone.nc'), path.join(watchDirectory, 'broken.nc'));
    expect(await list('')).toEqual(['d nas', 'f link.nc']);
    expect(await list('nas')).toEqual(['f nas.nc']);
  });

  test('lists an empty folder as empty, but reports a missing one', async () => {
    fs.mkdirSync(path.join(watchDirectory, 'empty'));
    expect(await list('empty')).toEqual([]);
    await expect(monitor.getFiles('missing')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  test('reports a file as not a folder', async () => {
    write('a.nc');
    await expect(monitor.getFiles('a.nc')).rejects.toMatchObject({ code: 'ENOTDIR' });
  });

  test.each(['..', '../elsewhere', '/', '/parts', { path: '' }])('refuses %p', async (folder) => {
    await expect(monitor.getFiles(folder)).rejects.toMatchObject({ code: 'EINVALIDNAME' });
  });
});
