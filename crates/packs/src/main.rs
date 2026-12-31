//! Generates the resources that can't just be copied from the crates that
//! would normally embed them.

use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::Path;

mod partial;

use citationberg::{IndependentStyle, Locale, Style};
use icu_provider::prelude::*;
use icu_segmenter::provider::{Baked, LstmData, SegmenterLstmAutoV1};
use syntect::parsing::{SyntaxSet, external_name};
use typst_library::text::FontInfo;

fn main() {
    let out = std::env::args().nth(1).expect("output directory");
    let out = Path::new(&out);
    let sources = std::env::args().nth(2).expect("directory with unmodified crates");
    write_syntaxes(Path::new(&sources), out);
    write_styles(&Path::new(&sources).join("hayagriva-0.10.1/archive"), out);

    // Models for line breaking.
    let models: Vec<(&str, LstmData<'static>)> = ["Burmese_", "Khmer_", "Lao_", "Thai_"]
        .into_iter()
        .map(|name| {
            let mut metadata = DataRequestMetadata::default();
            metadata.attributes_prefix_match = true;
            let response: DataResponse<SegmenterLstmAutoV1> = Baked
                .load(DataRequest {
                    id: DataIdentifierBorrowed::for_marker_attributes(
                        DataMarkerAttributes::from_str_or_panic(name),
                    ),
                    metadata,
                })
                .unwrap();
            (name, response.payload.get_static().unwrap().clone())
        })
        .collect();
    fs::write(out.join("lstm"), postcard::to_allocvec(&models).unwrap()).unwrap();

    // The default fonts and their metadata.
    let mut manifest = vec![];
    fs::create_dir_all(out.join("font")).unwrap();
    for data in typst_assets::fonts() {
        add_font(out, &mut manifest, data, true);
    }
    fs::write(out.join("../fonts.bin"), cbor(&manifest)).unwrap();

    // The fonts that are available to the test suite, in the same order.
    #[cfg(feature = "suite")]
    {
        for data in typst_dev_assets::fonts() {
            add_font(&out.join("../suite"), &mut manifest, data, false);
        }
        fs::write(out.join("../suite/fonts.bin"), cbor(&manifest))
            .unwrap();
    }
}

/// Separate the syntaxes for highlighting, so that only the used ones are loaded.
fn write_syntaxes(sources: &Path, out: &Path) {
    let file = sources.join("two-face-0.4.3/generated/syntaxes-fancy-no-newlines.bin");
    let mut set: SyntaxSet =
        syntect::dumps::from_uncompressed_data(&fs::read(file).unwrap()).unwrap();
    let contexts = set.take_contexts();
    fs::create_dir_all(out.join("syntax")).unwrap();
    for (i, data) in contexts.iter().enumerate() {
        // The transfer is compressed, which works better with the original data.
        let mut decoded = vec![];
        flate2::read::ZlibDecoder::new(data.as_slice()).read_to_end(&mut decoded).unwrap();
        fs::write(out.join(external_name(i)), decoded).unwrap();
    }
    syntect::dumps::dump_to_uncompressed_file(&set, out.join("syntaxes")).unwrap();
    println!("separated {} syntaxes", contexts.len());
}

/// Convert citation styles and locales from CBOR to XML. The compiler needs to
/// understand XML anyway, so this saves it a second set of deserialization code.
fn write_styles(archive: &Path, out: &Path) {
    let list = |dir: &str| {
        let mut files: Vec<_> =
            fs::read_dir(archive.join(dir)).unwrap().map(|e| e.unwrap().path()).collect();
        files.sort();
        files.into_iter().map(|file| {
            let name = file.file_stem().unwrap().to_str().unwrap().to_string();
            (name, fs::read(file).unwrap())
        })
    };

    fs::create_dir_all(out.join("csl")).unwrap();
    let mut count = 0;
    for (name, data) in list("styles") {
        let style: Style = ciborium::from_reader(data.as_slice()).unwrap();
        let xml = style.to_xml().unwrap();
        let Style::Independent(style) = style else { panic!("{name} is dependent") };
        assert!(IndependentStyle::from_xml(&xml).unwrap() == style, "{name} differs");
        fs::write(out.join("csl").join(name), xml).unwrap();
        count += 1;
    }

    // Locales are packaged as a style that defines all variants of a language.
    let mut languages = BTreeMap::<String, Vec<Locale>>::new();
    for (name, data) in list("locales") {
        let language = name.split('-').next().unwrap().to_string();
        let locale = ciborium::from_reader(data.as_slice()).unwrap();
        languages.entry(language).or_default().push(locale);
    }
    fs::create_dir_all(out.join("csl-locale")).unwrap();
    let placeholder = fs::read_to_string(out.join("csl/alphanumeric")).unwrap();
    for (language, locales) in &languages {
        let mut style = IndependentStyle::from_xml(&placeholder).unwrap();
        style.locale = locales.clone();
        let xml = Style::Independent(style).to_xml().unwrap();
        assert!(&IndependentStyle::from_xml(&xml).unwrap().locale == locales, "{language} differs");
        fs::write(out.join("csl-locale").join(language), xml).unwrap();
    }
    println!("verified {count} citation styles and locales for {} languages", languages.len());
}

/// Resource, index, metadata, and the identity of the font if there is a partial
/// version of it.
type Entry = (String, u32, FontInfo, Option<(u64, u64)>);

fn cbor(manifest: &[Entry]) -> Vec<u8> {
    let mut out = vec![];
    ciborium::into_writer(manifest, &mut out).unwrap();
    out
}

fn add_font(out: &Path, manifest: &mut Vec<Entry>, data: &[u8], partial: bool) {
    let infos: Vec<_> = FontInfo::iter(data).collect();
    let name = typst_library::foundations::Bytes::new(data.to_vec());
    let font = typst_library::text::Font::new(name, 0).unwrap();
    let ps = font.post_script_name().unwrap_or_else(|| manifest.len().to_string());
    let ext = if data.starts_with(b"OTTO") { "otf" } else { "ttf" };
    let mut resource = format!("font/{ps}.{ext}").replace(' ', "-");
    if manifest.iter().any(|(name, ..)| *name == resource) {
        resource = format!("font/{}-{ps}.{ext}", manifest.len());
    }
    fs::create_dir_all(out.join("font")).unwrap();
    fs::write(out.join(&resource), data).unwrap();
    let identity = partial.then(|| {
        let math = infos[0].flags.contains(typst_library::text::FontFlags::MATH);
        for (i, name) in tinyres::partial_fonts(&resource).enumerate() {
            let (font, other) = partial::partial(data, math, i > 0);
            fs::write(out.join(name), font).unwrap();
            // This is the same for all partial versions.
            let export = partial::export(data, &other);
            fs::write(out.join(tinyres::font_export(&resource)), export).unwrap();
        }
        let identity = font.data().identity();
        ((identity >> 64) as u64, identity as u64)
    });
    for (i, info) in infos.into_iter().enumerate() {
        manifest.push((resource.clone(), i as u32, info, identity));
    }
}
