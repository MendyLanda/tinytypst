#set page(width: 10cm, height: auto, margin: (x: 1cm, y: 5mm))
#set text(font: "New Computer Modern", size: 10pt)
#set table(stroke: none)
#set enum(numbering: "a)")
#let theme = (accent: rgb(0, 100, 200), size: 9pt)
#let card(title, ..items) = block(width: 100%, stroke: (left: 2pt + theme.accent), inset: 8pt, fill: luma(245), breakable: false)[
  *#title* #for item in items.pos() [ - #item ]
]
#show raw.where(block: true): it => block(fill: luma(240), inset: 6pt, it)
#show figure.caption: emph
#card("Title", [One], [Two $x$])
#table(columns: 2, inset: 5pt, table.hline(), [*A*], [*B*], table.hline(stroke: 0.5pt), [1], [2], table.vline(x: 1))
#figure(grid(columns: (1fr, 1fr), rows: auto, [a], [b]), caption: [Grid], placement: none) <g>
See @g. #link("mailto:a@b.c")[Mail] #box(width: 1fr, line(length: 100%)) end\
#text(red, size: 1.2em, style: "italic", weight: 600)[Styled] #underline[u] #overline[o] #sym.arrow.r #emoji.face \u{e9}
#set text(font: "Libertinus Serif")
#curve(stroke: red, curve.move((0pt, 0pt)), curve.line((10pt, 5pt)), curve.cubic((5pt, 5pt), (10pt, 0pt), (20pt, 5pt)))
#context measure[abc].width #type(1) #int("3") #float("2.5") #(1, 2, 3).sum() #calc.max(1, 2) #(3, 1, 2).sorted() #("a": 1).keys()
$ mat(delim: "[", 1, 0; 0, 1) binom(n, k) integral.double_D f(x, y) dif x dif y arrow.r.double product_(k=1)^oo root(3, x) overline(x) tilde(y) dots.c thin #text(blue)[a] $
$ f(x) = cases(1 &"if" x in QQ, 0 &"otherwise") $
```json
{"a": [1, true]}
```
#let f(x, y: 1) = { if x > y { return x }; y }
#f(2, y: 3) #let (a, b) = (1, 2) #{ a + b } #(a: 1).at("a") #"%".repeat(3) #assert(true)
#set heading(numbering: none, outlined: false)
== Plain
#align(right)[Right] #h(1em) #linebreak() #pagebreak(weak: true)
