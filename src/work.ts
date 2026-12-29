import type { Result } from './analyze.ts';
import { type Input, run } from './run.ts';

export type Message =
  | { readonly type: 'progress'; readonly done: number; readonly total: number }
  | { readonly type: 'done'; readonly views: readonly Result[] }
  | { readonly type: 'error'; readonly message: string };

addEventListener('message', (event: MessageEvent<readonly Input[]>) => {
  const post = (message: Message) => postMessage(message);
  run(event.data, (done, total) => post({ type: 'progress', done, total })).then(
    (views) => post({ type: 'done', views }),
    (error: unknown) =>
      post({ type: 'error', message: error instanceof Error ? error.message : 'unknown error' }),
  );
});
