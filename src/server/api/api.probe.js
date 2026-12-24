import isPlainObject from 'lodash/isPlainObject';
import uuid from 'uuid';
import {
  ERR_BAD_REQUEST,
  ERR_NOT_FOUND,
} from '../constants';
import { validateProbeProfile } from '../lib/probe/profiles';
import { validateProbeRoutine } from '../lib/probe/routines';
import config from '../services/configstore';

const CONFIG_KEY = 'probe.profiles';
const CONFIG_KEY_ROUTINES = 'probe.routines';

/**
 * @brief Reads a list of records from the configuration.
 * @param key - the key of the list
 * @return the records; entries without an ID (e.g. from a hand-edited .cncrc) are left out
 */
const getRecords = (key) => {
  const records = config.get(key, []);
  return (Array.isArray(records) ? records : []).filter(record => isPlainObject(record) && record.id);
};

const getProfiles = () => getRecords(CONFIG_KEY);

// A routine without a name cannot be compared with the name of another one
const getRoutines = () => getRecords(CONFIG_KEY_ROUTINES).filter(({ name }) => typeof name === 'string');

const sendNotFound = (res) => {
  res.status(ERR_NOT_FOUND).send({ msg: 'Not found' });
};

export const fetch = (req, res) => {
  res.send({ records: getProfiles() });
};

export const create = (req, res) => {
  const { profile, error } = validateProbeProfile(req.body);
  if (error) {
    res.status(ERR_BAD_REQUEST).send({ msg: error });
    return;
  }

  const record = { id: uuid.v4(), ...profile };
  config.set(CONFIG_KEY, [...getProfiles(), record]);

  res.send(record);
};

export const read = (req, res) => {
  const record = getProfiles().find(({ id }) => id === req.params.id);
  if (!record) {
    sendNotFound(res);
    return;
  }

  res.send(record);
};

export const update = (req, res) => {
  const profiles = getProfiles();
  const existing = profiles.find(({ id }) => id === req.params.id);
  if (!existing) {
    sendNotFound(res);
    return;
  }

  const { profile, error } = validateProbeProfile({ ...existing, ...req.body });
  if (error) {
    res.status(ERR_BAD_REQUEST).send({ msg: error });
    return;
  }

  const record = { id: existing.id, ...profile };
  config.set(CONFIG_KEY, profiles.map(item => ((item === existing) ? record : item)));

  res.send(record);
};

export const __delete = (req, res) => {
  const profiles = getProfiles();
  const remaining = profiles.filter(({ id }) => id !== req.params.id);
  if (remaining.length === profiles.length) {
    sendNotFound(res);
    return;
  }

  config.set(CONFIG_KEY, remaining);

  res.send({ id: req.params.id });
};

export const fetchRoutines = (req, res) => {
  res.send({ records: getRoutines() });
};

export const createRoutine = (req, res) => {
  const routines = getRoutines();
  const { routine, error } = validateProbeRoutine(req.body, { profiles: getProfiles(), otherRoutines: routines });
  if (error) {
    res.status(ERR_BAD_REQUEST).send({ msg: error });
    return;
  }

  const record = { id: uuid.v4(), ...routine };
  config.set(CONFIG_KEY_ROUTINES, [...routines, record]);

  res.send(record);
};

export const readRoutine = (req, res) => {
  const record = getRoutines().find(({ id }) => id === req.params.id);
  if (!record) {
    sendNotFound(res);
    return;
  }

  res.send(record);
};

// Replaces the routine, because a parameter or a work coordinate system that is left out has a meaning
export const updateRoutine = (req, res) => {
  const routines = getRoutines();
  const existing = routines.find(({ id }) => id === req.params.id);
  if (!existing) {
    sendNotFound(res);
    return;
  }

  const { routine, error } = validateProbeRoutine(req.body, {
    profiles: getProfiles(),
    otherRoutines: routines.filter(item => item !== existing),
  });
  if (error) {
    res.status(ERR_BAD_REQUEST).send({ msg: error });
    return;
  }

  const record = { id: existing.id, ...routine };
  config.set(CONFIG_KEY_ROUTINES, routines.map(item => ((item === existing) ? record : item)));

  res.send(record);
};

export const deleteRoutine = (req, res) => {
  const routines = getRoutines();
  const remaining = routines.filter(({ id }) => id !== req.params.id);
  if (remaining.length === routines.length) {
    sendNotFound(res);
    return;
  }

  config.set(CONFIG_KEY_ROUTINES, remaining);

  res.send({ id: req.params.id });
};
