/* eslint-env jest */
import { renderToStaticMarkup } from 'react-dom/server';
import api from 'app/api';
import Wizard from '../Wizard';
import { createProfile } from '../wizardHelpers';

jest.mock('app/api', () => ({ probeProfiles: {}, probeRoutines: {} }));
jest.mock('app/components/Space', () => 'span');
jest.mock('app/components/Tooltip', () => ({ Infotip: 'span' }));
jest.mock('app/lib/i18n', () => ({
  _: (text, values = {}) => text.replace(/{{(\w+)}}/g, (_match, name) => values[name])
}));
jest.mock('app/lib/log', () => ({}));
jest.mock('../index.styl', () => ({}));
jest.mock('../EditProfile', () => 'div');
jest.mock('../EditRoutine', () => 'div');

const profiles = [
  { ...createProfile('touch-plate'), id: 'plate', name: 'Plate', isTestRequired: false },
  { ...createProfile('3d-probe'), id: 'probe', name: '3D probe' }
];
const ROUTINE = {
  id: 'vise',
  name: 'Vise',
  operation: 'edge',
  profileId: 'probe',
  params: { side: 'right', workPosition: 5, isMeasureOnly: false },
  wcs: 'G55'
};

// Mounts the wizard without a DOM, which the tests of this repository do not have
const mount = (routine) => {
  const onSelect = jest.fn();
  const wizard = new Wizard({
    config: { get: (_key, defaultValue) => defaultValue }, units: 'mm', canClick: true, isProbeActive: null, wcs: 'G54', onSelect
  });
  wizard.setState = (update) => {
    Object.assign(wizard.state, (typeof update === 'function') ? update(wizard.state) : update);
  };
  wizard.setState({ profiles, routines: [routine] });
  return { wizard, onSelect };
};

const findProbeButton = (element) => {
  if (!element || !element.props) {
    return null;
  }
  if (element.type === 'button' && element.props.children === 'Probe') {
    return element;
  }
  return [].concat(element.props.children).flat(Infinity).reduce((found, child) => found || findProbeButton(child), null);
};
const clickProbe = (wizard) => findProbeButton(wizard.render()).props.onClick();

test('a selected routine runs as it was saved', () => {
  const { wizard, onSelect } = mount(ROUTINE);

  wizard.selectRoutine('vise');
  clickProbe(wizard);

  const { operation, profileId, params, wcs } = ROUTINE;
  expect(onSelect).toHaveBeenCalledWith({ operation, profileId, params, wcs, routineName: 'Vise' });
  expect(renderToStaticMarkup(wizard.render())).not.toContain('differ from the saved routine');
});

test('shows that the values were changed, and no longer names the routine', () => {
  const { wizard, onSelect } = mount(ROUTINE);
  wizard.selectRoutine('vise');

  wizard.setParam('zeroOffset', 1);
  clickProbe(wizard);

  expect(renderToStaticMarkup(wizard.render())).toContain('differ from the saved routine');
  expect(onSelect.mock.calls[0][0]).not.toHaveProperty('routineName');
});

test.each([
  ['was deleted', { ...ROUTINE, profileId: 'deleted' }],
  ['is not used for the operation', { ...ROUTINE, operation: 'bore', profileId: 'plate', params: { axes: 'xy', diameter: 20 } }]
])('does not run a routine with another probe if its own %s', (_name, routine) => {
  const { wizard, onSelect } = mount(routine);

  wizard.selectRoutine('vise');

  expect(findProbeButton(wizard.render())).toBeNull();
  expect(renderToStaticMarkup(wizard.render())).toContain('Choose another probe.');

  wizard.setState({ profileId: 'probe' });
  clickProbe(wizard);
  expect(onSelect.mock.calls[0][0]).toMatchObject({ operation: routine.operation, profileId: 'probe' });
});

test('without a routine, the active work coordinate system is set again', () => {
  const { wizard, onSelect } = mount(ROUTINE);
  wizard.selectRoutine('vise');

  wizard.selectRoutine('');
  clickProbe(wizard);

  expect(onSelect.mock.calls[0][0]).not.toHaveProperty('wcs');
  expect(onSelect.mock.calls[0][0].params.side).toBe('right');
});

test('a new routine can run at once, also with the probe that was not selected by the user', async () => {
  const { wizard, onSelect } = mount(ROUTINE);
  const routine = { name: 'Top', operation: 'z', profileId: 'plate', params: { workPosition: 0, isMeasureOnly: false } };
  api.probeRoutines.create = () => Promise.resolve({ body: { id: 'top', ...routine } });
  api.probeRoutines.fetch = () => Promise.resolve({ body: { records: [ROUTINE, { id: 'top', ...routine }] } });
  api.probeProfiles.fetch = () => Promise.resolve({ body: { records: profiles } });

  await wizard.saveRoutine(routine);
  clickProbe(wizard);

  expect(onSelect.mock.calls[0][0]).toEqual({ ...routine, name: undefined, routineName: 'Top' });
});
