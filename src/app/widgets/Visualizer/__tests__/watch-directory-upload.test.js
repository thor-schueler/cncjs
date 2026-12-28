/* eslint-env jest */
import { uploadFiles } from '../watch-directory-upload';

const file = (name, size = 100) => ({ name, size });
const upload = (loaded) => ({ direction: 'upload', loaded });

describe('uploadFiles', () => {
  test('uploads every file and reports nothing when all goes well', async () => {
    const files = [file('a.nc'), file('b.nc')];
    const uploadFile = jest.fn(() => Promise.resolve());
    const result = await uploadFiles(files, { overwrite: false, uploadFile, onProgress: () => {} });
    expect(uploadFile.mock.calls.map(([uploaded]) => uploaded)).toEqual(files);
    expect(result).toEqual({ existing: [], failed: [] });
  });

  test('tells existing files from failed ones, and uploads the others', async () => {
    const [good, first, second, large, offline] = ['good', 'first', 'second', 'large', 'offline'].map(name => file(name));
    const responses = new Map([
      [first, { status: 409, body: { msg: 'exists' } }],
      [second, { status: 409, body: { msg: 'exists' } }],
      [large, { status: 413, body: { msg: 'File is too large' } }],
      [offline, undefined]
    ]);
    const uploaded = [];
    const uploadFile = (item) => {
      if (responses.has(item)) {
        // The answers arrive in the opposite order
        return new Promise((resolve, reject) => {
          setTimeout(() => reject(responses.get(item)), item === first ? 20 : 0);
        });
      }
      uploaded.push(item);
      return Promise.resolve();
    };
    const result = await uploadFiles([first, large, good, second, offline], { overwrite: false, uploadFile, onProgress: () => {} });
    expect(uploaded).toEqual([good]);
    expect(result.existing).toEqual([first, second]);
    expect(result.failed).toEqual([{ file: large, message: 'File is too large' }, { file: offline, message: '' }]);
  });

  test('treats a conflict as a failure when files are replaced', async () => {
    const item = file('job');
    const uploadFile = () => Promise.reject({ status: 409, body: { msg: 'A folder of that name already exists' } }); // eslint-disable-line prefer-promise-reject-errors
    expect(await uploadFiles([item], { overwrite: true, uploadFile, onProgress: () => {} }))
      .toEqual({ existing: [], failed: [{ file: item, message: 'A folder of that name already exists' }] });
  });

  test('reports the progress weighted by size, and ignores that of the answer', async () => {
    const progress = [];
    const uploadFile = (item, onProgress) => {
      onProgress(upload(item.size / 2));
      onProgress({ direction: 'download', loaded: 1000 });
      onProgress(upload(item.size + 50)); // the request is larger than the file
      return Promise.resolve();
    };
    await uploadFiles([file('small', 100), file('large', 300)], { overwrite: false, uploadFile, onProgress: value => progress.push(value) });
    expect(progress).toEqual([13, 25, 63, 100]);
  });

  test('reports an empty file as complete', async () => {
    const progress = [];
    await uploadFiles([file('empty', 0)], {
      overwrite: false,
      uploadFile: (item, onProgress) => Promise.resolve(onProgress(upload(0))),
      onProgress: value => progress.push(value)
    });
    expect(progress).toEqual([100]);
  });
});
