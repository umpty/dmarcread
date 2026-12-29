import { expect, test, vi } from 'vitest';
import markup from '../../index.html?raw';
import { aligned, bytes, scenario, xml } from '../support/generate.ts';

document.body.replaceWith(new DOMParser().parseFromString(markup, 'text/html').body);
await import('../../src/main.ts');

const get = <T extends Element>(selector: string, type: new () => T): T => {
  const found = document.querySelector(selector);
  if (!(found instanceof type)) {
    throw new Error(`no ${selector}`);
  }
  return found;
};

function choose(input: HTMLInputElement, ...files: File[]): void {
  const transfer = new DataTransfer();
  for (const file of files) {
    transfer.items.add(file);
  }
  input.files = transfer.files;
  input.dispatchEvent(new Event('change'));
}

test('the buttons open the pickers, and no files says so', () => {
  const folder = get('#folder', HTMLInputElement);
  const open = vi.spyOn(folder, 'click').mockImplementation(() => undefined);
  get('#choose-folder', HTMLButtonElement).click();
  expect(open).toHaveBeenCalledOnce();
  const files = get('#files', HTMLInputElement);
  const openFiles = vi.spyOn(files, 'click').mockImplementation(() => undefined);
  get('#choose-files', HTMLButtonElement).click();
  expect(openFiles).toHaveBeenCalledOnce();
  choose(files);
  expect(get('#status', HTMLOutputElement).value).toBe('No files');
});

test('files that are picked are read in a worker and shown', async () => {
  choose(get('#files', HTMLInputElement), new File([bytes(xml({ rows: [aligned] }))], 'a.xml'));
  await vi.waitFor(
    () => expect(get('#results', HTMLElement).textContent).toContain('1 read, 0 double'),
    { timeout: 60_000 },
  );
  expect(get('#status', HTMLOutputElement).value).toBe('');
  expect(get('#stop', HTMLButtonElement).hidden).toBe(true);
  expect(get('#intake', HTMLElement).hasAttribute('aria-busy')).toBe(false);
}, 120_000);

test('a drop shows over the area while dragging, and is read when it lands', {
  timeout: 120_000,
}, async () => {
  const area = get('#drop', HTMLElement);
  area.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true }));
  expect(area.hasAttribute('data-over')).toBe(true);
  area.dispatchEvent(new DragEvent('dragleave', { bubbles: true }));
  expect(area.hasAttribute('data-over')).toBe(false);
  const transfer = new DataTransfer();
  transfer.items.add(new File([bytes(xml({ id: 'drop', rows: [aligned] }))], 'drop.xml'));
  area.dispatchEvent(
    new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }),
  );
  await vi.waitFor(() => expect(get('#results', HTMLElement).textContent).toContain('drop.xml'), {
    timeout: 60_000,
  });
});

test('a run can be stopped, and nothing is shown for it', async () => {
  const { files } = await scenario({
    days: 30,
    receivers: ['receiver-a.test', 'receiver-b.test', 'receiver-c.test', 'receiver-d.test'],
  });
  choose(get('#files', HTMLInputElement), ...files.map(({ name, data }) => new File([data], name)));
  const stop = get('#stop', HTMLButtonElement);
  expect(stop.hidden).toBe(false);
  expect(get('#intake', HTMLElement).getAttribute('aria-busy')).toBe('true');
  stop.click();
  expect(get('#status', HTMLOutputElement).value).toBe('Stopped');
  expect(stop.hidden).toBe(true);
  expect(get('#results', HTMLElement).childElementCount).toBe(0);
});
