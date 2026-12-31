//! Makes partial fonts, in which the outlines of less common glyphs are zeros.
//!
//! Everything else stays exactly the same, at the same place. So layout can't
//! differ, and the compiler can tell when it needs an outline that isn't there.
//! The zeros disappear with compression.

use std::collections::{BTreeMap, BTreeSet};
use std::ops::Range;
use std::sync::atomic::Ordering;

use rustybuzz::{Face, Feature, Script, UnicodeBuffer};
use ttf_parser::{GlyphId, Tag};

/// Also returns the parts that were left out, but aren't outlines.
pub fn partial(data: &[u8], math: bool, more: bool) -> (Vec<u8>, Vec<Range<usize>>) {
    let mut other = vec![];
    let face = Face::from_slice(data, 0).unwrap();
    let mut keep = if math { math_glyphs(&face, more) } else { text_glyphs(&face) };
    let mut out = data.to_vec();
    let raw = ttf_parser::RawFace::parse(data, 0).unwrap();
    let offset = |tag| {
        let table = raw.table(Tag::from_bytes(tag))?;
        Some((table.as_ptr() as usize - data.as_ptr() as usize, table))
    };
    if let Some((start, table)) = offset(b"CFF ") {
        let cff = Cff::parse(table);
        let out = &mut out;
        cff.char_strings.leave_out(&mut out[start..], |i| !keep.contains(&(i as u16)));

        // Leave out all subroutines and add back those that turn out to be used.
        let subroutines = [&cff.global, &cff.local];
        let mut used = [BTreeSet::new(), BTreeSet::new()];
        loop {
            let mut test = out.clone();
            for (index, used) in subroutines.iter().zip(&used) {
                for (_, range) in index.ranges.iter().enumerate().filter(|(i, _)| !used.contains(i)) {
                    test[start..][range.clone()].fill(0);
                }
            }
            let face = Face::from_slice(&test, 0).unwrap();
            let base = test.as_ptr() as usize + start;
            let mut complete = true;
            for &glyph in &keep {
                tinyres::LAST_MISSING.store(0, Ordering::Relaxed);
                outline(&face, GlyphId(glyph));
                let missing = tinyres::LAST_MISSING.load(Ordering::Relaxed);
                if missing != 0 {
                    let found = subroutines.iter().zip(&mut used).any(|(index, used)| {
                        let at = index.ranges.iter().position(|r| base + r.start == missing && !r.is_empty());
                        at.inspect(|&i| _ = used.insert(i)).is_some()
                    });
                    assert!(found, "an outline is missing");
                    complete = false;
                }
            }
            if complete {
                break;
            }
        }
        for (index, used) in subroutines.iter().zip(&used) {
            index.leave_out(&mut out[start..], |i| !used.contains(&i));
        }
        // Nothing uses the names of glyphs.
        out[start..][cff.names.clone()].fill(0);
        other.push(start + cff.names.start..start + cff.names.end);
        // The charset only matters for outlines that refer to others by name.
        // None of those that are kept do, which is verified below.
        if let Some(at) = cff.charset.filter(|&at| table[at] == 0) {
            let len = 2 * (cff.char_strings.ranges.len() - 1);
            out[start..][at + 1..][..len].fill(0);
            other.push(start + at + 1..start + at + 1 + len);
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
        // Nothing uses the names of glyphs, which are after the header.
        if let Some((start, table)) = offset(b"post") {
            out[start..][32..table.len()].fill(0);
            other.push(start + 32..start + table.len());
        }
        // Instructions are never executed. They are only copied to PDFs.
        for tag in [b"cvt ", b"fpgm", b"prep"] {
            if let Some((start, table)) = offset(tag) {
                out[start..][..table.len()].fill(0);
                other.push(start..start + table.len());
            }
        }
    }
    check(data, &out, &keep);
    (out, other)
}

/// What PDF export needs in addition.
pub fn export(data: &[u8], ranges: &[Range<usize>]) -> Vec<u8> {
    let mut out = vec![];
    for range in ranges {
        out.extend((range.start as u32).to_le_bytes());
        out.extend((range.len() as u32).to_le_bytes());
        out.extend(&data[range.clone()]);
    }
    out
}

/// Verify that all outlines are either correct or known to be missing.
fn check(before: &[u8], after: &[u8], keep: &BTreeSet<u16>) {
    let (a, b) = (Face::from_slice(before, 0).unwrap(), Face::from_slice(after, 0).unwrap());
    for glyph in (0..a.number_of_glyphs()).map(GlyphId) {
        tinyres::LAST_MISSING.store(0, Ordering::Relaxed);
        let after = outline(&b, glyph);
        if tinyres::LAST_MISSING.load(Ordering::Relaxed) != 0 {
            assert!(!keep.contains(&glyph.0));
        } else {
            assert_eq!(outline(&a, glyph), after);
        }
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

/// The parts of a CFF table that are of interest here.
struct Cff {
    char_strings: Index,
    global: Index,
    local: Index,
    /// The contents of the string INDEX, which has the names of glyphs.
    names: Range<usize>,
    charset: Option<usize>,
}

/// An INDEX has a count, the size of offsets, the offsets, and then the data.
struct Index {
    offsets: Range<usize>,
    size: usize,
    ranges: Vec<Range<usize>>,
    end: usize,
}

impl Cff {
    fn parse(cff: &[u8]) -> Self {
        let names = Index::parse(cff, usize::from(cff[2]));
        let dicts = Index::parse(cff, names.end);
        let strings = Index::parse(cff, dicts.end);
        let global = Index::parse(cff, strings.end);
        let top = operands(&cff[dicts.ranges[0].clone()]);
        let private = &top[&18];
        let start = private[1];
        let local = operands(&cff[start..][..private[0]]).get(&19).map(|o| start + o[0]);
        Self {
            char_strings: Index::parse(cff, top[&17][0]),
            global,
            local: local.map(|at| Index::parse(cff, at)).unwrap_or_else(Index::empty),
            names: strings.ranges[0].start..strings.end,
            charset: top.get(&15).map(|o| o[0]).filter(|&at| at > 2),
        }
    }
}

impl Index {
    fn empty() -> Self {
        Self { offsets: 0..0, size: 0, ranges: vec![], end: 0 }
    }

    fn parse(cff: &[u8], at: usize) -> Self {
        let count = usize::from(u16::from_be_bytes([cff[at], cff[at + 1]]));
        if count == 0 {
            return Self { end: at + 2, ..Self::empty() };
        }
        let size = usize::from(cff[at + 2]);
        let offsets = at + 3..at + 3 + (count + 1) * size;
        let base = offsets.end - 1;
        let positions: Vec<_> = cff[offsets.clone()]
            .chunks(size)
            .map(|c| base + c.iter().fold(0, |n, &b| n << 8 | usize::from(b)))
            .collect();
        let ranges = positions.windows(2).map(|w| w[0]..w[1]).collect();
        Self { offsets, size, ranges, end: positions[count] }
    }

    /// Replace items with zeros. Of successive ones, make all but the last empty,
    /// so that their offsets are the same and compress well.
    fn leave_out(&self, cff: &mut [u8], out: impl Fn(usize) -> bool) {
        for (i, range) in self.ranges.iter().enumerate() {
            if !out(i) {
                continue;
            }
            assert!(cff[range.clone()].first().is_none_or(|&b| b != 0));
            cff[range.clone()].fill(0);
            if i > 0 && out(i - 1) {
                let offsets = &mut cff[self.offsets.clone()];
                offsets.copy_within((i - 1) * self.size..i * self.size, i * self.size);
            }
        }
    }
}

/// The integer operands of the operators in a DICT, without two-byte operators.
fn operands(dict: &[u8]) -> BTreeMap<u8, Vec<usize>> {
    let mut out = BTreeMap::new();
    let mut stack = vec![];
    let mut at = 0;
    while at < dict.len() {
        let b = dict[at];
        let int = |n: usize| dict[at + 1..][..n].iter().fold(0, |v, &b| v << 8 | usize::from(b));
        at += match b {
            12 => (stack.clear(), 2).1,
            0..=21 => (_ = out.insert(b, std::mem::take(&mut stack)), 1).1,
            28 => (stack.push(int(2)), 3).1,
            29 => (stack.push(int(4)), 5).1,
            30 => 2 + dict[at + 1..].iter().position(|b| b & 15 == 15 || b >> 4 == 15).unwrap(),
            32..=246 => (stack.push(usize::from(b).wrapping_sub(139)), 1).1,
            247..=250 => (stack.push((usize::from(b) - 247) * 256 + int(1) + 108), 2).1,
            _ => (stack.push(0), 2).1,
        };
    }
    out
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

fn math_glyphs(face: &Face, more: bool) -> BTreeSet<u16> {
    let mut out = BTreeSet::from([0]);
    let all = [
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
        0x1d400..=0x1d49b,
        0x1d49c..=0x1d4b5,
        0x1d538..=0x1d551,
        0x1d6a4..=0x1d6a5,
        0x1d6a8..=0x1d755,
        0x1d7ce..=0x1d7d7,
    ];
    let feature = |tag, value| Feature::new(Tag::from_bytes(tag), value, ..);
    let forms = [vec![], vec![feature(b"ssty", 1)], vec![feature(b"ssty", 2)], vec![feature(b"dtls", 1)], vec![feature(b"flac", 1)]];
    // What most documents need: Letters, digits, and the most common symbols.
    let common = [
        0x20..=0x7e,
        0x391..=0x3c9,
        0x3d5..=0x3d5,
        0x3f5..=0x3f5,
        0x1d434..=0x1d467,
        0x1d6fc..=0x1d71b,
    ];
    let symbols = "¬±·×÷…′″‴ℎℏℓℝℕℤℚℂ←↑→↓↔↦⇒⇔⇐∀∂∃∅∆∇∈∉∋∎∏∑−∓∕∗∘∙√∝∞∠∣∥∧∨∩∪∫∴∼≃≅≈≔≠≡≤≥≪≫≺≻⊂⊃⊆⊇⊕⊗⊢⊤⊥⊨⋀⋁⋂⋃⋅⋆⋮⋯⋱⌈⌉⌊⌋⟨⟩⟶⟹‖\u{300}\u{301}\u{302}\u{303}\u{304}\u{305}\u{307}\u{308}\u{30c}\u{332}\u{20d7}⏞⏟⏜⏝";
    let chars: Vec<char> = if more {
        all.into_iter().flatten().filter_map(char::from_u32).collect()
    } else {
        common.into_iter().flatten().filter_map(char::from_u32).chain(symbols.chars()).collect()
    };
    for c in chars {
        if face.glyph_index(c).is_some() {
            for features in &forms {
                shape(face, c.encode_utf8(&mut [0; 4]), features, &mut out);
            }
        }
    }
    // `cal` and `scr` select the two styles of script letters like this.
    if more {
        let script = (0x1d49c..=0x1d4b5).filter_map(char::from_u32).chain("ℬℰℱℋℐℒℳℛ".chars());
        for c in script {
            for selector in ['\u{fe00}', '\u{fe01}'] {
                for features in &forms {
                    shape(face, &format!("{c}{selector}"), features, &mut out);
                }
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
