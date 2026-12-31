export interface Diagnostic {
  severity: 'error' | 'warning';
  message: string;
  hints: string[];
  /** The file, starting with `/` or `@namespace/name:version/`. */
  path?: string;
  /** Range in UTF-8 bytes. */
  start?: number;
  end?: number;
  /** One-based position of the start. */
  line?: number;
  column?: number;
}

export interface SvgOptions {
  /** Format the output for humans. */
  pretty?: boolean;
}

export interface Page {
  /** Size in points. */
  width: number;
  height: number;
  svg(options?: SvgOptions): string;
}

export interface Document {
  ok: boolean;
  diagnostics: Diagnostic[];
  /** Pages are rendered when `svg` is called, until the next compilation. */
  pages: Page[];
  /** All pages in a single SVG, separated by `gap` points. */
  svg(options?: SvgOptions & { gap?: number }): string;
}

export type FileData = string | Uint8Array | ArrayBuffer;
export type Input = string | { main: string };
type Awaitable<T> = T | Promise<T>;

export interface LoadOptions {
  /** URL of the directory with the `.wasm` files and `packs/`. */
  assets?: string | URL;
  /** The engine, if it shouldn't be loaded from `assets`. */
  wasm?: string | URL | Response | BufferSource | WebAssembly.Module;
  /** Provides project files that were not added with `setFile`. */
  readFile?(path: string): Awaitable<FileData | { directory: true } | null | undefined>;
  /** Provides the `.tar.gz` of a package like `@preview/cetz:0.4.0`. */
  loadPackage?(spec: string): Awaitable<Response | BodyInit | null>;
  /** Provides fonts and other resources from `packs/`. */
  loadResource?(name: string): Awaitable<FileData>;
  /** Provides the additional WebAssembly modules. */
  loadModule?(name: string): Awaitable<WebAssembly.Module>;
  /** Set to `false` to only load resources that are known to be needed. */
  predict?: boolean;
  /** Values for `sys.inputs`. */
  inputs?: Record<string, string>;
  /** Enable Typst's experimental HTML export. */
  html?: boolean;
}

export class Typst {
  static load(options?: LoadOptions): Promise<Typst>;
  configure(options: { inputs?: Record<string, string>; html?: boolean }): void;
  setFile(path: string, data: FileData): void;
  removeFile(path: string): void;
  addFont(data: FileData): number;
  preload(...names: string[]): Promise<void>;
  compile(input: Input, options?: { date?: Date | null }): Promise<Document>;
  compileHtml(
    input: Input,
    options?: { date?: Date | null; pretty?: boolean },
  ): Promise<{ ok: boolean; html?: string; diagnostics: Diagnostic[] }>;
}
