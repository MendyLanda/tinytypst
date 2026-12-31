//! Generates the resources that can't just be copied from the crates that
//! would normally embed them.

use std::fs;
use std::path::Path;

use icu_provider::prelude::*;
use icu_segmenter::provider::{Baked, LstmData, SegmenterLstmAutoV1};
use typst_library::text::FontInfo;

fn main() {
    let out = std::env::args().nth(1).expect("output directory");
    let out = Path::new(&out);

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
        add_font(out, &mut manifest, data);
    }
    fs::write(out.join("../fonts.bin"), cbor(&manifest)).unwrap();

    // The fonts that are available to the test suite, in the same order.
    #[cfg(feature = "suite")]
    {
        for data in typst_dev_assets::fonts() {
            add_font(&out.join("../suite"), &mut manifest, data);
        }
        fs::write(out.join("../suite/fonts.bin"), cbor(&manifest))
            .unwrap();
    }
}

fn cbor(manifest: &[(String, u32, FontInfo)]) -> Vec<u8> {
    let mut out = vec![];
    ciborium::into_writer(manifest, &mut out).unwrap();
    out
}

fn add_font(out: &Path, manifest: &mut Vec<(String, u32, FontInfo)>, data: &[u8]) {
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
    for (i, info) in infos.into_iter().enumerate() {
        manifest.push((resource.clone(), i as u32, info));
    }
}
