/** App version from package.json, injected by Vite (vite.config.ts). */
declare const __APP_VERSION__: string;

interface ImportMetaEnv {
  /** Track Builder's Supabase project. Without both, cloud accounts are off. */
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
}
interface ImportMeta { readonly env: ImportMetaEnv }
