declare module '*?url' {
  const url: string;
  export default url;
}
declare const __PDF_DEV_ROOT__: string;

declare module '*.vue' {
  import type { DefineComponent } from 'vue';

  const component: DefineComponent<Record<string, never>, Record<string, never>, unknown>;
  export default component;
}

declare module 'markdown-it-katex';

interface ImportMetaEnv {
  readonly DEV: boolean;
  readonly VITE_SCS_ASSISTANT_API_BASE?: string;
  readonly VITE_SCS_API_MOCK?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
declare module '@localSearchIndex' {
  const loaders: Record<string, () => Promise<{ default: string }>>;
  export default loaders;
}
