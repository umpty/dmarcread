import type { Result } from './analyze.ts';
import { dropped, picked } from './files.ts';
import { show } from './render.ts';
import type { Input } from './run.ts';
import { trusted } from './trusted.ts';
import type { Message } from './work.ts';
import address from './work.ts?worker&url';

function find<T extends Element>(selector: string, type: new () => T): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) {
    throw new Error(`the page has no ${selector}`);
  }
  return element;
}

const results = find('#results', HTMLElement);
const status = find('#status', HTMLOutputElement);
const intake = find('#intake', HTMLElement);
const stop = find('#stop', HTMLButtonElement);
const folder = find('#folder', HTMLInputElement);
const files = find('#files', HTMLInputElement);

let worker: Worker | undefined;

function finish(text: string): void {
  worker?.terminate();
  worker = undefined;
  stop.hidden = true;
  intake.removeAttribute('aria-busy');
  status.value = text;
}

function start(inputs: readonly Input[]): void {
  worker?.terminate();
  results.replaceChildren();
  intake.removeAttribute('data-done');
  if (inputs.length === 0) {
    status.value = 'No files';
    return;
  }
  stop.hidden = false;
  intake.setAttribute('aria-busy', 'true');
  status.value = `Reading 0 of ${inputs.length.toLocaleString('en')}`;
  const own = new Worker(trusted.createScriptURL(address), { type: 'module' });
  worker = own;
  own.addEventListener('message', (event: MessageEvent<Message>) => {
    const message = event.data;
    if (message.type === 'progress') {
      status.value = `Reading ${message.done.toLocaleString('en')} of ${message.total.toLocaleString('en')}`;
    } else if (message.type === 'done') {
      finish('');
      intake.setAttribute('data-done', '');
      display(message.views);
    } else {
      finish(`Failed: ${message.message}`);
    }
  });
  own.addEventListener('error', () => finish('The reader stopped'));
  own.postMessage(inputs);
}

function display(views: readonly Result[]): void {
  show(
    results,
    views,
    { days: views[0]?.days ?? 0, choices: new Map() },
    Math.floor(Date.now() / 1000),
  );
}

stop.addEventListener('click', () => finish('Stopped'));
find('#choose-folder', HTMLButtonElement).addEventListener('click', () => folder.click());
find('#choose-files', HTMLButtonElement).addEventListener('click', () => files.click());
for (const input of [folder, files]) {
  input.addEventListener('change', () => {
    if (input.files !== null) {
      start(picked(input.files));
    }
    input.value = '';
  });
}

const target = find('#drop', HTMLElement);
target.addEventListener('dragover', (event) => {
  event.preventDefault();
  target.setAttribute('data-over', '');
});
target.addEventListener('dragleave', () => target.removeAttribute('data-over'));
target.addEventListener('drop', (event) => {
  event.preventDefault();
  target.removeAttribute('data-over');
  if (event.dataTransfer !== null) {
    dropped(event.dataTransfer.items).then(start, (error: unknown) =>
      finish(`Failed: ${error instanceof Error ? error.message : 'unknown error'}`),
    );
  }
});
