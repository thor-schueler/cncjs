/* eslint-env jest */
import fs from 'fs';
import os from 'os';
import path from 'path';
import monitor from '../index';

const wait = (ms) => new Promise(resolve => {
  setTimeout(resolve, ms);
});

describe('monitor change event', () => {
  let watchDirectory;
  let changes;
  const onChange = ({ file }) => changes.push(path.relative(watchDirectory, file));

  beforeEach(() => {
    watchDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'cncjs-change-'));
    changes = [];
    monitor.start({ watchDirectory });
    monitor.on('change', onChange);
  });

  afterEach(() => {
    monitor.removeListener('change', onChange);
    monitor.stop();
    fs.rmSync(watchDirectory, { recursive: true, force: true });
  });

  test('announces a file once, after a burst of writes', async () => {
    const file = path.join(watchDirectory, 'op1.nc');
    for (let i = 0; i < 10; ++i) {
      fs.appendFileSync(file, 'G0 X1\n');
      // eslint-disable-next-line no-await-in-loop
      await wait(20);
    }
    expect(changes).toEqual([]);
    await wait(500);
    expect(changes).toEqual(['op1.nc']);
  });

  test('announces changes that never pause within about two seconds', async () => {
    const file = path.join(watchDirectory, 'long.nc');
    const timer = setInterval(() => fs.appendFileSync(file, 'G0 X1\n'), 50);
    await wait(2500);
    clearInterval(timer);
    expect(changes).toContain('long.nc');
  });

  test('announces an upload under its final name only', async () => {
    await new Promise((resolve, reject) => {
      monitor.writeFile('op1.nc', 'G0 X1\n', {}, err => (err ? reject(err) : resolve()));
    });
    await wait(500);
    expect(changes).toEqual(['op1.nc']);
  });

  test('is not triggered by listing or reading', async () => {
    fs.writeFileSync(path.join(watchDirectory, 'op1.nc'), 'G0 X1\n');
    await wait(500);
    changes = [];
    await monitor.getFiles('');
    await new Promise(resolve => {
      monitor.readFile('op1.nc', resolve);
    });
    await wait(500);
    expect(changes).toEqual([]);
  });

  test('announces nothing after stopping', async () => {
    fs.writeFileSync(path.join(watchDirectory, 'op1.nc'), 'G0 X1\n');
    await wait(50);
    monitor.stop();
    await wait(500);
    expect(changes).toEqual([]);
  });
});
