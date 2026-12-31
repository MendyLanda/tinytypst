//! Extra functionality for running Typst's official test suite.

use std::str::FromStr;

use comemo::{Track, Tracked};
use typst::diag::{At, SourceDiagnostic, SourceResult, StrResult, bail};
use typst::engine::{Engine, Route, Sink, Traced};
use typst::foundations::{
    Array, Content, Context, IntoValue, NativeElement, NoneValue, Packed, Repr, Smart,
    StyleChain, Value, elem, func,
};
use typst::introspection::Locator;
use typst::layout::{Abs, BlockElem, Fragment, Margin, PageElem, Regions};
use typst::model::{Document, Numbering, NumberingPattern};
use typst::syntax::Span;
use typst::text::{TextElem, TextSize};
use typst::visualize::Color;
use typst::{Features, Library, LibraryExt, World};
use typst_layout::layout_fragment;

use crate::{ENGINE, OUTPUT, give, report, report_missing, take_string};

/// The library, copied verbatim from the test suite during setup.
mod library {
    use std::io::Write;

    use super::*;

    include!("../../../vendor/suite_library.rs");

    pub fn build() -> Library {
        library()
    }
}

pub use self::library::build as library;

/// Only evaluate the main file, without layout.
#[unsafe(no_mangle)]
extern "C" fn eval() -> usize {
    ENGINE.with_borrow(|engine| {
        let world: &dyn World = &engine.world;
        let mut sink = Sink::new();
        let main = world.source(world.main()).unwrap();
        let output = typst_eval::eval(
            world.track(),
            world.library(),
            Traced::default().track(),
            sink.track_mut(),
            Route::default().track(),
            &main,
        );
        if let Some(len) = report_missing() {
            return len;
        }
        let mut errors: Vec<SourceDiagnostic> =
            output.err().into_iter().flatten().collect();
        let mut seen = std::collections::HashSet::new();
        errors.retain(|d| seen.insert(typst::utils::hash128(&(&d.span, &d.message))));
        give(report(&engine.world, &errors, &sink.warnings()) + "}")
    })
}

/// The official runner gives documents without a title that of the test.
#[unsafe(no_mangle)]
unsafe extern "C" fn set_title(ptr: *mut u8, len: usize) {
    let title = unsafe { take_string(ptr, len) };
    ENGINE.with_borrow_mut(|engine| {
        if let Some(doc) = &mut engine.paged
            && doc.info().title.is_none()
        {
            doc.info_mut().title = Some(title.into());
        }
    });
}

/// Replace the output with its hash as it appears in the suite's references.
#[unsafe(no_mangle)]
extern "C" fn hash_output() -> usize {
    let hash = OUTPUT.with_borrow(|out| match std::str::from_utf8(out) {
        Ok(text) if !text.starts_with("%PDF") => typst::utils::hash128(text),
        _ => typst::utils::hash128(out),
    });
    give(format!("{hash:032x}"))
}

/// Make a string the output.
#[unsafe(no_mangle)]
unsafe extern "C" fn output_string(ptr: *mut u8, len: usize) -> usize {
    give(unsafe { take_string(ptr, len) })
}

#[link(wasm_import_module = "tiny")]
unsafe extern "C" {
    fn panicked(ptr: *const u8, len: usize);
}

/// Report panics to the host.
#[unsafe(no_mangle)]
extern "C" fn set_panic_hook() {
    std::panic::set_hook(Box::new(|info| {
        let message = info.to_string();
        unsafe { panicked(message.as_ptr(), message.len()) }
    }));
}
