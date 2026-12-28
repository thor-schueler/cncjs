import { test, expect } from '../support/fixture.mjs';

// Works on the watch directory through the API, as another client would.
async function createWatchApi(page) {
  const { origin } = new URL(page.url());
  const signin = await page.request.post(`${origin}/api/signin`, { data: {} });
  const { token } = await signin.json();
  const send = async (method, path, data) => {
    const response = await page.request.fetch(`${origin}/api/watch/${path}`, {
      method,
      data,
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.ok(), `${method} ${path} ${JSON.stringify(data)}`).toBe(true);
  };
  return {
    read: async (file) => {
      const response = await page.request.get(`${origin}/api/watch/file?file=${encodeURIComponent(file)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      return response.ok() ? (await response.json()).data : null;
    },
    write: (file, data = 'G0 X1\n') => send('PUT', 'file', { file, data, createFolders: true }),
    createFolder: folder => send('PUT', 'folder', { folder }),
    renameFile: (file, to) => send('POST', 'file/rename', { file, to }),
    renameFolder: (folder, to) => send('POST', 'folder/rename', { folder, to }),
    deleteFile: file => send('DELETE', 'file', { file }),
    deleteFolder: folder => send('DELETE', 'folder', { folder }),
  };
}

async function openDialog(page, port) {
  const connection = page.getByRole('region', { name: 'Connection widget' });
  const portField = connection.locator('.form-group').filter({ hasText: 'Port' }).first();
  await portField.locator('.Select-control').click();
  await portField.getByRole('option', { name: port, exact: true }).click();
  await connection.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(connection.getByRole('button', { name: 'Close', exact: true })).toBeEnabled();

  const upload = page.getByRole('button', { name: 'Upload G-code' }).first();
  await upload.locator('xpath=following-sibling::*[1]//button | following-sibling::button[1]').first().click();
  await page.getByText('Browse...').click();
  await expect(page.getByText('Watch Directory', { exact: true }).last()).toBeVisible();
}

const rowOf = (page, name) => page.locator('tr[data-id]')
  .filter({ has: page.locator(`[title=${JSON.stringify(name)}]`) });
const clickName = (page, name) => rowOf(page, name).locator('td').first().click();
const namesIn = page => page.locator('tr[data-id] [title]').evaluateAll(cells => cells.map(cell => cell.title));
const isSelected = (page, name) => rowOf(page, name).evaluate(row => /selected/.test(row.className));

test('the watch directory keeps folders open and the selection when files change', async ({ cnc }) => {
  const { page } = cnc;
  const watch = await createWatchApi(page);
  await watch.write('job/s1/op1.nc');
  await watch.write('job/s1/op2.nc');
  await watch.write('other/a.nc');
  await watch.createFolder('empty');
  await openDialog(page, cnc.port);

  // A click on the name opens a folder, also an empty one
  await clickName(page, 'job');
  await clickName(page, 's1');
  await clickName(page, 'empty');
  await clickName(page, 'op2.nc');
  await expect.poll(() => namesIn(page)).toEqual(['empty', 'job', 's1', 'op1.nc', 'op2.nc', 'other']);
  await expect.poll(() => isSelected(page, 'op2.nc')).toBe(true);
  const load = page.getByRole('button', { name: 'Load G-code', exact: true });
  await expect(load).toBeEnabled();

  await watch.write('job/s1/op3.nc');
  await watch.write('empty/new.nc');
  await watch.renameFile('job/s1/op1.nc', 'job/s1/op0.nc');
  await expect.poll(() => namesIn(page))
    .toEqual(['empty', 'new.nc', 'job', 's1', 'op0.nc', 'op2.nc', 'op3.nc', 'other']);
  expect(await isSelected(page, 'op2.nc')).toBe(true);
  await expect(load).toBeEnabled();

  // A selected file that is gone is no longer offered for loading
  await watch.deleteFile('job/s1/op2.nc');
  await expect(rowOf(page, 'op2.nc')).toHaveCount(0);
  await expect(load).toBeDisabled();

  // An open folder that is moved away disappears; the others stay open
  await watch.renameFolder('job', 'other/job');
  await expect.poll(() => namesIn(page)).toEqual(['empty', 'new.nc', 'other']);
});

test('the watch directory opens, closes and deselects by clicking', async ({ cnc }) => {
  const { page } = cnc;
  const watch = await createWatchApi(page);
  await watch.write('job/op1.nc');
  await openDialog(page, cnc.port);
  const load = page.getByRole('button', { name: 'Load G-code', exact: true });

  await clickName(page, 'job');
  await expect(rowOf(page, 'op1.nc')).toBeVisible();
  await expect.poll(() => isSelected(page, 'job')).toBe(true);
  await clickName(page, 'job');
  await expect(rowOf(page, 'op1.nc')).toHaveCount(0);
  expect(await isSelected(page, 'job')).toBe(true);

  // The arrow toggles once, and so does a double click
  await rowOf(page, 'job').locator('.fa-chevron-right').click();
  await expect(rowOf(page, 'op1.nc')).toBeVisible();
  await rowOf(page, 'job').locator('.fa-chevron-down').click();
  await expect(rowOf(page, 'op1.nc')).toHaveCount(0);
  await rowOf(page, 'job').locator('td').first().dblclick();
  await expect(rowOf(page, 'op1.nc')).toBeVisible();

  await clickName(page, 'op1.nc');
  await expect(load).toBeEnabled();
  const list = await rowOf(page, 'op1.nc').boundingBox();
  await page.mouse.click(list.x + 40, list.y + list.height + 60);
  await expect(load).toBeDisabled();

  await rowOf(page, 'op1.nc').locator('td').first().dblclick();
  await expect(load).toHaveCount(0);
  await expect(page.getByText('job/op1.nc').first()).toBeAttached();
});

test('the watch directory loads a file whose path has special characters', async ({ cnc }) => {
  const { page } = cnc;
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const watch = await createWatchApi(page);
  const names = ['0.25" pocket', 'part [v2]', '100% #1', '<b>bold', '\'single\'', 'back`tick', 'Größe Ø6', '__proto__'];
  for (const name of names) {
    await watch.write(`${name}/${name}.nc`);
  }
  await openDialog(page, cnc.port);

  for (const name of names) {
    await clickName(page, name);
    await clickName(page, `${name}.nc`);
    await expect.poll(() => isSelected(page, `${name}.nc`)).toBe(true);
    await clickName(page, name);
    await expect(rowOf(page, `${name}.nc`)).toHaveCount(0);
  }
  await clickName(page, names[0]);
  await clickName(page, `${names[0]}.nc`);
  await page.getByRole('button', { name: 'Load G-code', exact: true }).click();
  await expect(page.getByText(`${names[0]}/${names[0]}.nc`).first()).toBeAttached();
  expect(errors).toEqual([]);
});

test('the watch directory uploads into the selected folder and asks before replacing', async ({ cnc }) => {
  const { page } = cnc;
  const watch = await createWatchApi(page);
  const folder = 'a&b "1"';
  await watch.write(`${folder}/kept.nc`, 'old');
  await watch.write(`${folder}/replaced.nc`, 'old');
  await watch.write('top.nc', 'old');
  await openDialog(page, cnc.port);

  const dialog = page.locator('table').filter({ hasText: 'Date modified' }).locator('xpath=../..');
  const chooseFiles = files => dialog.locator('input[type=file]')
    .setInputFiles(files.map(([name, text]) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) })));
  const message = dialog.getByRole('alert');
  const target = dialog.locator('strong').first();

  // Without a selection, uploads go to the top level
  await expect(target).toHaveText('Top level');
  await chooseFiles([['first.nc', 'G0 größer'], ['empty.nc', '']]);
  await expect(rowOf(page, 'first.nc')).toBeVisible();
  await expect(rowOf(page, 'empty.nc')).toBeVisible();
  expect(await watch.read('first.nc')).toBe('G0 größer');

  // Into the selected folder; those that exist are not touched before the answer
  await clickName(page, folder);
  await expect(target).toHaveText(folder);
  await chooseFiles([['new.nc', 'new'], ['kept.nc', 'new'], ['replaced.nc', 'new']]);
  await expect(message).toContainText(`Already in ${folder}: kept.nc, replaced.nc`);
  expect(await watch.read(`${folder}/new.nc`)).toBe('new');
  expect(await watch.read(`${folder}/kept.nc`)).toBe('old');
  await message.getByRole('button', { name: 'Keep existing' }).click();
  await expect(message).toHaveCount(0);
  expect(await watch.read(`${folder}/replaced.nc`)).toBe('old');

  // The answer applies to the folder of the upload, also if another one is selected by then
  await clickName(page, 'kept.nc');
  await expect(target).toHaveText(folder);
  await chooseFiles([['replaced.nc', 'new']]);
  await expect(message).toContainText('replaced.nc');
  await dialog.getByRole('button', { name: 'Use top level' }).click();
  await expect(target).toHaveText('Top level');
  await message.getByRole('button', { name: 'Replace' }).click();
  await expect(message).toHaveCount(0);
  await expect.poll(() => watch.read(`${folder}/replaced.nc`)).toBe('new');
  expect(await watch.read('replaced.nc')).toBe(null);
  expect(await watch.read(`${folder}/kept.nc`)).toBe('old');

  // A file cannot take the name of a folder
  await watch.createFolder('taken.nc');
  await chooseFiles([['taken.nc', 'new']]);
  await message.getByRole('button', { name: 'Replace' }).click();
  await expect(message).toContainText('Could not be uploaded:');
  await expect(message).toContainText('taken.nc (A folder of that name already exists)');
  await message.getByRole('button', { name: 'OK' }).click();
  await expect(message).toHaveCount(0);
});
