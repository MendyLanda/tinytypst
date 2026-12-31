//! The interface between the Typst compiler and its JavaScript host.
//!
//! This is a plain C-style interface instead of one made with wasm-bindgen
//! because it is small and doesn't need generated glue code. Buffers that are
//! passed in come from [`alloc`] and are owned by the callee. Functions that
//! produce data return its length and the host reads it at [`output`].

use std::cell::RefCell;
use std::collections::HashMap;
use std::fmt::Write;
use std::sync::{Mutex, OnceLock};

use typst::diag::{
    FileError, FileResult, PackageError, Severity, SourceDiagnostic, SourceResult, Warned,
};
use typst::foundations::{Bytes, Datetime, Dict, Duration, Str, Value};
use typst::layout::Abs;
use typst::syntax::package::PackageSpec;
use typst::syntax::{FileId, RootedPath, Source, VirtualPath, VirtualRoot};
use typst::text::{Font, FontBook, FontInfo};
use typst::utils::LazyHash;
use typst::{Library, World, WorldExt};
use typst_html::{HtmlDocument, HtmlOptions};
use typst_layout::PagedDocument;
use typst_svg::SvgOptions;

mod allocator;
mod glyphs;
mod math;
mod pdf;
#[cfg(feature = "suite")]
mod suite;

/// Metadata for the default fonts, so that fonts can be selected without
/// having been loaded.
static DEFAULT_FONTS: &[u8] = include_bytes!("../../../build/fonts.bin");

#[global_allocator]
static ALLOCATOR: allocator::Allocator = allocator::Allocator::new();

thread_local! {
    static ENGINE: RefCell<Engine> = RefCell::new(Engine::new());
    static OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(vec![]) };
}

struct Engine {
    world: HostWorld,
    paged: Option<PagedDocument>,
    pdf: Vec<u8>,
}

struct HostWorld {
    library: LazyHash<Library>,
    book: LazyHash<FontBook>,
    fonts: Vec<FontSlot>,
    main: FileId,
    files: HashMap<FileId, Slot>,
    /// Seconds since the epoch and offset of the local time zone in minutes.
    now: Option<(i64, i32)>,
}

struct FontSlot {
    /// The resource with the font's data.
    resource: String,
    index: u32,
    /// If there is a partial version of the font, the identity of the complete
    /// data. Both versions count as the same font.
    partial: Option<u128>,
    font: OnceLock<Font>,
}

enum Slot {
    /// The host said that there is no such file.
    Absent,
    /// The host said that this is a directory.
    Directory,
    Present { bytes: Bytes, source: Mutex<Option<Source>> },
}

impl Engine {
    fn new() -> Self {
        let mut world = HostWorld {
            library: LazyHash::new(library(false, Dict::new())),
            book: LazyHash::new(FontBook::new()),
            fonts: vec![],
            main: file_id("/main.typ").unwrap(),
            files: HashMap::new(),
            now: None,
        };
        world.add_fonts(DEFAULT_FONTS);
        Self {
            world,
            paged: None,
            pdf: vec![],
        }
    }
}

#[cfg(feature = "suite")]
fn library(_: bool, _: Dict) -> Library {
    suite::library()
}

#[cfg(not(feature = "suite"))]
fn library(html: bool, inputs: Dict) -> Library {
    use typst::{Feature, LibraryExt};
    let features = html.then_some(Feature::Html).into_iter().collect();
    Library::builder().with_inputs(inputs).with_features(features).build()
}

impl HostWorld {
    /// Register fonts whose data will be requested when it is needed. The
    /// manifest has the name of the resource, the index, and the metadata.
    fn add_fonts(&mut self, manifest: &[u8]) {
        let fonts: Vec<(String, u32, FontInfo, Option<(u64, u64)>)> =
             ciborium::from_reader(manifest).unwrap();
        let mut book = (*self.book).clone();
        for (resource, index, info, partial) in fonts {
            book.push(info);
            let partial = partial
                .map(|(hi, lo)| u128::from(hi) << 64 | u128::from(lo));
            self.fonts.push(FontSlot { resource, index, partial, font: OnceLock::new() });
        }
        self.book = LazyHash::new(book);
    }

    fn slot(&self, id: FileId) -> FileResult<&Slot> {
        let path = id.get().vpath();
        match self.files.get(&id) {
            // A package without a manifest is one that the host didn't find.
            Some(Slot::Absent) => match id.get().package() {
                Some(spec) if path.get_with_slash() == "/typst.toml" => {
                    return Err(FileError::Package(PackageError::NotFound(spec.clone())));
                }
                _ => return Err(not_found(id)),
            },
            Some(Slot::Directory) => return Err(FileError::IsDirectory),
            Some(slot) => return Ok(slot),
            None => {}
        }
        match id.get().root() {
            VirtualRoot::Project => {
                tinyres::miss(&format!("file{}", path.get_with_slash()));
            }
            VirtualRoot::Package(spec) => {
                // Once a package is loaded, all of its files are.
                let toml = VirtualPath::new("typst.toml").unwrap();
                let root = RootedPath::new(id.get().root().clone(), toml).intern();
                match self.files.get(&root) {
                    None => tinyres::miss(&format!("package/{spec}")),
                    Some(Slot::Absent | Slot::Directory) => {
                        return Err(FileError::Package(PackageError::NotFound(
                            spec.clone(),
                        )));
                    }
                    Some(Slot::Present { .. }) => {}
                }
            }
        }
        Err(not_found(id))
    }
}

/// The error for a file that doesn't exist, with its full path.
fn not_found(id: FileId) -> FileError {
    let path = id.get().vpath();
    FileError::NotFound(match id.get().package() {
        Some(spec) => format!("{spec}{}", path.get_with_slash()).into(),
        None => path.get_without_slash().into(),
    })
}

impl World for HostWorld {
    fn library(&self) -> &LazyHash<Library> {
        &self.library
    }

    fn book(&self) -> &LazyHash<FontBook> {
        &self.book
    }

    fn main(&self) -> FileId {
        self.main
    }

    fn source(&self, id: FileId) -> FileResult<Source> {
        match self.slot(id)? {
            Slot::Absent | Slot::Directory => unreachable!(),
            Slot::Present { bytes, source } => {
                let mut source = source.lock().unwrap();
                if source.is_none() {
                    let text = std::str::from_utf8(bytes).map_err(|_| FileError::InvalidUtf8)?;
                    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
                    *source = Some(Source::new(id, text.into()));
                }
                Ok(source.clone().unwrap())
            }
        }
    }

    fn file(&self, id: FileId) -> FileResult<Bytes> {
        match self.slot(id)? {
            Slot::Absent | Slot::Directory => unreachable!(),
            Slot::Present { bytes, .. } => Ok(bytes.clone()),
        }
    }

    fn font(&self, index: usize) -> Option<Font> {
        let slot = self.fonts.get(index)?;
        if let Some(font) = slot.font.get() {
            return Some(font.clone());
        }
        let data = match (tinyres::peek(&slot.resource), slot.partial) {
            (Some(data), _) => Bytes::new(data),
            (None, None) => Bytes::new(tinyres::get(&slot.resource)?),
            (None, Some(identity)) => {
                // Use the largest version that is there, or request the smallest.
                let mut names = tinyres::partial_fonts(&slot.resource).rev();
                let data = names.find_map(|name| tinyres::peek(&name)).or_else(|| {
                    tinyres::get(&tinyres::partial_fonts(&slot.resource).next()?)
                })?;
                Bytes::with_identity(data, identity)
            }
        };
        let font = Font::new(data, slot.index)?;
        Some(slot.font.get_or_init(|| font).clone())
    }

    fn today(&self, offset: Option<Duration>) -> Option<Datetime> {
        let (now, local) = self.now?;
        let secs = match offset {
            None => now + i64::from(local) * 60,
            Some(offset) => {
                // Offsets must be less than a day.
                let offset = offset.seconds().trunc();
                if offset.is_nan() || offset.abs() >= 86400.0 {
                    return None;
                }
                now + offset as i64
            }
        };
        let (year, month, day) = civil(secs.div_euclid(86400));
        Datetime::from_ymd(year, month, day)
    }
}

/// The date for a number of days since the epoch.
fn civil(days: i64) -> (i32, u8, u8) {
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year as i32, month as u8, day as u8)
}

/// Parse `/path` or `@namespace/name:version/path`.
fn file_id(path: &str) -> Option<FileId> {
    let (root, path) = if path.starts_with('@') {
        let split = path.match_indices('/').nth(1)?.0;
        let spec: PackageSpec = path[..split].parse().ok()?;
        (VirtualRoot::Package(spec), &path[split..])
    } else {
        (VirtualRoot::Project, path)
    };
    Some(RootedPath::new(root, VirtualPath::new(path).ok()?).intern())
}

unsafe fn take_bytes(ptr: *mut u8, len: usize) -> Vec<u8> {
    unsafe { Vec::from_raw_parts(ptr, len, len) }
}

unsafe fn take_string(ptr: *mut u8, len: usize) -> String {
    String::from_utf8_lossy(&unsafe { take_bytes(ptr, len) }).into_owned()
}

fn give(data: impl Into<Vec<u8>>) -> usize {
    let data = data.into();
    let len = data.len();
    OUTPUT.set(data);
    len
}

#[unsafe(no_mangle)]
extern "C" fn alloc(len: usize) -> *mut u8 {
    Box::leak(vec![0u8; len].into_boxed_slice()).as_mut_ptr()
}

/// Where the last output is.
#[unsafe(no_mangle)]
extern "C" fn output() -> *const u8 {
    OUTPUT.with_borrow(|out| out.as_ptr())
}

/// Provide a resource that was reported as missing.
#[unsafe(no_mangle)]
unsafe extern "C" fn provide(name: *mut u8, name_len: usize, data: *mut u8, len: usize) {
    let (name, data) = unsafe { (take_string(name, name_len), take_bytes(data, len)) };
    if name.starts_with("font/") {
        // Replace a smaller version of the font.
        let complete = tinyres::complete_font(&name);
        ENGINE.with_borrow_mut(|engine| {
            for slot in engine.world.fonts.iter_mut().filter(|s| s.resource == complete) {
                slot.font = OnceLock::new();
            }
        });
    }
    tinyres::provide(name, data);
}

/// Add a font file. Returns the number of fonts in it.
#[unsafe(no_mangle)]
unsafe extern "C" fn add_font(data: *mut u8, len: usize) -> usize {
    let data = Bytes::new(unsafe { take_bytes(data, len) });
    ENGINE.with_borrow_mut(|engine| {
        let world = &mut engine.world;
        let mut book = (*world.book).clone();
        let mut count = 0;
        for font in Font::iter(data) {
            book.push(font.info().clone());
            world.fonts.push(FontSlot {
                resource: String::new(),
                index: font.index(),
                partial: None,
                font: font.into(),
            });
            count += 1;
        }
        world.book = LazyHash::new(book);
        count
    })
}

/// Replace all fonts with those from a manifest.
#[unsafe(no_mangle)]
unsafe extern "C" fn set_fonts(data: *mut u8, len: usize) {
    let data = unsafe { take_bytes(data, len) };
    ENGINE.with_borrow_mut(|engine| {
        engine.world.fonts.clear();
        engine.world.book = LazyHash::new(FontBook::new());
        if !data.is_empty() {
            engine.world.add_fonts(&data);
        }
    });
}

/// Set the contents of a file. With kind 0, the file is known to not exist.
/// With kind 2, it is forgotten and will be requested again. With kind 3, it is
/// a directory.
#[unsafe(no_mangle)]
unsafe extern "C" fn set_file(
    path: *mut u8,
    path_len: usize,
    data: *mut u8,
    len: usize,
    kind: u32,
) -> bool {
    let (path, data) = unsafe { (take_string(path, path_len), take_bytes(data, len)) };
    let Some(id) = file_id(&path) else { return false };
    ENGINE.with_borrow_mut(|engine| {
        let files = &mut engine.world.files;
        match (kind, files.get_mut(&id)) {
            (0, _) => _ = files.insert(id, Slot::Absent),
            (2, _) => _ = files.remove(&id),
            (3, _) => _ = files.insert(id, Slot::Directory),
            (_, Some(Slot::Present { bytes, source })) => {
                // Editing the existing source lets the compiler reuse more.
                let source = source.get_mut().unwrap();
                match (source.as_mut(), std::str::from_utf8(&data)) {
                    (Some(source), Ok(text)) => _ = source.replace(text),
                    _ => *source = None,
                }
                *bytes = Bytes::new(data);
            }
            _ => {
                let slot = Slot::Present { bytes: Bytes::new(data), source: Mutex::new(None) };
                files.insert(id, slot);
            }
        }
    });
    true
}

#[unsafe(no_mangle)]
unsafe extern "C" fn set_main(path: *mut u8, len: usize) -> bool {
    let path = unsafe { take_string(path, len) };
    let Some(id) = file_id(&path) else { return false };
    ENGINE.with_borrow_mut(|engine| engine.world.main = id);
    true
}

/// Configure the standard library. The inputs are key-value pairs, with all
/// strings separated by null bytes.
#[unsafe(no_mangle)]
unsafe extern "C" fn configure(inputs: *mut u8, len: usize, html: bool) {
    let inputs = unsafe { take_string(inputs, len) };
    let mut parts = inputs.split('\0');
    let mut dict = Dict::new();
    while let (Some(key), Some(value)) = (parts.next(), parts.next()) {
        dict.insert(Str::from(key), Value::Str(value.into()));
    }
    ENGINE.with_borrow_mut(|engine| {
        engine.world.library = LazyHash::new(library(html, dict));
    });
}

#[unsafe(no_mangle)]
extern "C" fn set_time(secs: f64, offset: i32) {
    ENGINE.with_borrow_mut(|engine| engine.world.now = Some((secs as i64, offset)));
}

/// Compile and produce a report as JSON. If the report lists missing
/// resources, there is no other result. The host should provide the resources
/// and compile again.
#[unsafe(no_mangle)]
extern "C" fn compile() -> usize {
    ENGINE.with_borrow_mut(|engine| {
        engine.paged = None;
        let Warned { output, warnings } = typst::compile::<PagedDocument>(&engine.world);
        if let Ok(doc) = &output {
            glyphs::check(doc);
        }
        if let Some(len) = report_missing() {
            return len;
        }
        let (doc, errors) = split(output);
        engine.paged = doc;
        let pages = engine.paged.as_ref().map(|doc| doc.pages());
        let mut json = report(&engine.world, &errors, &warnings);
        json.push_str(",\"pages\":[");
        for (i, page) in pages.into_iter().flatten().enumerate() {
            let size = page.frame.size();
            let comma = if i > 0 { "," } else { "" };
            write!(json, "{comma}[{},{}]", size.x.to_pt(), size.y.to_pt()).unwrap();
        }
        json.push_str("]}");
        evict();
        give(json)
    })
}

/// Compile to HTML. The report has the result in `html`.
#[unsafe(no_mangle)]
extern "C" fn compile_html(pretty: bool) -> usize {
    ENGINE.with_borrow_mut(|engine| {
        let Warned { output, warnings } = typst::compile::<HtmlDocument>(&engine.world);
        let output = output.and_then(|doc| typst_html::html(&doc, &HtmlOptions { pretty }));
        if let Some(len) = report_missing() {
            return len;
        }
        let (html, errors) = split(output);
        let mut json = report(&engine.world, &errors, &warnings);
        if let Some(html) = html {
            json.push_str(",\"html\":");
            quote(&mut json, &html);
        }
        json.push('}');
        evict();
        give(json)
    })
}

/// Render a page of the compiled document, or all of them if out of bounds.
/// An empty output means that resources are missing.
#[unsafe(no_mangle)]
extern "C" fn svg(page: usize, pretty: bool, compact: bool, gap: f64) -> usize {
    ENGINE.with_borrow(|engine| {
        let Some(doc) = &engine.paged else { return give("") };
        let options = SvgOptions { pretty, compact, ..Default::default() };
        let svg = match doc.pages().get(page) {
            Some(page) => typst_svg::svg(page, &options),
            None => typst_svg::svg_merged(doc, &options, Abs::pt(gap)),
        };
        give(svg)
    })
}

/// Remove memoized results that weren't used recently.
///
/// Results of earlier versions make undoing changes fast. But for a book, each
/// version can take a hundred megabytes, which is too much for phones.
fn evict() {
    const MB: usize = 1 << 20;
    comemo::evict(match ALLOCATOR.used() / MB {
        0..96 => 10,
        96..192 => 3,
        // Only keep what this compilation used.
        _ => 1,
    });
}

/// Remove memoized results that are at least that many compilations old, so with
/// 0 all of them. The compiled document stays.
#[unsafe(no_mangle)]
extern "C" fn forget(age: usize) {
    comemo::evict(age);
}

fn split<T>(output: SourceResult<T>) -> (Option<T>, Vec<SourceDiagnostic>) {
    match output {
        Ok(output) => (Some(output), vec![]),
        Err(errors) => (None, errors.into_iter().collect()),
    }
}

/// If something is missing, discard everything that was computed without it.
fn report_missing() -> Option<usize> {
    let missing = tinyres::take_missing();
    if missing.is_empty() {
        return None;
    }
    comemo::evict(0);
    glyphs::reset();
    let mut json = String::from("{\"missing\":[");
    for (i, name) in missing.iter().enumerate() {
        if i > 0 {
            json.push(',');
        }
        quote(&mut json, name);
    }
    json.push_str("]}");
    Some(give(json))
}

fn report(
    world: &HostWorld,
    errors: &[SourceDiagnostic],
    warnings: &[SourceDiagnostic],
) -> String {
    let mut json = String::from("{\"diagnostics\":[");
    for (i, diag) in errors.iter().chain(warnings).enumerate() {
        if i > 0 {
            json.push(',');
        }
        let severity = match diag.severity {
            Severity::Error => "error",
            Severity::Warning => "warning",
        };
        write!(json, "{{\"severity\":\"{severity}\",\"message\":").unwrap();
        quote(&mut json, &diag.message);
        json.push_str(",\"hints\":[");
        for (i, hint) in diag.hints.iter().enumerate() {
            if i > 0 {
                json.push(',');
            }
            quote(&mut json, &hint.v);
        }
        json.push(']');
        if let Some(id) = diag.span.id() {
            json.push_str(",\"path\":");
            let package = id.get().package().map(|p| p.to_string()).unwrap_or_default();
            quote(&mut json, &(package + id.get().vpath().get_with_slash()));
            if let Some(range) = world.range(diag.span) {
                write!(json, ",\"start\":{},\"end\":{}", range.start, range.end).unwrap();
                if let Ok(source) = world.source(id)
                    && let Some((line, column)) =
                        source.lines().byte_to_line_column(range.start)
                {
                    write!(json, ",\"line\":{},\"column\":{}", line + 1, column + 1).unwrap();
                }
            }
        }
        json.push('}');
    }
    json.push(']');
    json
}

/// Write a JSON string.
fn quote(out: &mut String, text: &str) {
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            c if c < ' ' => write!(out, "\\u{:04x}", c as u32).unwrap(),
            c => out.push(c),
        }
    }
    out.push('"');
}
