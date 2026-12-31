export interface Diagnostic {
  severity: 'error' | 'warning';
  message: string;
  hints: string[];
  /** The file, starting with `/` or `@namespace/name:version/`. */
  path?: string;
  /** The range in the file, as indices of a JavaScript string. */
  start?: number;
  end?: number;
  /** The same as lines and columns, starting at 1. */
  line?: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
}

export interface SvgOptions {
  /** Format the output for humans. */
  pretty?: boolean;
  /**
   * A shorter representation of text that looks the same. Enabled by default.
   * With `false`, the output is exactly that of Typst.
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
/** The source, or the path of the main file. */
export type Input = string | { main: string };
/**
 * Files by path. Other objects than those with binary data are written as JSON.
 * Files that are `null` or `undefined` don't exist.
 */
export type Files = Record<string, FileData | Blob | object | null | undefined>;
/** The URL or the content of a font (OTF, TTF, or a collection). */
export type Font = string | URL | Uint8Array | ArrayBuffer | Blob;

export interface CompileOptions {
  /**
   * Files for this compilation. The next one doesn't have them anymore, unless
   * they are passed again.
   */
  files?: Files;
  /** Values for `sys.inputs`, in addition to those from loading. */
  inputs?: Record<string, string>;
  /** The current date for the document, or `null` if it has none. */
  date?: Date | null;
  /** Skips the compilation if it is aborted before it has started. */
  signal?: AbortSignal;
}

export interface HtmlResult {
  ok: boolean;
  html?: string;
  diagnostics: Diagnostic[];
}
type Awaitable<T> = T | Promise<T>;

/** Options for both `Typst` and `TypstWorker`. */
export interface CommonOptions {
  /**
   * URL of the directory with the `.wasm` files and `packs/`. By default, the one
   * with this module, so it has to be set if a
   * bundler moves the JavaScript of this package. See the command `tinytypst`.
   * Not needed for what the other options provide.
   */
  assets?: string | URL;
  /** Files that all documents have. */
  files?: Files;
  /** Fonts in addition to those of Typst. */
  fonts?: Font[];
  /** Values for `sys.inputs`. */
  inputs?: Record<string, string>;
  /** Enable Typst's experimental HTML export. */
  html?: boolean;
  /**
   * Provides files that weren't added otherwise. It is called once for a path.
   * Returns `null` if there is no such file.
   */
  readFile?(path: string): Awaitable<FileData | Blob | { directory: true } | null | undefined>;
  /** Provides the `.tar.gz` of a package like `@preview/cetz:0.4.0`. */
  loadPackage?(spec: string): Awaitable<Response | BodyInit | null>;
  /** Set to `false` to only load resources that are known to be needed. */
  predict?: boolean;
  /**
   * Rarely used code is loaded in the background after the first compilation.
   * Set to `false` to only load it when it is needed.
   */
  background?: boolean;
}

export interface LoadOptions extends CommonOptions {
  /** The engine, if it shouldn't be loaded from `assets`. */
  wasm?: string | URL | Response | BufferSource | WebAssembly.Module;
  /** Provides fonts and other resources from `packs/`. */
  loadResource?(name: string): Awaitable<FileData>;
  /** Provides the additional WebAssembly modules. */
  loadModule?(name: string): Awaitable<WebAssembly.Module>;
  /**
   * The source of the first document. What it most likely needs is then loaded
   * together with the compiler, which is faster.
   */
  document?: string;
  /**
   * For servers, which compile a different document each time. Drops cached
   * results after each compilation and export, and exports without temporarily
   * copying the memory. Editing a document is slower with this.
   */
  lowMemory?: boolean;
  /** Default options for rendering. */
  svg?: SvgOptions & { gap?: number };
}

/** The compiler, on the same thread. See `TypstWorker` for one that isn't. */
export class Typst {
  static load(options?: LoadOptions): Promise<Typst>;
  /** The document can be rendered until the next compilation, and exported at any time. */
  compile(input: Input, options?: CompileOptions): Promise<Document>;
  /** Requires `html: true` when loading. */
  compileHtml(input: Input, options?: CompileOptions & { pretty?: boolean }): Promise<HtmlResult>;
  /** Add or change a file for all following documents. */
  setFile(path: string, data: FileData): void;
  /** Forget a file, also one from `readFile`. */
  removeFile(path: string): void;
  /** Returns how many fonts the file has. */
  addFont(data: Uint8Array | ArrayBuffer): number;
  /**
   * Wait until all code for compiling is loaded, for example before going
   * offline. With `pdf`, also the code for exporting PDFs.
   */
  ready(options?: { pdf?: boolean }): Promise<void>;
}
