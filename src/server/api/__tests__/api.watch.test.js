/* eslint-env jest */
import monitor from '../../services/monitor';
import { getFiles, readFile, writeFile } from '../api.watch';

// babel-jest hoists this above the imports above.
jest.mock('../../services/monitor', () => ({
  __esModule: true,
  default: {
    getFiles: jest.fn(),
    readFile: jest.fn(),
    writeFile: jest.fn((file, data, callback) => callback(null)),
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
      { maxFileSize: expect.any(Number) },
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
    expect(monitor.writeFile).toHaveBeenCalledWith('program.nc', 'G0 X1\r\n', expect.any(Function));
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
    // System errors carry the full path on the server, which stays out of the answer.
    ['ENOENT', 'ENOENT: no such file, open \'/home/pi/watch/x\'', 404, 'File not found'],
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
