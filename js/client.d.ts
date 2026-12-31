import type { CommonOptions, CompileOptions, Diagnostic, Font, HtmlResult, Input, PdfOptions, SvgOptions } from './index.js';
export type * from './index.js';

export interface WorkerOptions extends CommonOptions {
  /** How pages are rendered. */
  svg?: SvgOptions;
}

export interface WorkerPage {
  /** Size in points. */
  width: number;
  height: number;
  svg(): string;
}

/** Like `Document`, but it can be rendered at any time. */
export interface WorkerDocument {
  ok: boolean;
  diagnostics: Diagnostic[];
  pages: WorkerPage[];
  /** Export as PDF. Loads more code when it is first used. */
  pdf(options?: PdfOptions): Promise<Uint8Array>;
}

/**
 * The compiler in a worker, so that it doesn't block the page. It is loaded when
 * it is first used. So it can be created anywhere, also when rendering on a server.
 */
export class TypstWorker {
  constructor(options?: WorkerOptions);
  /** Start loading now, optionally with what a document most likely needs. */
  preload(document?: string): Promise<void>;
  compile(input: Input, options?: CompileOptions): Promise<WorkerDocument>;
  /** Requires the option `html: true`. */
  compileHtml(input: Input, options?: CompileOptions & { pretty?: boolean }): Promise<HtmlResult>;
  /** Add a font for all following documents. */
  addFont(font: Font): Promise<void>;
  /**
   * Wait until all code for compiling is loaded, for example before going
   * offline. With `pdf`, also the code for exporting PDFs.
   */
  ready(options?: { pdf?: boolean }): Promise<void>;
  /** Free the memory. The worker starts again when it is needed. */
  terminate(): void;
}
