//! Finds glyphs whose outlines are missing in partial fonts.
//!
//! Layout only requests outlines if it needs their bounds. For rendering to
//! always succeed, everything else has to be checked after layout.

use std::cell::RefCell;
use std::collections::HashSet;

use ttf_parser::{GlyphId, OutlineBuilder};
use typst::layout::{Frame, FrameItem};
use typst::text::{FontInstance, TextItem};
use typst::visualize::Paint;
use typst_layout::PagedDocument;

thread_local! {
    /// The address of the font data and the glyph.
    static SEEN: RefCell<HashSet<(usize, u16)>> = RefCell::default();
}

/// Request complete fonts if the partial ones aren't enough for this document.
pub fn check(doc: &PagedDocument) {
    SEEN.with_borrow_mut(|seen| {
        for page in doc.pages() {
            check_frame(seen, &page.frame);
        }
    });
}

/// Check everything again, in case that a complete font couldn't be loaded.
pub fn reset() {
    SEEN.with_borrow_mut(|seen| seen.clear());
}

fn check_frame(seen: &mut HashSet<(usize, u16)>, frame: &Frame) {
    for (_, item) in frame.items() {
        match item {
            FrameItem::Group(group) => check_frame(seen, &group.frame),
            FrameItem::Text(text) => {
                check_text(seen, text);
                check_paint(seen, &text.fill);
                if let Some(stroke) = &text.stroke {
                    check_paint(seen, &stroke.paint);
                }
            }
            FrameItem::Shape(shape, _) => {
                if let Some(fill) = &shape.fill {
                    check_paint(seen, fill);
                }
                if let Some(stroke) = &shape.stroke {
                    check_paint(seen, &stroke.paint);
                }
            }
            _ => {}
        }
    }
}

fn check_paint(seen: &mut HashSet<(usize, u16)>, paint: &Paint) {
    if let Paint::Tiling(tiling) = paint {
        check_frame(seen, tiling.frame());
    }
}

fn check_text(seen: &mut HashSet<(usize, u16)>, text: &TextItem) {
    let data = text.font.font().data().as_ptr() as usize;
    for glyph in &text.glyphs {
        if seen.insert((data, glyph.id)) {
            outline(&text.font, glyph.id);
        }
    }
}

/// The font parser reports outlines that are missing.
fn outline(font: &FontInstance, glyph: u16) {
    struct Nothing;
    impl OutlineBuilder for Nothing {
        fn move_to(&mut self, _: f32, _: f32) {}
        fn line_to(&mut self, _: f32, _: f32) {}
        fn quad_to(&mut self, _: f32, _: f32, _: f32, _: f32) {}
        fn curve_to(&mut self, _: f32, _: f32, _: f32, _: f32, _: f32, _: f32) {}
        fn close(&mut self) {}
    }
    font.ttf().outline_glyph(GlyphId(glyph), &mut Nothing);
}
