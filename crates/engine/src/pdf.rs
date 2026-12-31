//! PDF export.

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
        complete_fonts(&engine.world);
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

/// Partial fonts don't have some data that only PDF export needs. Add it to all
/// fonts in use.
fn complete_fonts(world: &HostWorld) {
    for slot in &world.fonts {
        let Some(font) = slot.font.get() else { continue };
        if slot.partial.is_none() || tinyres::peek(&slot.resource).is_some() {
            continue;
        }
        let mut rest = tinyres::get(&tinyres::font_export(&slot.resource)).unwrap_or(&[]);
        while let Some((head, tail)) = rest.split_first_chunk::<8>() {
            let number = |i: usize| {
                u32::from_le_bytes(head[i..i + 4].try_into().unwrap()) as usize
            };
            let (data, tail) = tail.split_at(number(4));
            let target = &font.data()[number(0)..][..data.len()];
            // SAFETY: Provided resources are never freed. Nothing reads this part
            // of the font before it is exported, and there is only one thread, so
            // no one can observe the change. Doing this in place is necessary
            // because the document has references to this font.
            unsafe { target.as_ptr().cast_mut().copy_from(data.as_ptr(), data.len()) };
            rest = tail;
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
