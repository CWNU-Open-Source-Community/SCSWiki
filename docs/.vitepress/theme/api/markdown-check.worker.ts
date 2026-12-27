import { checkCommunityMarkdown, type MarkdownIssue } from '@scswiki/shared/community-markdown';

export type MarkdownWorkerRequest = {
  id: number;
  markdown: string;
  baseline?: string;
  options?: { eventPage?: boolean };
};

export type MarkdownWorkerResponse = {
  id: number;
  issues: MarkdownIssue[];
};

type WorkerScopeLike = {
  addEventListener: (
    type: 'message',
    listener: (event: MessageEvent<MarkdownWorkerRequest>) => void,
  ) => void;
  postMessage: (message: MarkdownWorkerResponse) => void;
};

const workerScope = globalThis as unknown as WorkerScopeLike;

workerScope.addEventListener('message', (event: MessageEvent<MarkdownWorkerRequest>) => {
  const { id, markdown, baseline = '', options = {} } = event.data;
  const issues = checkCommunityMarkdown(markdown, baseline, options);
  workerScope.postMessage({ id, issues });
});
