import settings from '../config/settings';
import logger from '../lib/logger';
import monitor from '../services/monitor';
import {
  ERR_BAD_REQUEST,
  ERR_NOT_FOUND,
  ERR_CONFLICT,
  ERR_PAYLOAD_TOO_LARGE,
  ERR_UNSUPPORTED_MEDIA_TYPE,
  ERR_INTERNAL_SERVER_ERROR
} from '../constants';

const log = logger('api:watch');

// The monitor tags its errors with a `code`; anything else is unexpected and
// becomes a 500.
const statusForError = (err) => {
  switch (err && err.code) {
  case 'ENOTCONFIGURED':
  case 'EINVALIDNAME':
  case 'ENOTFILE':
  case 'ENOTDIR':
  case 'EXDEV':
    return ERR_BAD_REQUEST;
  case 'ENOENT':
    return ERR_NOT_FOUND;
  case 'EEXIST':
  case 'ENOTEMPTY':
    return ERR_CONFLICT;
  case 'ETOOLARGE':
    return ERR_PAYLOAD_TOO_LARGE;
  case 'EPARTIAL':
  default:
    return ERR_INTERNAL_SERVER_ERROR;
  }
};

/**
 * @brief Answers a request with an error of the monitor. An unexpected error is logged and answered
 *   with a general message, because its own message can carry a path on the server.
 * @param res - the response
 * @param err - the error
 * @param message - the general message, e.g. 'Failed reading file'
 */
const sendError = (res, err, message) => {
  const status = statusForError(err);
  const isUnexpected = status === ERR_INTERNAL_SERVER_ERROR && err.code !== 'EPARTIAL';
  if (isUnexpected) {
    log.error(`${message}: ${err.message}`);
  }
  res.status(status).send({ msg: isUnexpected ? message : err.message });
};

/**
 * @brief Reads an option that is either on or off from a request.
 * @param value - the value from a JSON body or, as text, from the query string
 * @param defaultValue - the result when the request does not have the option
 * @return true or false, or null if the value is neither
 */
const parseBooleanOption = (value, defaultValue) => {
  if (value === undefined) {
    return defaultValue;
  }
  if (value === true || value === 'true' || value === '1') {
    return true;
  }
  if (value === false || value === 'false' || value === '0') {
    return false;
  }
  return null;
};

/**
 * @brief Tells a client whether there is a watch directory, and what this version of cncjs can do
 *   with it. `supportsFolders` covers changing files in subfolders as well as creating, moving and
 *   deleting folders. Earlier versions do not send it, so a client can hide these actions there.
 */
export const getStatus = (req, res) => {
  res.send({
    configured: monitor.isConfigured(),
    supportsFolders: true
  });
};

export const getFiles = async (req, res) => {
  const path = req.body.path || req.query.path || '';

  try {
    const files = await monitor.getFiles(path);
    res.send({ path: path, files: files });
  } catch (err) {
    sendError(res, err, 'Failed listing folder');
  }
};

export const readFile = (req, res) => {
  const file = req.body.file || req.query.file || '';

  monitor.readFile(file, (err, data) => {
    if (err) {
      sendError(res, err, 'Failed reading file');
      return;
    }

    res.send({ file: file, data: data });
  });
};

export const writeFile = (req, res) => {
  // The upload kind is taken from the content type rather than inferred from
  // whether body-parser produced anything: an empty JSON body (`{}`) parses to
  // an empty object, which is indistinguishable from "not parsed" and would
  // otherwise be streamed to disk instead of answering "No file specified".
  const isRawUpload = req.is('application/octet-stream');
  const isJSON = req.is('application/json');

  if (!isRawUpload && !isJSON) {
    res.status(ERR_UNSUPPORTED_MEDIA_TYPE).send({
      msg: 'Unsupported content type'
    });
    return;
  }

  // A raw upload carries only the file's bytes, so its name and options come
  // from the query string.
  const params = isRawUpload ? req.query : req.body;
  const file = params.file || '';

  if (!file) {
    res.status(ERR_BAD_REQUEST).send({
      msg: 'No file specified'
    });
    return;
  }

  // An option that is not understood is refused: taking it for its default could
  // replace a file that the client wanted to keep.
  const overwrite = parseBooleanOption(params.overwrite, true);
  const createFolders = parseBooleanOption(params.createFolders, false);
  if (overwrite === null || createFolders === null) {
    res.status(ERR_BAD_REQUEST).send({
      msg: 'overwrite and createFolders must be true or false'
    });
    return;
  }

  const done = (err) => {
    if (err) {
      sendError(res, err, 'Failed writing file');
      return;
    }

    res.send({ file });
  };

  if (isRawUpload) {
    const { maxFileSize } = settings.middleware.upload;
    monitor.writeStream(file, req, { maxFileSize, overwrite, createFolders }, done);
    return;
  }

  monitor.writeFile(file, req.body.data || '', { overwrite, createFolders }, done);
};

export const renameFile = (req, res) => {
  const file = req.body.file || req.query.file || '';
  const to = req.body.to || req.query.to || '';

  if (!file || !to) {
    res.status(ERR_BAD_REQUEST).send({
      msg: 'No file specified'
    });
    return;
  }

  monitor.renameFile(file, to, (err) => {
    if (err) {
      sendError(res, err, 'Failed renaming file');
      return;
    }

    res.send({ file: to });
  });
};

export const deleteFile = (req, res) => {
  const file = req.body.file || req.query.file || '';

  if (!file) {
    res.status(ERR_BAD_REQUEST).send({
      msg: 'No file specified'
    });
    return;
  }

  monitor.deleteFile(file, (err) => {
    if (err) {
      sendError(res, err, 'Failed deleting file');
      return;
    }

    res.send({ file: file });
  });
};

export const createFolder = async (req, res) => {
  const folder = req.body.folder || req.query.folder || '';
  const createFolders = parseBooleanOption(req.body.createFolders ?? req.query.createFolders, false);

  if (!folder) {
    res.status(ERR_BAD_REQUEST).send({
      msg: 'No folder specified'
    });
    return;
  }
  if (createFolders === null) {
    res.status(ERR_BAD_REQUEST).send({
      msg: 'createFolders must be true or false'
    });
    return;
  }

  try {
    await monitor.createFolder(folder, { createFolders });
    res.send({ folder });
  } catch (err) {
    sendError(res, err, 'Failed creating folder');
  }
};

export const renameFolder = async (req, res) => {
  const folder = req.body.folder || req.query.folder || '';
  const to = req.body.to || req.query.to || '';

  if (!folder || !to) {
    res.status(ERR_BAD_REQUEST).send({
      msg: 'No folder specified'
    });
    return;
  }

  try {
    await monitor.renameFolder(folder, to);
    res.send({ folder: to });
  } catch (err) {
    sendError(res, err, 'Failed renaming folder');
  }
};

export const deleteFolder = async (req, res) => {
  const folder = req.body.folder || req.query.folder || '';

  if (!folder) {
    res.status(ERR_BAD_REQUEST).send({
      msg: 'No folder specified'
    });
    return;
  }

  try {
    await monitor.deleteFolder(folder);
    res.send({ folder });
  } catch (err) {
    sendError(res, err, 'Failed deleting folder');
  }
};
