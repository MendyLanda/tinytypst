//! PDF export.

use ttf_parser::{RawFace, Tag};
use typst::diag::{At, SourceDiagnostic, SourceResult};
use typst::foundations::{Datetime, Smart};
use typst::syntax::Span;
use typst_pdf::{PdfOptions, PdfStandard, PdfStandards, Timestamp};

use crate::{ENGINE, HostWorld, give, report, report_missing, split, take_string};

/// Export the compiled document and produce a report. If it has no errors, the
/// PDF is available from `pdf_data`. Standards are separated by commas.
#[unsafe(no_mangle)]
unsafe extern "C" fn pdf(ptr: *mut u8, len: usize, tagged: bool) -> usize {
    let standards = unsafe { take_string(ptr, len) };
    ENGINE.with_borrow_mut(|engine| {
        let Some(doc) = &engine.paged else { return give("") };
        add_hints(&engine.world);
        if let Some(len) = report_missing() {
            return len;
        }
        let result = options(&standards, tagged, engine.world.now).and_then(|options| {
            typst_pdf::pdf(doc, &options)
        });
        if let Some(len) = report_missing() {
            return len;
        }
        let (data, errors) = split(result);
        engine.pdf = data.unwrap_or_default();
        give(report(&engine.world, &errors, &[]) + "}")
    })
}

#[unsafe(no_mangle)]
extern "C" fn pdf_data() -> usize {
    ENGINE.with_borrow_mut(|engine| give(std::mem::take(&mut engine.pdf)))
}

/// Partial TrueType fonts don't have the tables for hinting because nothing else
/// needs them, but they are copied to PDFs. Add them to all fonts in use.
fn add_hints(world: &HostWorld) {
    for slot in &world.fonts {
        let Some(font) = slot.font.get() else { continue };
        let Ok(raw) = RawFace::parse(font.data(), slot.index) else { continue };
        if slot.partial.is_none()
            || tinyres::peek(&slot.resource).is_some()
            || raw.table(Tag::from_bytes(b"glyf")).is_none()
        {
            continue;
        }
        let Some(mut hints) = tinyres::get(&tinyres::font_hints(&slot.resource)) else {
            continue;
        };
        for tag in tinyres::HINT_TABLES {
            let Some(table) = raw.table(Tag::from_bytes(tag)) else { continue };
            let Some((data, rest)) = hints.split_at_checked(table.len()) else { break };
            // SAFETY: Provided resources are never freed. Nothing reads these
            // tables before they are copied into a PDF, and there is only one
            // thread, so no one can observe the change. Doing this in place is
            // necessary because the document has references to this font.
            unsafe { table.as_ptr().cast_mut().copy_from(data.as_ptr(), data.len()) };
            hints = rest;
        }
    }
}

fn options(
    standards: &str,
    tagged: bool,
    now: Option<(i64, i32)>,
) -> SourceResult<PdfOptions> {
    let error = |message: String| {
        typst::ecow::eco_vec![SourceDiagnostic::error(Span::detached(), message)]
    };
    let list = standards
        .split(',')
        .filter(|name| !name.is_empty())
        .map(|name| parse(name).ok_or_else(|| error(format!("unknown PDF standard: {name}"))))
        .collect::<SourceResult<Vec<_>>>()?;
    let standards = PdfStandards::new(&list).at(Span::detached())?;
    let suite = cfg!(feature = "suite");
    Ok(PdfOptions {
        standards,
        tagged,
        creator: if suite {
            Smart::Custom(Some("Typst Test Runner".into()))
        } else {
            Smart::Auto
        },
        timestamp: now.filter(|_| !suite).and_then(|(secs, _)| {
            let (year, month, day) = crate::civil(secs.div_euclid(86400));
            let time = secs.rem_euclid(86400);
            Datetime::from_ymd_hms(
                year,
                month,
                day,
                (time / 3600) as u8,
                (time / 60 % 60) as u8,
                (time % 60) as u8,
            )
            .map(Timestamp::new_utc)
        }),
        ..Default::default()
    })
}

fn parse(name: &str) -> Option<PdfStandard> {
    use serde::Deserialize;
    use serde::de::value::{Error, StrDeserializer};
    PdfStandard::deserialize(StrDeserializer::<Error>::new(name)).ok()
}
