/* eslint-env jest */
import monitor from '../../services/monitor';
import {
  createFolder,
  deleteFile,
  deleteFolder,
  getFiles,
  getStatus,
  readFile,
  renameFile,
  renameFolder,
  writeFile
} from '../api.watch';

// babel-jest hoists this above the imports above.
jest.mock('../../services/monitor', () => ({
  __esModule: true,
  default: {
    isConfigured: jest.fn(),
    getFiles: jest.fn(),
    createFolder: jest.fn(async () => {}),
    renameFolder: jest.fn(async () => {}),
    deleteFolder: jest.fn(async () => {}),
    readFile: jest.fn(),
    renameFile: jest.fn((file, to, callback) => callback(null)),
    deleteFile: jest.fn((file, callback) => callback(null)),
    writeFile: jest.fn((file, data, options, callback) => callback(null)),
    writeStream: jest.fn((file, readable, options, callback) => callback(null))
  }
}));

// Minimal stand-ins for the two Express objects writeFile() touches. req.is()
// answers the way Express does: the matched type, or false.
const makeReq = ({ contentType, body = {}, query = {} }) => ({
  body,
  query,
  is: (type) => (contentType === type ? type : false)
});

const makeRes = () => {
  const res = { statusCode: 200, payload: undefined };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.send = (payload) => {
    res.payload = payload;
    return res;
  };
  return res;
};

describe('api.watch writeFile', () => {
  beforeEach(() => {
    monitor.writeFile.mockClear();
    monitor.writeStream.mockClear();
  });

  test('streams a body sent as application/octet-stream, naming it from the query', () => {
    const req = makeReq({ contentType: 'application/octet-stream', query: { file: 'program.nc' } });
    const res = makeRes();
    writeFile(req, res);

    expect(res.statusCode).toEqual(200);
    expect(res.payload).toEqual({ file: 'program.nc' });
    expect(monitor.writeStream).toHaveBeenCalledWith(
      'program.nc',
      req,
      { maxFileSize: expect.any(Number), overwrite: true, createFolders: false },
      expect.any(Function)
    );
    expect(monitor.writeFile).not.toHaveBeenCalled();
  });

  test('writes a JSON body through writeFile, unchanged', () => {
    const req = makeReq({ contentType: 'application/json', body: { file: 'program.nc', data: 'G0 X1\r\n' } });
    const res = makeRes();
    writeFile(req, res);

    expect(res.statusCode).toEqual(200);
    expect(res.payload).toEqual({ file: 'program.nc' });
    expect(monitor.writeFile).toHaveBeenCalledWith(
      'program.nc',
      'G0 X1\r\n',
      { overwrite: true, createFolders: false },
      expect.any(Function)
    );
    expect(monitor.writeStream).not.toHaveBeenCalled();
  });

  // An empty JSON body parses to an empty object, which is indistinguishable
  // from "body-parser produced nothing". Selecting on the content type keeps it
  // on the JSON path, so it still answers "No file specified" rather than
  // streaming an empty request to disk under the query string's name.
  test('an empty JSON body is not mistaken for a raw upload', () => {
    const req = makeReq({ contentType: 'application/json', body: {}, query: { file: 'program.nc' } });
    const res = makeRes();
    writeFile(req, res);

    expect(res.statusCode).toEqual(400);
    expect(res.payload).toEqual({ msg: 'No file specified' });
    expect(monitor.writeStream).not.toHaveBeenCalled();
    expect(monitor.writeFile).not.toHaveBeenCalled();
  });

  test('rejects an unsupported content type with 415', () => {
    const req = makeReq({ contentType: 'text/plain', query: { file: 'program.nc' } });
    const res = makeRes();
    writeFile(req, res);

    expect(res.statusCode).toEqual(415);
    expect(res.payload).toEqual({ msg: 'Unsupported content type' });
    expect(monitor.writeStream).not.toHaveBeenCalled();
    expect(monitor.writeFile).not.toHaveBeenCalled();
  });

  test('rejects a request with no content type at all', () => {
    const req = makeReq({ contentType: undefined, query: { file: 'program.nc' } });
    const res = makeRes();
    writeFile(req, res);

    expect(res.statusCode).toEqual(415);
  });

  test('requires a file name on each path', () => {
    const raw = makeRes();
    writeFile(makeReq({ contentType: 'application/octet-stream' }), raw);
    expect(raw.statusCode).toEqual(400);

    const json = makeRes();
    writeFile(makeReq({ contentType: 'application/json', body: { data: 'G0 X1' } }), json);
    expect(json.statusCode).toEqual(400);
  });
});

describe('api.watch readFile', () => {
  const readWith = (err, data) => {
    monitor.readFile.mockImplementationOnce((file, callback) => callback(err, data));
    const res = makeRes();
    readFile(makeReq({ query: { file: 'parts/op1.nc' } }), res);
    return res;
  };
  const errorWith = (code, message) => Object.assign(new Error(message), { code });

  test('answers with the file', () => {
    const res = readWith(null, 'G0 X1');
    expect(res.statusCode).toEqual(200);
    expect(res.payload).toEqual({ file: 'parts/op1.nc', data: 'G0 X1' });
  });

  test.each([
    ['EINVALIDNAME', 'Invalid file path', 400, 'Invalid file path'],
    ['ENOTCONFIGURED', 'Watch directory is not configured', 400, 'Watch directory is not configured'],
    ['ENOENT', 'File not found', 404, 'File not found'],
    // System errors carry the full path on the server, which stays out of the answer.
    ['EACCES', 'EACCES: permission denied, open \'/home/pi/watch/x\'', 500, 'Failed reading file'],
  ])('answers %s without revealing a server path', (code, message, status, msg) => {
    const res = readWith(errorWith(code, message));
    expect(res.statusCode).toEqual(status);
    expect(res.payload).toEqual({ msg });
  });
});

describe('api.watch getFiles', () => {
  const listWith = async (result, request = { query: { path: 'parts' } }) => {
    monitor.getFiles.mockImplementationOnce(() => result);
    const res = makeRes();
    await getFiles(makeReq(request), res);
    return res;
  };
  const errorWith = (code, message) => Object.assign(new Error(message), { code });

  test('answers with the folder and its entries', async () => {
    const files = [{ name: 'op1.nc', type: 'f' }];
    const res = await listWith(Promise.resolve(files));
    expect(monitor.getFiles).toHaveBeenLastCalledWith('parts');
    expect(res.statusCode).toEqual(200);
    expect(res.payload).toEqual({ path: 'parts', files });
  });

  test('lists the watch directory itself when no path is given', async () => {
    const res = await listWith(Promise.resolve([]), {});
    expect(monitor.getFiles).toHaveBeenLastCalledWith('');
    expect(res.payload).toEqual({ path: '', files: [] });
  });

  test.each([
    ['EINVALIDNAME', 'Invalid folder path', 400, 'Invalid folder path'],
    ['ENOTDIR', 'Not a folder', 400, 'Not a folder'],
    ['ENOENT', 'Folder not found', 404, 'Folder not found'],
    ['EACCES', 'EACCES: permission denied, scandir \'/home/pi/watch/x\'', 500, 'Failed listing folder'],
  ])('answers %s without revealing a server path', async (code, message, status, msg) => {
    const res = await listWith(Promise.reject(errorWith(code, message)));
    expect(res.statusCode).toEqual(status);
    expect(res.payload).toEqual({ msg });
  });
});

describe('api.watch options of writeFile', () => {
  const RAW = 'application/octet-stream';
  const JSON_TYPE = 'application/json';

  beforeEach(() => {
    monitor.writeFile.mockClear();
    monitor.writeStream.mockClear();
  });

  test.each([
    ['true', true], ['1', true], ['false', false], ['0', false]
  ])('reads %p from the query string as %p', (text, value) => {
    const query = { file: 'job/op1.nc', overwrite: text, createFolders: text };
    writeFile(makeReq({ contentType: RAW, query }), makeRes());
    expect(monitor.writeStream.mock.calls[0][2]).toMatchObject({ overwrite: value, createFolders: value });
  });

  test('reads them from a JSON body, not from its query string', () => {
    const body = { file: 'job/op1.nc', data: 'G0', overwrite: false, createFolders: true };
    writeFile(makeReq({ contentType: JSON_TYPE, body, query: { overwrite: 'true' } }), makeRes());
    expect(monitor.writeFile.mock.calls[0][2]).toEqual({ overwrite: false, createFolders: true });
  });

  test.each(['no', '', 'FALSE', ['true']])('refuses overwrite=%p instead of guessing', (overwrite) => {
    const res = makeRes();
    writeFile(makeReq({ contentType: RAW, query: { file: 'op1.nc', overwrite } }), res);
    expect(res.statusCode).toEqual(400);
    expect(monitor.writeStream).not.toHaveBeenCalled();
  });
});

describe('api.watch answers to failed changes', () => {
  const errorWith = (code, message) => Object.assign(new Error(message), { code });
  const cases = [
    ['ENOTCONFIGURED', 400], ['EINVALIDNAME', 400], ['ENOTFILE', 400], ['ENOTDIR', 400],
    ['ENOENT', 404], ['EEXIST', 409], ['ETOOLARGE', 413], ['EPARTIAL', 500]
  ];

  test.each(cases)('answers %s with %d and its message', (code, status) => {
    const err = errorWith(code, `about ${code}`);
    monitor.writeStream.mockImplementationOnce((file, readable, options, callback) => callback(err));
    monitor.renameFile.mockImplementationOnce((file, to, callback) => callback(err));
    monitor.deleteFile.mockImplementationOnce((file, callback) => callback(err));

    const requests = [
      [writeFile, makeReq({ contentType: 'application/octet-stream', query: { file: 'a.nc' } })],
      [renameFile, makeReq({ body: { file: 'a.nc', to: 'b/a.nc' } })],
      [deleteFile, makeReq({ body: { file: 'a.nc' } })]
    ];
    requests.forEach(([handler, req]) => {
      const res = makeRes();
      handler(req, res);
      expect(res.statusCode).toEqual(status);
      expect(res.payload).toEqual({ msg: `about ${code}` });
    });
  });

  test('keeps the server path of an unexpected error to itself', () => {
    monitor.deleteFile.mockImplementationOnce((file, callback) => {
      callback(errorWith('EACCES', 'EACCES: permission denied, unlink \'/home/pi/watch/a.nc\''));
    });
    const res = makeRes();
    deleteFile(makeReq({ body: { file: 'a.nc' } }), res);
    expect(res.statusCode).toEqual(500);
    expect(res.payload).toEqual({ msg: 'Failed deleting file' });
  });
});

describe('api.watch folders', () => {
  const send = async (handler, request) => {
    const res = makeRes();
    await handler(makeReq(request), res);
    return res;
  };

  beforeEach(() => {
    monitor.createFolder.mockClear();
    monitor.renameFolder.mockClear();
    monitor.deleteFolder.mockClear();
  });

  test('creates a folder, with the folders above it only when asked to', async () => {
    const res = await send(createFolder, { body: { folder: 'job/setup1' } });
    expect(res.payload).toEqual({ folder: 'job/setup1' });
    expect(monitor.createFolder).toHaveBeenLastCalledWith('job/setup1', { createFolders: false });

    await send(createFolder, { body: { folder: 'job/setup1', createFolders: true } });
    expect(monitor.createFolder).toHaveBeenLastCalledWith('job/setup1', { createFolders: true });
    await send(createFolder, { query: { folder: 'job/setup1', createFolders: 'true' } });
    expect(monitor.createFolder).toHaveBeenLastCalledWith('job/setup1', { createFolders: true });
  });

  test('moves and deletes a folder', async () => {
    const moved = await send(renameFolder, { body: { folder: 'job', to: 'done/job' } });
    expect(moved.payload).toEqual({ folder: 'done/job' });
    expect(monitor.renameFolder).toHaveBeenCalledWith('job', 'done/job');

    const deleted = await send(deleteFolder, { query: { folder: 'done/job' } });
    expect(deleted.payload).toEqual({ folder: 'done/job' });
    expect(monitor.deleteFolder).toHaveBeenCalledWith('done/job');
  });

  test('refuses incomplete requests and unclear options', async () => {
    const requests = [
      [createFolder, {}],
      [createFolder, { body: { folder: 'job', createFolders: 'yes' } }],
      [renameFolder, { body: { folder: 'job' } }],
      [renameFolder, { body: { to: 'job' } }],
      [deleteFolder, {}]
    ];
    for (const [handler, request] of requests) {
      // eslint-disable-next-line no-await-in-loop
      expect((await send(handler, request)).statusCode).toEqual(400);
    }
    expect(monitor.createFolder).not.toHaveBeenCalled();
    expect(monitor.renameFolder).not.toHaveBeenCalled();
    expect(monitor.deleteFolder).not.toHaveBeenCalled();
  });

  test.each([
    ['ENOTEMPTY', 409, 'about it'],
    ['EEXIST', 409, 'about it'],
    ['ENOENT', 404, 'about it'],
    ['ENOTDIR', 400, 'about it'],
    ['EXDEV', 400, 'about it'],
    ['EACCES', 500, 'Failed']
  ])('answers %s with %d', async (code, status, msg) => {
    const err = Object.assign(new Error('about it'), { code });
    monitor.createFolder.mockRejectedValueOnce(err);
    monitor.renameFolder.mockRejectedValueOnce(err);
    monitor.deleteFolder.mockRejectedValueOnce(err);
    for (const handler of [createFolder, renameFolder, deleteFolder]) {
      // eslint-disable-next-line no-await-in-loop
      const res = await send(handler, { body: { folder: 'job', to: 'done' } });
      expect(res.statusCode).toEqual(status);
      expect(res.payload.msg).toMatch(msg);
    }
  });
});

describe('api.watch getStatus', () => {
  test.each([true, false])('tells that folders are supported when configured is %p', (configured) => {
    monitor.isConfigured.mockReturnValueOnce(configured);
    const res = makeRes();
    getStatus(makeReq({}), res);
    expect(res.payload).toEqual({ configured, supportsFolders: true });
  });
});
