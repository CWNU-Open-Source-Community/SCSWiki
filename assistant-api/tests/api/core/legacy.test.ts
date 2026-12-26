// Run the original suite verbatim against the combined HTTP listener as well as its standalone entry.
import { vi } from 'vitest';
import type { AssistantApiServerOptions } from '../../../src/server';

vi.mock('../../../src/server', async () => {
  const { buildApp } = await import('../../../src/app');
  const { createAssistantRuntime } = await import('../../../src/assistant/runtime');
  const { readEnv } = await import('../../../src/env');
  return {
    async createAssistantApiServer(options: AssistantApiServerOptions) {
      const assistant = await createAssistantRuntime(options);
      const app = await buildApp({ assistant, env: readEnv({}) });
      await app.ready();
      return { ...assistant, server: app.server };
    },
  };
});
import '../../../../scripts/tests/assistant-server.test';
