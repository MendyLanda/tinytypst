//! Registry for data that the host supplies on demand.
//!
//! Compiler code calls [`get`] at the point of use. If the resource has not
//! been provided yet, its name is recorded and `None` is returned; the caller
//! continues with any placeholder. The engine checks [`take_missing`] after
//! each compilation. If it is non-empty, the output is discarded, all memoized
//! results are evicted, and the host is asked to provide the resources and
//! compile again. Placeholder results are therefore never observable.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Mutex;

static PROVIDED: Mutex<BTreeMap<String, &'static [u8]>> = Mutex::new(BTreeMap::new());
static MISSING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// Get a resource, recording it as missing if it isn't there.
pub fn get(name: &str) -> Option<&'static [u8]> {
    let found = PROVIDED.lock().unwrap().get(name).copied();
    if found.is_none() {
        miss(name);
    }
    found
}

/// Get a resource if it is there, without requesting it.
pub fn peek(name: &str) -> Option<&'static [u8]> {
    PROVIDED.lock().unwrap().get(name).copied()
}

/// The name of the partial version of a font, which lacks outlines of less
/// common glyphs.
pub fn partial_font(name: &str) -> String {
    match name.rsplit_once('.') {
        Some((stem, ext)) => format!("{stem}.core.{ext}"),
        None => format!("{name}.core"),
    }
}

/// The name of the tables that partial TrueType fonts lack because only PDF
/// export needs them.
pub fn font_hints(name: &str) -> String {
    match name.rsplit_once('.') {
        Some((stem, _)) => format!("{stem}.hints"),
        None => format!("{name}.hints"),
    }
}

/// These tables, in the order in which they are stored.
pub const HINT_TABLES: [&[u8; 4]; 3] = [b"cvt ", b"fpgm", b"prep"];

/// Called by the font parser for an outline that looks like one that was left
/// out. If the data is from a partial font, this requests the complete one.
#[cold]
pub fn missing_outline(data: &[u8]) {
    let name = PROVIDED.lock().unwrap().iter().find_map(|(name, font)| {
        let inside = font.as_ptr_range().contains(&data.as_ptr());
        (inside && name.contains(".core.")).then(|| name.replacen(".core.", ".", 1))
    });
    if let Some(name) = name {
        miss(&name);
    }
}

/// Record that something is needed to finish compilation.
pub fn miss(name: &str) {
    MISSING.lock().unwrap().insert(name.into());
}

/// Provide a resource. It stays loaded for the lifetime of the instance.
pub fn provide(name: String, data: Vec<u8>) {
    PROVIDED.lock().unwrap().entry(name).or_insert_with(|| data.leak());
}

/// Take the names of all resources that were needed but unavailable.
pub fn take_missing() -> Vec<String> {
    std::mem::take(&mut *MISSING.lock().unwrap()).into_iter().collect()
}

/// PDF images are handled by a separate WebAssembly module that the host loads
/// only for documents that embed PDFs.
#[cfg(target_arch = "wasm32")]
pub mod pdf {
    #[link(wasm_import_module = "tiny")]
    extern "C" {
        fn pdf_open(ptr: *const u8, len: usize) -> i32;
        fn pdf_info(id: i32, page: usize, out: *mut f32) -> i32;
        fn pdf_svg(id: i32, page: usize) -> usize;
        fn take_output(ptr: *mut u8);
    }

    pub enum OpenError {
        Invalid,
        Encrypted,
    }

    /// Open a PDF, returning a handle.
    pub fn open(data: &[u8]) -> Result<i32, OpenError> {
        match unsafe { pdf_open(data.as_ptr(), data.len()) } {
            -3 => {
                super::miss("module/pdfimage");
                Err(OpenError::Invalid)
            }
            -2 => Err(OpenError::Encrypted),
            id if id < 0 => Err(OpenError::Invalid),
            id => Ok(id),
        }
    }

    /// Page count and whether there are optional content groups.
    pub fn summary(id: i32) -> (usize, bool) {
        let mut out = [0.0; 2];
        unsafe { pdf_info(id, usize::MAX, out.as_mut_ptr()) };
        (out[0] as usize, out[1] != 0.0)
    }

    /// The dimensions of a page.
    pub fn dimensions(id: i32, page: usize) -> Option<(f32, f32)> {
        let mut out = [0.0; 2];
        (unsafe { pdf_info(id, page, out.as_mut_ptr()) } == 0).then_some((out[0], out[1]))
    }

    /// Convert a page to SVG.
    pub fn svg(id: i32, page: usize) -> String {
        let len = unsafe { pdf_svg(id, page) };
        let mut buf = vec![0; len];
        unsafe { take_output(buf.as_mut_ptr()) };
        String::from_utf8(buf).unwrap()
    }
}

/// Locale-aware comparison, which happens in a separate WebAssembly module.
pub mod collate {
    use std::cmp::Ordering;

    #[cfg(target_arch = "wasm32")]
    #[link(wasm_import_module = "tiny")]
    extern "C" {
        fn collate(ptr: *const u8, len: usize, first: usize, second: usize) -> i32;
    }

    /// Compare two strings in a locale.
    #[cfg(target_arch = "wasm32")]
    pub fn compare(locale: &str, a: &str, b: &str) -> Ordering {
        if a == b {
            return Ordering::Equal;
        }
        let data = [locale, a, b].concat();
        match unsafe { collate(data.as_ptr(), data.len(), locale.len(), a.len()) } {
            -2 => {
                super::miss("module/collate");
                a.cmp(b)
            }
            v => v.cmp(&0),
        }
    }

    /// The tools that run natively never sort.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn compare(_: &str, _: &str, _: &str) -> Ordering {
        unimplemented!("only available on WebAssembly")
    }
}
