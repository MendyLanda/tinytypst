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
  /**
   * Use a much shorter representation of text that looks the same. By default,
   * the output is exactly that of Typst.
   */
  compact?: boolean;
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
  /** Export as PDF. Loads more code when it is first used. */
  pdf(options?: PdfOptions): Promise<Uint8Array>;
}

export interface PdfOptions {
  /** For example `['a-2b']`, `['ua-1']` or `['1.7']`. */
  standards?: string | string[];
  /** Whether to include tags for accessibility. Enabled by default. */
  tagged?: boolean;
}

export type FileData = string | Uint8Array | ArrayBuffer;
export type Input = string | { main: string };
type Awaitable<T> = T | Promise<T>;

export interface LoadOptions {
  /**
   * URL of the directory with the `.wasm` files and `packs/`. By default, the
   * one with this module. Not needed for what the other options provide.
   */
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
  /**
   * The source of the first document. What it most likely needs is then loaded
   * together with the compiler, which is faster.
   */
  document?: string;
  /** Set to `false` to only load resources that are known to be needed. */
  predict?: boolean;
  /**
   * Rarely used code is loaded in the background after the first compilation.
   * Set to `false` to only load it when it is needed.
   */
  background?: boolean;
  /**
   * For servers, which compile a different document each time. Drops cached
   * results after each compilation and export, and exports without temporarily
   * copying the memory. Editing a document is slower with this.
   */
  lowMemory?: boolean;
  /** Default options for rendering. */
  svg?: SvgOptions & { gap?: number };
  /** Values for `sys.inputs`. */
  inputs?: Record<string, string>;
  /** Enable Typst's experimental HTML export. */
  html?: boolean;
}

export class Typst {
  static load(options?: LoadOptions): Promise<Typst>;
  /**
   * Wait until all code for compiling is loaded, for example before going
   * offline. With `pdf`, also the code for exporting PDFs.
   */
  ready(options?: { pdf?: boolean }): Promise<void>;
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
