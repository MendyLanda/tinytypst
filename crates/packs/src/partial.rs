//! Makes partial fonts, in which the outlines of less common glyphs are zeros.
//!
//! Everything else stays exactly the same, at the same place. So layout can't
//! differ, and the compiler can tell when it needs an outline that isn't there.
//! The zeros disappear with compression.

use std::collections::BTreeSet;

use rustybuzz::{Face, Feature, Script, UnicodeBuffer};
use ttf_parser::{GlyphId, Tag};

pub fn partial(data: &[u8], math: bool) -> Vec<u8> {
    let face = Face::from_slice(data, 0).unwrap();
    let keep = if math { math_glyphs(&face) } else { text_glyphs(&face) };
    let mut out = data.to_vec();
    let raw = ttf_parser::RawFace::parse(data, 0).unwrap();
    let offset = |tag| {
        let table = raw.table(Tag::from_bytes(tag))?;
        Some((table.as_ptr() as usize - data.as_ptr() as usize, table))
    };
    if let Some((start, table)) = offset(b"CFF ") {
        for (glyph, range) in char_strings(table).into_iter().enumerate() {
            // Zero isn't a valid operator, so it marks a missing outline.
            if !keep.contains(&(glyph as u16)) {
                assert_ne!(table[range.start], 0);
                out[start..][range].fill(0);
            }
        }
    } else {
        let (start, table) = offset(b"glyf").unwrap();
        let loca = ttf_parser::loca::Table::parse(
            face.tables().maxp.number_of_glyphs,
            face.tables().head.index_to_location_format,
            offset(b"loca").unwrap().1,
        )
        .unwrap();
        // Components of glyphs that are kept have to be kept as well.
        let mut keep = keep;
        let mut todo: Vec<u16> = keep.iter().copied().collect();
        while let Some(glyph) = todo.pop() {
            if let Some(range) = loca.glyph_range(GlyphId(glyph)) {
                todo.extend(components(&table[range]).into_iter().filter(|&c| keep.insert(c)));
            }
        }
        for glyph in 0..face.number_of_glyphs() {
            if let Some(range) = loca.glyph_range(GlyphId(glyph))
                && !keep.contains(&glyph)
            {
                assert_ne!(table[range.start..][..2], [0, 0]);
                out[start..][range].fill(0);
            }
        }
        // Instructions are never executed. They are only copied to PDFs.
        for tag in tinyres::HINT_TABLES {
            if let Some((start, table)) = offset(tag) {
                out[start..][..table.len()].fill(0);
            }
        }
    }
    check(data, &out, &keep_all(&face, &out));
    out
}

/// The tables with instructions, which PDF export adds again.
pub fn hints(data: &[u8]) -> Vec<u8> {
    let raw = ttf_parser::RawFace::parse(data, 0).unwrap();
    let tables = tinyres::HINT_TABLES.into_iter();
    tables.filter_map(|tag| raw.table(Tag::from_bytes(tag))).flatten().copied().collect()
}

/// The glyphs that have the same outline in both versions.
fn keep_all(face: &Face, out: &[u8]) -> BTreeSet<u16> {
    let other = Face::from_slice(out, 0).unwrap();
    (0..face.number_of_glyphs())
        .map(GlyphId)
        .filter(|&g| outline(&other, g).is_some() == outline(face, g).is_some())
        .map(|g| g.0)
        .collect()
}

/// Verify that all outlines that are there are correct.
fn check(before: &[u8], after: &[u8], keep: &BTreeSet<u16>) {
    let (a, b) = (Face::from_slice(before, 0).unwrap(), Face::from_slice(after, 0).unwrap());
    for &glyph in keep {
        assert_eq!(outline(&a, GlyphId(glyph)), outline(&b, GlyphId(glyph)));
    }
}

fn outline(face: &Face, glyph: GlyphId) -> Option<String> {
    struct Path(String);
    impl ttf_parser::OutlineBuilder for Path {
        fn move_to(&mut self, x: f32, y: f32) {
            self.0 += &format!("M{x} {y}");
        }
        fn line_to(&mut self, x: f32, y: f32) {
            self.0 += &format!("L{x} {y}");
        }
        fn quad_to(&mut self, a: f32, b: f32, x: f32, y: f32) {
            self.0 += &format!("Q{a} {b} {x} {y}");
        }
        fn curve_to(&mut self, a: f32, b: f32, c: f32, d: f32, x: f32, y: f32) {
            self.0 += &format!("C{a} {b} {c} {d} {x} {y}");
        }
        fn close(&mut self) {
            self.0 += "Z";
        }
    }
    let mut path = Path(String::new());
    face.outline_glyph(glyph, &mut path)?;
    Some(path.0)
}

/// The ranges of the char strings in a CFF table.
fn char_strings(cff: &[u8]) -> Vec<std::ops::Range<usize>> {
    // An INDEX has a count, the size of offsets, the offsets, and then the data.
    let index = |at: usize| {
        let count = usize::from(u16::from_be_bytes([cff[at], cff[at + 1]]));
        if count == 0 {
            return (vec![], at + 2);
        }
        let size = usize::from(cff[at + 2]);
        let offset = |i: usize| {
            cff[at + 3 + i * size..][..size].iter().fold(0, |n, &b| n << 8 | usize::from(b))
        };
        let base = at + 2 + (count + 1) * size;
        let ranges = (0..count).map(|i| base + offset(i)..base + offset(i + 1)).collect();
        (ranges, base + offset(count))
    };
    let (_, end) = index(usize::from(cff[2]));
    let (dicts, _) = index(end);
    // Find the operator for char strings (17) in the top dictionary.
    let dict = &cff[dicts[0].clone()];
    let (mut at, mut operand) = (0, 0);
    while at < dict.len() {
        let b = usize::from(dict[at]);
        let int = |n: usize| dict[at + 1..][..n].iter().fold(0, |v, &b| v << 8 | usize::from(b));
        at += match b {
            17 => return index(operand).0,
            12 => 2,
            0..=21 => 1,
            28 => (operand = int(2), 3).1,
            29 => (operand = int(4), 5).1,
            30 => 2 + dict[at + 1..].iter().position(|b| b & 15 == 15 || b >> 4 == 15).unwrap(),
            32..=246 => 1,
            _ => 2,
        };
    }
    panic!("no char strings");
}

fn components(glyph: &[u8]) -> Vec<u16> {
    let mut out = vec![];
    if glyph.first().is_none_or(|&b| b < 128) {
        return out;
    }
    let read = |at: usize| u16::from_be_bytes([glyph[at], glyph[at + 1]]);
    let mut at = 10;
    loop {
        let flags = read(at);
        out.push(read(at + 2));
        at += 4 + if flags & 1 != 0 { 4 } else { 2 };
        at += if flags & 8 != 0 { 2 } else if flags & 0x40 != 0 { 4 } else if flags & 0x80 != 0 { 8 } else { 0 };
        if flags & 0x20 == 0 {
            return out;
        }
    }
}

fn shape(face: &Face, text: &str, features: &[Feature], out: &mut BTreeSet<u16>) {
    let mut buffer = UnicodeBuffer::new();
    buffer.push_str(text);
    if face.tables().math.is_some() {
        // Fonts have variants for scripts only with this.
        buffer.set_script(Script::from_iso15924_tag(Tag::from_bytes(b"math")).unwrap());
    }
    let shaped = rustybuzz::shape(face, features, buffer);
    out.extend(shaped.glyph_infos().iter().map(|info| info.glyph_id as u16));
}

fn text_glyphs(face: &Face) -> BTreeSet<u16> {
    let mut out = BTreeSet::from([0]);
    // Latin, punctuation, and some symbols.
    let ranges = [0x20..=0x7e, 0xa0..=0x17f, 0x2010..=0x2044, 0x20ac..=0x20ac, 0x2116..=0x2122, 0x2190..=0x2193, 0x2212..=0x2212];
    for c in ranges.into_iter().flatten().filter_map(char::from_u32) {
        shape(face, c.encode_utf8(&mut [0; 4]), &[], &mut out);
    }
    // Ligatures and contextual forms.
    let ascii = || ' '..='~';
    for a in ascii() {
        for b in ascii() {
            shape(face, &format!("{a}{b}"), &[], &mut out);
        }
    }
    for c in ascii() {
        shape(face, &format!("ff{c}"), &[], &mut out);
    }
    // Typographic superscripts (also for footnotes), subscripts, and small caps.
    for tag in [b"sups", b"subs", b"smcp"] {
        let feature = Feature::new(Tag::from_bytes(tag), 1, ..);
        for c in ascii() {
            shape(face, c.encode_utf8(&mut [0; 4]), &[feature], &mut out);
        }
    }
    out
}

fn math_glyphs(face: &Face) -> BTreeSet<u16> {
    let mut out = BTreeSet::from([0]);
    let ranges = [
        0x20..=0x7e,
        0xa0..=0xff,
        // Greek
        0x391..=0x3c9,
        0x3d1..=0x3f6,
        // Punctuation, primes, and accents
        0x2010..=0x2057,
        0x20d0..=0x20ef,
        0x300..=0x338,
        // Letterlike symbols, arrows, and operators
        0x2100..=0x214f,
        0x2190..=0x21ff,
        0x2200..=0x22ff,
        // Delimiters
        0x2308..=0x230b,
        0x239b..=0x23b3,
        0x23dc..=0x23e1,
        0x27e6..=0x27ef,
        0x27f5..=0x27ff,
        0x2a00..=0x2a06,
        0x2a7d..=0x2a7e,
        // Bold, italic, script, and double-struck letters
        0x1d400..=0x1d467,
        0x1d49c..=0x1d4b5,
        0x1d538..=0x1d551,
        0x1d6a4..=0x1d6a5,
        0x1d6e2..=0x1d71b,
        0x1d7ce..=0x1d7d7,
    ];
    let feature = |tag, value| Feature::new(Tag::from_bytes(tag), value, ..);
    let forms = [vec![], vec![feature(b"ssty", 1)], vec![feature(b"ssty", 2)], vec![feature(b"dtls", 1)], vec![feature(b"flac", 1)]];
    for c in ranges.into_iter().flatten().filter_map(char::from_u32) {
        if face.glyph_index(c).is_some() {
            for features in &forms {
                shape(face, c.encode_utf8(&mut [0; 4]), features, &mut out);
            }
        }
    }
    // Larger variants and the parts of stretched glyphs.
    let variants = face.tables().math.unwrap().variants.unwrap();
    for glyph in out.clone() {
        for direction in [variants.vertical_constructions, variants.horizontal_constructions] {
            let Some(construction) = direction.get(GlyphId(glyph)) else { continue };
            out.extend(construction.variants.into_iter().map(|v| v.variant_glyph.0));
            for part in construction.assembly.iter().flat_map(|a| a.parts) {
                out.insert(part.glyph_id.0);
            }
        }
    }
    out
}
