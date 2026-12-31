'use client';
import { createElement, useEffect, useMemo, useRef, useState } from 'react';

const isBytes = (value) => value instanceof ArrayBuffer || ArrayBuffer.isView(value);
const isData = (value) => value && typeof value === 'object' && !isBytes(value) && !(value instanceof Blob);
const view = (value) => (value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength));

function sameValue(a, b) {
  if (Object.is(a, b)) return true;
  if (!isBytes(a) || !isBytes(b) || a.byteLength !== b.byteLength) return false;
  const other = view(b);
  return view(a).every((byte, i) => byte === other[i]);
}

/** Compares by content, so that callers don't need to memoize what they pass. */
function sameEntries(a = {}, b = {}) {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => key in b && sameValue(a[key], b[key]));
}

const sameRequest = (a, b) =>
  a.typst === b.typst &&
  a.main === b.main &&
  a.source === b.source &&
  a.date?.getTime() === b.date?.getTime() &&
  sameEntries(a.inputs, b.inputs) &&
  sameEntries(a.files, b.files);

/**
 * Compiles in the background and again when something changes. While typing, it
 * skips what is outdated already.
 */
export function useTypst(typst, input, { files, inputs, date } = {}) {
  const [state, setState] = useState({ document: null, diagnostics: [], error: null, loading: true });
  const current = useRef(null);

  // Without dependencies, because it compares them itself.
  useEffect(() => {
    if (input == null) return;
    // Data is compared, and later sent, as JSON.
    const texts = files && Object.fromEntries(Object.entries(files).map(([path, value]) => [path, isData(value) ? JSON.stringify(value) : value]));
    const request = {
      ...{ typst, date, files: texts, inputs },
      ...(typeof input === 'string' ? { source: input } : { main: input.main }),
    };
    const last = current.current;
    if (last && sameRequest(last, request)) return;
    const controller = new AbortController();
    current.current = { ...request, controller };
    last?.controller.abort();
    const isCurrent = () => current.current?.controller === controller;

    setState((state) => (state.loading ? state : { ...state, loading: true }));
    typst.compile(input, { files: texts, inputs, date, signal: controller.signal }).then(
      (result) => {
        // When something newer is waiting, this is still better than what is shown.
        if (!current.current) return;
        setState(({ document }) => ({
          document: result.ok ? result : document,
          diagnostics: result.diagnostics,
          error: null,
          loading: !isCurrent(),
        }));
      },
      (error) => isCurrent() && setState((state) => ({ ...state, error, loading: false })),
    );
  });

  useEffect(
    () => () => {
      current.current?.controller.abort();
      current.current = null;
    },
    [],
  );
  return state;
}

/** Shows the pages of a document as images. Other props are for each `<img>`. */
export function TypstPages({ document, alt = 'Document', ...props }) {
  return document?.pages.map((page, i) => createElement(TypstPage, { key: i, page, alt: document.pages.length > 1 ? `${alt}, page ${i + 1}` : alt, ...props })) ?? null;
}

// Scripts in SVG images that users provide can't run in an <img>.
function TypstPage({ page, ...props }) {
  const src = useMemo(() => `data:image/svg+xml,${encodeURIComponent(page.svg())}`, [page]);
  return createElement('img', { width: page.width, height: page.height, ...props, src });
}
