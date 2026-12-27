import { register } from 'tsx/esm/api';

// VitePress and the site's TS config must load in this isolate, including in Vitest.
register();
await import('./markdown-check.ts');
