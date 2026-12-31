// Additional tests for things that we changed, but that the official test suite
// doesn't cover. The expected output comes from the unmodified compiler.

--- extra-svg-text-color-spaces paged ---
#for c in (
  rgb("#12345678"), luma(40%), cmyk(10%, 20%, 30%, 40%), oklab(50%, 0.1, 0.1),
  oklch(60%, 0.2, 40deg), color.hsl(30deg, 50%, 60%), color.hsv(30deg, 50%, 60%),
  color.linear-rgb(10%, 20%, 30%), oklab(50%, 0.1, 0.1, 50%),
) {
  text(fill: c)[Ab]
  text(fill: c, stroke: 0.2pt + c)[Cd]
}

--- extra-svg-text-paints paged ---
#set text(fill: gradient.linear(..color.map.rainbow))
Gradient with several words
#text(fill: gradient.radial(red, blue).sharp(3), size: 20pt)[Ag]
#text(fill: tiling(size: (4pt, 4pt), circle(radius: 1pt)), size: 20pt)[Ag]
#text(stroke: gradient.conic(red, blue), fill: green, size: 20pt)[Ag]

--- extra-svg-text-sizes-and-fonts paged ---
#for size in (8pt, 8.5pt, 12pt) {
  text(size: size)[ab _ab_ *ab* `ab` $a b$]
}
#text(font: "IBM Plex Sans")[ab]
#rotate(20deg)[ab] #scale(x: 200%)[ab]
#text(tracking: 2pt, baseline: 2pt)[ab]

--- extra-color-maps eval ---
#for (name, map) in dictionary(color.map) {
  assert(map.len() > 5, message: name)
  assert.eq(type(map.first()), color)
}
#assert.eq(color.map.turbo.first(), rgb("#23171bff"))
#assert.eq(color.map.crest.last(), color.map.crest.at(-1))

--- extra-hyphenate-languages paged ---
#set page(width: 60pt, margin: 5pt)
#set text(hyphenate: true, size: 8pt)
#for (lang, word) in (
  de: "Donaudampfschifffahrt", fr: "anticonstitutionnellement", es: "extraordinariamente",
  ru: "достопримечательность", hu: "megszentségteleníthetetlen", nl: "verantwoordelijkheid",
  pl: "niepodległość", fi: "järjestelmällisyys", tr: "çekoslovakyalı", el: "ηλεκτρονικός",
) {
  text(lang: lang, word)
  parbreak()
}

--- extra-line-break-southeast-asian paged ---
#set page(width: 50pt, margin: 5pt)
#set text(font: "Noto Sans", size: 8pt)
ภาษาไทยภาษาไทยภาษาไทย
ភាសាខ្មែរភាសាខ្មែរភាសាខ្មែរ
ພາສາລາວພາສາລາວພາສາລາວ
မြန်မာဘာသာစကားမြန်မာဘာသာ

--- extra-bibliography-sorting paged ---
#set page(width: 200pt)
#set text(lang: "sv", size: 6pt)
#let bib = bytes(("Ärlig", "Zebra", "Ådal", "adam", "Öberg", "Älg", "Émile", "eric", "O'Neil", "van Dam").enumerate().map(((i, name)) => "@book{k" + str(i) + ", title={T" + str(i) + "}, author={{" + name + "}}, year=" + str(2000 + i) + "}").join("\n"))
#bibliography(bib, full: true, style: "apa")

--- extra-bibliography-styles-and-languages paged ---
#set page(width: 200pt)
#set text(size: 5pt)
#let bib = bytes("@article{a, title={A Title}, author={Doe, Jane and Roe, Richard and Poe, Ann}, journal={Journal}, year=2020, month=3, volume=4, number=2, pages={10--20}}\n@book{b, title={Other}, author={Smith, John}, editor={Lee, Kim}, publisher={P}, year=2019, edition=2}")
#for (i, (style, lang, region)) in (
  ("apa", "de", "AT"), ("mla", "fr", "CA"), ("chicago-author-date", "es", none),
  ("ieee", "pt", "BR"), ("nature", "zh", "TW"), ("harvard-cite-them-right", "en", "GB"),
  ("nlm-citation-sequence", "ja", none), ("american-chemical-society", "xx", none), ("gb-7714-2015-numeric", "zh", "CN"),
).enumerate() {
  set text(lang: lang, region: region)
  bibliography(bib, full: true, style: style, group: str(i), target: label("none" + str(i)))
}

--- extra-raw-languages paged ---
#set text(size: 5pt)
#for (lang, code) in (
  py: "def f(x): return [x for _ in range(3)]", html: "<a href='x'>&amp;</a>",
  c: "#include <a.h>\nint main() { return 0x1F; }", json: "{\"a\": [1, null]}",
  tex: "\\frac{a}{b} % c", unknownlang: "just text",
) { raw(code, lang: lang, block: true) }

--- extra-raw-all-languages paged ---
#set page(width: 300pt)
#set text(size: 5pt)
#let code = "// comment # comment -- comment\nfunction f(x) { return \"a\\n\" + 0x1F * x; }\n<div class='a'><style>a { color: red; }</style><script>let y = `${1}`;</script></div>\n@foo def g(a: int = 1): # c\n  if a > 1.5 then print('b') end\nSELECT * FROM t WHERE id = 1; $var = array(1); key: [1, true]\n<?php echo $x; ?> {{ value }} \\begin{a} [section] a = \"b\"\n```js\nconst z = 1;\n```\n"
#for lang in ("asm", "bash", "bat", "bib", "c", "c++", "clj", "cmake", "cpp", "cs", "css", "csv", "dart", "diff", "dockerfile", "elixir", "elm", "erl", "fish", "go", "graphql", "groovy", "h", "haskell", "html", "ini", "java", "javascript", "json", "jsx", "julia", "kotlin", "latex", "less", "lisp", "lua", "makefile", "markdown", "matlab", "nginx", "nim", "nix", "ocaml", "pascal", "perl", "php", "powershell", "proto", "py", "r", "ruby", "rust", "scala", "scss", "sh", "sql", "svelte", "swift", "tcl", "toml", "ts", "tsx", "typescript", "v", "vim", "vue", "xml", "yaml", "zig") {
  raw(code, lang: lang, block: true)
}
