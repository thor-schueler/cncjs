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
  await watch.write('top.nc');
  await openDialog(page, cnc.port);
  const load = page.getByRole('button', { name: 'Load G-code', exact: true });

  await clickName(page, 'job');
  await expect(rowOf(page, 'op1.nc')).toBeVisible();
  await expect.poll(() => isSelected(page, 'job')).toBe(true);
  await clickName(page, 'job');
  await expect(rowOf(page, 'op1.nc')).toHaveCount(0);
  expect(await isSelected(page, 'job')).toBe(true);

  // Opening a folder with the arrow selects it too
  const openArrow = name => rowOf(page, name).locator('.fa-chevron-right');
  const closeArrow = name => rowOf(page, name).locator('.fa-chevron-down');
  await clickName(page, 'top.nc');
  await expect.poll(() => isSelected(page, 'top.nc')).toBe(true);
  await openArrow('job').click();
  await expect(rowOf(page, 'op1.nc')).toBeVisible();
  await expect.poll(() => isSelected(page, 'job')).toBe(true);

  // Closing it with the arrow selects it only if the selection would be hidden
  await clickName(page, 'top.nc');
  await expect.poll(() => isSelected(page, 'top.nc')).toBe(true);
  await closeArrow('job').click();
  await expect(rowOf(page, 'op1.nc')).toHaveCount(0);
  expect(await isSelected(page, 'top.nc')).toBe(true);
  await openArrow('job').click();
  await clickName(page, 'op1.nc');
  await expect.poll(() => isSelected(page, 'op1.nc')).toBe(true);
  await closeArrow('job').click();
  await expect(rowOf(page, 'op1.nc')).toHaveCount(0);
  await expect.poll(() => isSelected(page, 'job')).toBe(true);

  // Opening it while it is selected keeps it selected
  await openArrow('job').click();
  await expect(rowOf(page, 'op1.nc')).toBeVisible();
  expect(await isSelected(page, 'job')).toBe(true);
  await closeArrow('job').click();
  await expect(rowOf(page, 'op1.nc')).toHaveCount(0);

  // A double click on the name toggles once
  await rowOf(page, 'job').locator('td').first().dblclick();
  await expect(rowOf(page, 'op1.nc')).toBeVisible();

  await clickName(page, 'op1.nc');
  await expect(load).toBeEnabled();
  const list = await rowOf(page, 'op1.nc').boundingBox();
  await page.mouse.click(list.x + 40, list.y + list.height + 90);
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

  const dialog = page.locator('table').filter({ hasText: 'Date modified' }).locator('xpath=../../..');
  const chooseFiles = files => dialog.locator('input[type=file]')
    .setInputFiles(files.map(([name, text]) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) })));
  const message = dialog.getByRole('alert');
  const breadcrumb = dialog.getByRole('navigation', { name: 'Target folder:' });
  const expectTarget = folder => expect(breadcrumb).toHaveText(['Watch Directory', ...folder.split('/').filter(Boolean)].join(''));

  // Without a selection, uploads go to the top level
  await expectTarget('');
  await chooseFiles([['first.nc', 'G0 größer'], ['empty.nc', '']]);
  await expect(rowOf(page, 'first.nc')).toBeVisible();
  await expect(rowOf(page, 'empty.nc')).toBeVisible();
  expect(await watch.read('first.nc')).toBe('G0 größer');

  // Into the selected folder; those that exist are not touched before the answer
  await clickName(page, folder);
  await expectTarget(folder);
  await chooseFiles([['new.nc', 'new'], ['kept.nc', 'new'], ['replaced.nc', 'new']]);
  await expect(message).toContainText(`Already in ${folder}: kept.nc, replaced.nc`);
  expect(await watch.read(`${folder}/new.nc`)).toBe('new');
  expect(await watch.read(`${folder}/kept.nc`)).toBe('old');
  await message.getByRole('button', { name: 'Keep existing' }).click();
  await expect(message).toHaveCount(0);
  expect(await watch.read(`${folder}/replaced.nc`)).toBe('old');

  // The answer applies to the folder of the upload, also if another one is selected by then
  await clickName(page, 'kept.nc');
  await expectTarget(folder);
  await chooseFiles([['replaced.nc', 'new']]);
  await expect(message).toContainText('replaced.nc');
  await breadcrumb.getByRole('button', { name: 'Watch Directory', exact: true }).click();
  await expectTarget('');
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

test('the watch directory creates and renames folders and files', async ({ cnc }) => {
  const { page } = cnc;
  const watch = await createWatchApi(page);
  await watch.write('job/s1/op1.nc', 'one');
  await watch.write('job/s1/op2.nc', 'two');
  for (let index = 0; index < 30; ++index) {
    await watch.createFolder(`folder ${index + 10}`);
  }
  await openDialog(page, cnc.port);

  const dialog = page.locator('table').filter({ hasText: 'Date modified' }).locator('xpath=../../..');
  const button = name => dialog.getByRole('button', { name, exact: true });
  const form = dialog.locator('form');
  const field = form.getByRole('textbox');
  const message = dialog.getByRole('alert');
  const breadcrumb = dialog.getByRole('navigation', { name: 'Target folder:' });
  const expectTarget = folder => expect(breadcrumb).toHaveText(['Watch Directory', ...folder.split('/').filter(Boolean)].join(''));
  const newRow = page.locator('tr[data-id="/"]');
  // The field has to be in the row, and must cover the name
  const expectFieldIn = row => expect.poll(async () => {
    const [fieldBox, rowBox] = [await field.boundingBox(), await row.boundingBox()];
    return Math.abs(fieldBox.y - rowBox.y) <= 1 && Math.abs(fieldBox.height - rowBox.height) <= 1;
  }).toBe(true);

  // Without a selection, a new folder goes to the top level. It is selected and scrolled into view.
  await expect(button('Rename')).toBeDisabled();
  await button('New folder').click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('New folder');
  await expectFieldIn(newRow);
  await page.keyboard.type('zz a&b "1"');
  await page.keyboard.press('Enter');
  await expect(form).toHaveCount(0);
  await expect(newRow).toHaveCount(0);
  await expectTarget('zz a&b "1"');
  await expect(rowOf(page, 'zz a&b "1"')).toBeInViewport();
  await breadcrumb.getByRole('button', { name: 'Watch Directory', exact: true }).click();

  // Into a closed folder, which is opened for it
  await page.locator('tr[data-id]').first().evaluate(row => {
    row.closest('table').parentElement.scrollTop = 0;
  });
  await expect.poll(async () => (await namesIn(page)).includes('job')).toBe(true);
  await rowOf(page, 'job').scrollIntoViewIfNeeded();
  await clickName(page, 'job');
  await expect(rowOf(page, 's1')).toBeVisible();
  await clickName(page, 'job');
  await expect(rowOf(page, 's1')).toHaveCount(0);
  await button('New folder').click();
  await expect(rowOf(page, 's1')).toBeVisible();
  await expectFieldIn(newRow);

  // Names that cannot be used
  await field.fill('..');
  await expect(button('Save')).toBeDisabled();
  await field.fill('a/b');
  await button('Save').click();
  await expect(message).toContainText('slash');
  await field.fill('s1');
  await expect(message).toHaveCount(0);
  await button('Save').click();
  await expect(message).toHaveText('A file or folder of that name already exists');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('s1');

  // What is being typed survives a change made by another client, and the field follows its row
  await field.fill('s2');
  await watch.write('a first.nc');
  await watch.write('job/other.nc');
  await expect(rowOf(page, 'other.nc')).toBeVisible();
  await expect(field).toHaveValue('s2');
  await expect(field).toBeFocused();
  await expectFieldIn(newRow);
  await newRow.evaluate(row => {
    row.closest('table').parentElement.scrollTop += 30;
  });
  await expectFieldIn(newRow);
  await button('Save').click();
  await expectTarget('job/s2');

  // Clicking elsewhere cancels, and still selects what is clicked
  await button('New folder').click();
  await expectFieldIn(newRow);
  await clickName(page, 'other.nc');
  await expect(form).toHaveCount(0);
  await expect(newRow).toHaveCount(0);
  await expect.poll(() => isSelected(page, 'other.nc')).toBe(true);

  // Renaming a folder keeps the folders in it open. Its whole name is selected in the field.
  await clickName(page, 's1');
  await expect(rowOf(page, 'op1.nc')).toBeVisible();
  await rowOf(page, 'job').locator('td').first().click();
  await expect(rowOf(page, 's1')).toHaveCount(0);
  await rowOf(page, 'job').locator('td').first().click();
  await expect(rowOf(page, 'op1.nc')).toBeVisible();
  await button('Rename').click();
  await expectFieldIn(rowOf(page, 'job'));
  await page.keyboard.type('Größe');
  await expect(field).toHaveValue('Größe');
  await page.keyboard.press('Enter');
  await expectTarget('Größe');
  await expect(rowOf(page, 'op1.nc')).toBeVisible();
  await expect(rowOf(page, 'job')).toHaveCount(0);
  await page.waitForTimeout(1000);
  expect(await isSelected(page, 'Größe')).toBe(true);
  await expect(rowOf(page, 'op1.nc')).toBeVisible();

  // Of a file name, the extension is not selected. Other files are not replaced.
  await clickName(page, 'op1.nc');
  await button('Rename').click();
  await page.keyboard.type('op2');
  await button('Save').click();
  await expect(message).toHaveText('A file or folder of that name already exists');
  await page.keyboard.press('Escape');
  await expect(form).toHaveCount(0);
  await expect(message).toHaveCount(0);
  await expect(page.getByText('Watch Directory', { exact: true }).last()).toBeVisible();
  await button('Rename').click();
  await page.keyboard.type('face');
  await page.keyboard.press('Enter');
  await expect.poll(() => rowOf(page, 'face.nc').count()).toBe(1);
  await expect.poll(() => isSelected(page, 'face.nc')).toBe(true);
  expect(await watch.read('Größe/s1/face.nc')).toBe('one');
  expect(await watch.read('Größe/s1/op2.nc')).toBe('two');
  expect(await watch.read('Größe/s1/op1.nc')).toBe(null);

  // The renamed file can be loaded from its new place
  await page.getByRole('button', { name: 'Load G-code', exact: true }).click();
  await expect(page.getByText('Größe/s1/face.nc').first()).toBeAttached();
});

test('the watch directory selects folders with the breadcrumb', async ({ cnc }) => {
  const { page } = cnc;
  const watch = await createWatchApi(page);
  await watch.write('job/s1/op1.nc');
  await watch.createFolder('job/s1/rough');
  for (let index = 0; index < 20; ++index) {
    await watch.write(`job/s1/part ${index + 10}.nc`);
  }
  await openDialog(page, cnc.port);

  const dialog = page.locator('table').filter({ hasText: 'Date modified' }).locator('xpath=../../..');
  const breadcrumb = dialog.getByRole('navigation', { name: 'Target folder:' });
  const level = folder => breadcrumb.getByRole('button', { name: folder, exact: true });

  const topName = breadcrumb.getByText('Watch Directory', { exact: true });

  // Nothing is selected: the top level is the target and there is nothing to click
  await expect(breadcrumb).toHaveText('Watch Directory');
  await expect(breadcrumb.getByRole('button')).toHaveCount(0);

  // Of a selected folder, the folders above it can be clicked
  await clickName(page, 'job');
  await clickName(page, 's1');
  await clickName(page, 'rough');
  await expect(breadcrumb).toHaveText('Watch Directoryjobs1rough');
  await expect(breadcrumb.getByRole('button')).toHaveText(['Watch Directory', 'job', 's1']);

  // Of a selected file, its folder too. The clicked folder is scrolled into view and stays open.
  await clickName(page, 'part 10.nc');
  await expect(breadcrumb).toHaveText('Watch Directoryjobs1');
  await expect(level('job/s1')).toBeVisible();
  await rowOf(page, 'part 10.nc').evaluate(row => {
    row.closest('table').parentElement.scrollTop = 10000;
  });
  await expect(rowOf(page, 'job')).not.toBeInViewport();
  await level('job/s1').click();
  await expect.poll(() => isSelected(page, 's1')).toBe(true);
  await expect(rowOf(page, 's1')).toBeInViewport();
  await expect(rowOf(page, 'op1.nc')).toBeAttached();
  await expect(level('job/s1')).toHaveCount(0);
  await level('job').click();
  await expect.poll(() => isSelected(page, 'job')).toBe(true);
  await expect(breadcrumb).toHaveText('Watch Directoryjob');

  // A long path stays on one line, and so does a long name in the list
  await watch.write(`job/${'long name '.repeat(20)}end/op1.nc`);
  await watch.createFolder(`job/${'long name '.repeat(20)}end/rough`);
  const height = async locator => (await locator.boundingBox()).height;
  const breadcrumbHeight = await height(breadcrumb);
  const longRow = page.locator('tr[data-id]', { hasText: 'long name' });
  await expect(longRow).toBeVisible();
  expect(await height(longRow)).toBe(await height(rowOf(page, 'job')));
  const dateHeader = await dialog.locator('th').nth(1).boundingBox();
  const dateColumn = await longRow.locator('td').nth(1).boundingBox();
  expect(Math.abs(dateHeader.x - dateColumn.x)).toBeLessThan(5);
  await longRow.locator('.fa-chevron-right').click();
  await clickName(page, 'rough');
  await expect(breadcrumb).toHaveText(/long name endrough$/);
  expect(await height(breadcrumb)).toBe(breadcrumbHeight);
  // The name of the top level gives way to the names of the folders, but it can still be clicked
  await expect(topName).toBeHidden();
  expect((await level('Watch Directory').boundingBox()).width).toBeGreaterThanOrEqual(36);
  const last = breadcrumb.locator('[aria-current]');
  expect(await last.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await level('job').click();
  await expect(topName).toBeVisible();

  // It has no effect while something is being named
  await dialog.getByRole('button', { name: 'Rename', exact: true }).click();
  await expect(level('Watch Directory')).toBeDisabled();
  await page.keyboard.press('Escape');

  await level('Watch Directory').click();
  await expect(breadcrumb).toHaveText('Watch Directory');
  await expect.poll(() => isSelected(page, 'job')).toBe(false);
});

test('the watch directory lines up names, icons and column headers', async ({ cnc }) => {
  const { page } = cnc;
  const watch = await createWatchApi(page);
  await watch.write('job1/op1.nc');
  await watch.createFolder('job2');
  await watch.write('top.nc');
  // The browser of the tests hides scrollbars. A border takes the space of a wide one.
  await page.addStyleTag({ content: '.infinite-tree-scroll { border-right: 17px solid gray; }' });
  await openDialog(page, cnc.port);

  const dialog = page.locator('table').filter({ hasText: 'Date modified' }).locator('xpath=../../..');
  const list = page.locator('.infinite-tree-scroll');
  expect(await list.evaluate(el => el.offsetWidth - el.clientWidth)).toBe(17);

  // Where the text of an element starts, without its padding
  const textStart = locator => locator.evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getBoundingClientRect().left;
  });
  const nameStart = name => textStart(rowOf(page, name).locator('span', { hasText: name }).last());
  const expectAligned = async () => {
    for (const column of [1, 2, 3]) {
      const header = await textStart(dialog.locator('th').nth(column));
      const cell = await textStart(rowOf(page, 'top.nc').locator('td').nth(column));
      expect(Math.abs(header - cell)).toBeLessThan(1);
    }
  };
  await expectAligned();
  await page.setViewportSize({ width: 700, height: 800 });
  await expect.poll(async () => (await list.boundingBox()).width).toBeLessThan(700);
  await expectAligned();
  // The last column is not cut off
  const lastCell = await rowOf(page, 'top.nc').locator('td').last().boundingBox();
  const listEnd = await list.evaluate(el => el.getBoundingClientRect().left + el.clientWidth);
  expect(lastCell.x + lastCell.width).toBeLessThanOrEqual(listEnd + 1);

  // An open folder, a closed one and a file on the same level
  await clickName(page, 'job1');
  await expect(rowOf(page, 'op1.nc')).toBeVisible();
  expect(await nameStart('job1')).toBe(await nameStart('job2'));
  expect(await nameStart('top.nc')).toBe(await nameStart('job2'));
});

test('the watch directory moves files and folders', async ({ cnc }) => {
  const { page } = cnc;
  const watch = await createWatchApi(page);
  await watch.write('job/s1/op1.nc', 'one');
  await watch.write('job/s1/op2.nc', 'two');
  await watch.write('done/a&b "1"/op1.nc', 'other');
  await watch.write('top.nc', 'top');
  await openDialog(page, cnc.port);

  const dialog = page.locator('table').filter({ hasText: 'Date modified' }).locator('xpath=../../..');
  const button = name => dialog.getByRole('button', { name, exact: true });
  const picker = dialog.locator('form');
  const folder = name => picker.getByRole('radio', { name });
  const arrow = name => picker.getByRole('button', { name, exact: true });
  const message = dialog.getByRole('alert');
  const breadcrumb = dialog.getByRole('navigation', { name: 'Target folder:' });

  // The open folders are open here too. Where it is now cannot be chosen.
  await expect(button('Move to…')).toBeDisabled();
  await clickName(page, 'job');
  await clickName(page, 's1');
  await clickName(page, 'op1.nc');
  await button('Move to…').click();
  await expect(picker).toContainText('Move op1.nc to:');
  await expect(picker.getByRole('radio')).toHaveCount(4);
  await expect(folder(/^s1/)).toBeDisabled();
  await expect(picker).toContainText('Already here');
  await expect(button('Move here')).toBeDisabled();
  await expect(button('Upload')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Load G-code', exact: true })).toBeDisabled();
  await expect(rowOf(page, 'op1.nc')).toBeHidden();

  // A name that is taken is refused, and another folder can be chosen
  await arrow('done').click();
  await folder('a&b "1"').check();
  await button('Move here').click();
  await expect(message).toHaveText('A file or folder of that name already exists');
  await expect(picker).toBeVisible();
  await folder('done').check();
  await expect(message).toHaveCount(0);
  await button('Move here').click();
  await expect(picker).toHaveCount(0);

  // It is shown and selected in the new folder, and the other folders stay open
  await expect(breadcrumb).toHaveText('Watch Directorydone');
  await expect.poll(() => isSelected(page, 'op1.nc')).toBe(true);
  await expect(rowOf(page, 'op2.nc')).toBeVisible();
  expect(await watch.read('done/op1.nc')).toBe('one');
  expect(await watch.read('job/s1/op1.nc')).toBe(null);
  expect(await watch.read('done/a&b "1"/op1.nc')).toBe('other');

  // A folder cannot be moved into itself. It stays open when it is moved.
  await rowOf(page, 's1').locator('.fa-chevron-down').click();
  await rowOf(page, 's1').locator('.fa-chevron-right').click();
  await expect.poll(() => isSelected(page, 's1')).toBe(true);
  await button('Move to…').click();
  await expect(picker).toContainText('Cannot be moved into itself');
  await expect(folder(/^s1/)).toBeDisabled();
  await expect(arrow('s1')).toHaveCount(0);
  await folder('Watch Directory').check();
  await page.keyboard.press('Enter');
  await expect(picker).toHaveCount(0);
  await expect(breadcrumb).toHaveText('Watch Directorys1');
  await expect(rowOf(page, 'op2.nc')).toBeVisible();
  expect(await watch.read('s1/op2.nc')).toBe('two');

  // Back and Escape change nothing
  await clickName(page, 'top.nc');
  await button('Move to…').click();
  await folder('job').check();
  await button('Back').click();
  await expect(picker).toHaveCount(0);
  await expect.poll(() => isSelected(page, 'top.nc')).toBe(true);
  await button('Move to…').click();
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await expect(rowOf(page, 'top.nc')).toBeVisible();
  expect(await watch.read('top.nc')).toBe('top');

  // It closes if another client removes what is to be moved
  await button('Move to…').click();
  await expect(picker).toBeVisible();
  await watch.deleteFile('top.nc');
  await expect(picker).toHaveCount(0);
});

test('the watch directory deletes files and empty folders', async ({ cnc }) => {
  const { page } = cnc;
  const watch = await createWatchApi(page);
  await watch.write('job/a&b "1".nc');
  await watch.write('job/op2.nc');
  await watch.write('top.nc');
  await openDialog(page, cnc.port);

  const dialog = page.locator('table').filter({ hasText: 'Date modified' }).locator('xpath=../../..');
  const button = name => dialog.getByRole('button', { name, exact: true });
  const prompt = dialog.getByRole('alert');
  const promptButton = name => prompt.getByRole('button', { name, exact: true });
  const breadcrumb = dialog.getByRole('navigation', { name: 'Target folder:' });

  await expect(dialog).toContainText('another computer on a network share');
  await expect(button('Delete')).toBeDisabled();

  // Nothing is deleted without a confirmation. Keeping the file has the focus.
  await clickName(page, 'job');
  await clickName(page, 'a&b "1".nc');
  await button('Delete').click();
  await expect(prompt).toContainText('Delete a&b "1".nc? This cannot be undone.');
  await expect(promptButton('Keep')).toBeFocused();
  await expect(button('Rename')).toBeDisabled();
  await page.keyboard.press('Enter');
  await expect(prompt).toHaveCount(0);
  await button('Delete').click();
  await page.keyboard.press('Escape');
  await expect(prompt).toHaveCount(0);
  await expect(breadcrumb).toBeVisible();

  // Selecting something else dismisses the question
  await button('Delete').click();
  await expect(prompt).toBeVisible();
  await clickName(page, 'op2.nc');
  await expect(prompt).toHaveCount(0);
  await expect.poll(() => isSelected(page, 'op2.nc')).toBe(true);
  expect(await watch.read('job/a&b "1".nc')).not.toBe(null);

  // A folder with something in it cannot be deleted
  await rowOf(page, 'job').locator('.fa-chevron-down').click();
  await expect.poll(() => isSelected(page, 'job')).toBe(true);
  await button('Delete').click();
  await expect(prompt).toContainText('job is not empty. Move or delete its contents first.');
  await expect(promptButton('Delete')).toHaveCount(0);
  await promptButton('OK').click();
  await expect(prompt).toHaveCount(0);

  // The folder of a deleted file is selected, so that it stays the target folder
  await rowOf(page, 'job').locator('.fa-chevron-right').click();
  for (const name of ['a&b "1".nc', 'op2.nc']) {
    await clickName(page, name);
    await button('Delete').click();
    await promptButton('Delete').click();
    await expect(prompt).toHaveCount(0);
    await expect(rowOf(page, name)).toHaveCount(0);
    await expect.poll(() => isSelected(page, 'job')).toBe(true);
    expect(await watch.read(`job/${name}`)).toBe(null);
  }

  // Now the folder can be deleted, unless something was added to it in the meantime
  await button('Delete').click();
  await expect(prompt).toContainText('Delete job? This cannot be undone.');
  await watch.write('job/new.nc');
  await promptButton('Delete').click();
  await expect(prompt).toContainText('Folder is not empty');
  await promptButton('OK').click();
  await expect(rowOf(page, 'new.nc')).toBeVisible();
  await watch.deleteFile('job/new.nc');
  await expect(rowOf(page, 'new.nc')).toHaveCount(0);
  await button('Delete').click();
  await promptButton('Delete').click();
  await expect(rowOf(page, 'job')).toHaveCount(0);
  await expect(breadcrumb).toHaveText('Watch Directory');
  await expect.poll(() => namesIn(page)).toEqual(['top.nc']);
});
