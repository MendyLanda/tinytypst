import type { ImgHTMLAttributes, ReactNode } from 'react';
import type { CompileOptions, Diagnostic, Input, TypstWorker, WorkerDocument } from './client.js';

export interface TypstState {
  /** The last version without errors, or `null` before there is one. */
  document: WorkerDocument | null;
  /** Errors and warnings in the newest version. */
  diagnostics: Diagnostic[];
  /** Why compiling wasn't possible at all, for example a failed download. */
  error: Error | null;
  /** Whether a newer version is on its way. */
  loading: boolean;
}

/**
 * Compiles a document, and again whenever its source, files, or inputs change.
 * They are compared by content and don't need to be memoized, except for blobs.
 * Does nothing while `input` is `null`.
 */
export function useTypst(
  typst: TypstWorker,
  input: Input | null | undefined,
  options?: Pick<CompileOptions, 'files' | 'inputs' | 'date'>,
): TypstState;

export interface TypstPagesProps extends Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> {
  document: Pick<WorkerDocument, 'pages'> | null;
}

/**
 * Shows the pages of a document, each in an `<img>` that gets the other props.
 * With several pages, their number is added to `alt`.
 */
export function TypstPages(props: TypstPagesProps): ReactNode;
