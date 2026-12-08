/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Where the live site loads its data from, ending in a slash. Unset, it loads `data/` beside the app. */
  readonly VITE_DATA_URL?: string;
}
