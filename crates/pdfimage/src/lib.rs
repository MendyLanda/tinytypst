//! Converts pages of PDFs that are used as images to SVG.
//!
//! This is what `typst-svg` does itself in a native build. It lives in its own
//! module because a PDF interpreter is large and few documents embed PDFs.

use std::cell::RefCell;
use std::sync::Arc;

use hayro::hayro_interpret::InterpreterSettings;
use hayro::hayro_interpret::font::{FontData, FontQuery, StandardFont};
use hayro_svg::{RenderCache, SvgRenderSettings};
use hayro_syntax::{LoadPdfError, Pdf};

thread_local! {
    static PDFS: RefCell<Vec<Pdf>> = const { RefCell::new(vec![]) };
    static OUTPUT: RefCell<String> = const { RefCell::new(String::new()) };
}

#[unsafe(no_mangle)]
extern "C" fn alloc(len: usize) -> *mut u8 {
    Box::leak(vec![0u8; len].into_boxed_slice()).as_mut_ptr()
}

/// Takes ownership of a buffer from `alloc`.
#[unsafe(no_mangle)]
unsafe extern "C" fn open(ptr: *mut u8, len: usize) -> i32 {
    let data = unsafe { Vec::from_raw_parts(ptr, len, len) };
    match Pdf::new(Arc::new(data)) {
        Ok(pdf) => PDFS.with_borrow_mut(|pdfs| {
            pdfs.push(pdf);
            pdfs.len() as i32 - 1
        }),
        Err(LoadPdfError::Invalid) => -1,
        Err(LoadPdfError::Decryption(_)) => -2,
    }
}

#[unsafe(no_mangle)]
extern "C" fn page_count(id: usize) -> usize {
    PDFS.with_borrow(|pdfs| pdfs[id].pages().len())
}

#[unsafe(no_mangle)]
extern "C" fn has_ocgs(id: usize) -> bool {
    PDFS.with_borrow(|pdfs| pdfs[id].xref().has_optional_content_groups())
}

#[unsafe(no_mangle)]
extern "C" fn width(id: usize, page: usize) -> f32 {
    PDFS.with_borrow(|pdfs| pdfs[id].pages()[page].render_dimensions().0)
}

#[unsafe(no_mangle)]
extern "C" fn height(id: usize, page: usize) -> f32 {
    PDFS.with_borrow(|pdfs| pdfs[id].pages()[page].render_dimensions().1)
}

/// Convert a page and return the length of the output.
#[unsafe(no_mangle)]
extern "C" fn convert(id: usize, page: usize) -> usize {
    let svg = PDFS.with_borrow(|pdfs| pdf_to_svg(&pdfs[id], page));
    let len = svg.len();
    OUTPUT.set(svg);
    len
}

#[unsafe(no_mangle)]
extern "C" fn output() -> *const u8 {
    OUTPUT.with_borrow(|out| out.as_ptr())
}

// Keep this in sync with `typst-svg`.
fn pdf_to_svg(pdf: &Pdf, page: usize) -> String {
    let select_standard_font = move |font: StandardFont| -> Option<(FontData, u32)> {
        let bytes = match font {
            StandardFont::Helvetica => typst_assets::pdf::SANS,
            StandardFont::HelveticaBold => typst_assets::pdf::SANS_BOLD,
            StandardFont::HelveticaOblique => typst_assets::pdf::SANS_ITALIC,
            StandardFont::HelveticaBoldOblique => typst_assets::pdf::SANS_BOLD_ITALIC,
            StandardFont::Courier => typst_assets::pdf::FIXED,
            StandardFont::CourierBold => typst_assets::pdf::FIXED_BOLD,
            StandardFont::CourierOblique => typst_assets::pdf::FIXED_ITALIC,
            StandardFont::CourierBoldOblique => typst_assets::pdf::FIXED_BOLD_ITALIC,
            StandardFont::TimesRoman => typst_assets::pdf::SERIF,
            StandardFont::TimesBold => typst_assets::pdf::SERIF_BOLD,
            StandardFont::TimesItalic => typst_assets::pdf::SERIF_ITALIC,
            StandardFont::TimesBoldItalic => typst_assets::pdf::SERIF_BOLD_ITALIC,
            StandardFont::ZapfDingBats => typst_assets::pdf::DING_BATS,
            StandardFont::Symbol => typst_assets::pdf::SYMBOL,
        };
        Some((Arc::new(bytes), 0))
    };

    let settings = InterpreterSettings {
        font_resolver: Arc::new(move |query| match query {
            FontQuery::Standard(s) => select_standard_font(*s),
            FontQuery::Fallback(f) => select_standard_font(f.pick_standard_font()),
        }),
        cmap_resolver: Arc::new(|_| None),
        warning_sink: Arc::new(|_| {}),
        render_annotations: false,
    };

    hayro_svg::convert(
        &pdf.pages()[page],
        &RenderCache::new(),
        &settings,
        &SvgRenderSettings { bg_color: [0, 0, 0, 0] },
    )
}
