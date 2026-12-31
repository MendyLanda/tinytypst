//! Locale-aware comparison of strings, for sorting bibliographies.
//!
//! This is separate because it comes with a megabyte of tables that are only
//! needed for citation styles that sort by text.

use icu_collator::Collator;
use icu_collator::options::CollatorOptions;
use icu_locale::Locale;

#[unsafe(no_mangle)]
extern "C" fn alloc(len: usize) -> *mut u8 {
    Box::leak(vec![0u8; len].into_boxed_slice()).as_mut_ptr()
}

/// Compare two strings. The buffer has the locale and both strings.
//
// Keep this in sync with `CollationOrd` in hayagriva.
#[unsafe(no_mangle)]
unsafe extern "C" fn compare(ptr: *mut u8, len: usize, first: usize, second: usize) -> i32 {
    let data = unsafe { Vec::from_raw_parts(ptr, len, len) };
    let data = std::str::from_utf8(&data).unwrap();
    let (locale, rest) = data.split_at(first);
    let (a, b) = rest.split_at(second);
    let ordering = if let Ok(locale) = locale.parse::<Locale>() {
        Collator::try_new(locale.into(), CollatorOptions::default()).unwrap().compare(a, b)
    } else {
        a.cmp(b)
    };
    ordering as i32
}
