// Less common features that take little code to export.
#set document(title: "Features", date: datetime(year: 2024, month: 2, day: 3, hour: 1, minute: 2, second: 3))
#set page(width: 12cm, height: 16cm, margin: 1cm, numbering: "1", number-align: right)
#set text(font: "New Computer Modern", lang: "en", region: "US")
= Fonts and languages
#text(lang: "fr")[Français _emphase_ *gras*] #text(lang: "de", region: "AT")[Straße] #text(font: "DejaVu Sans Mono")[Mono]
#for i in range(33, 127) [#str.from-unicode(i) ] #for i in range(192, 382) [#str.from-unicode(i) ]
#set text(font: "Libertinus Serif")
#for i in range(33, 127) [#str.from-unicode(i) ] #for i in range(192, 382) [#str.from-unicode(i) ]
#text(tracking: 2pt, spacing: 150%, baseline: 1pt)[spaced] #text(dir: rtl)[abc] #text(weight: "semibold")[Semi] #text(stroke: gradient.linear(red, blue))[Outline]
#underline(stroke: 1pt + red, offset: 2pt)[a #strike[b #overline[c #highlight(fill: yellow, stroke: red)[d]]]]
$ mat(a, b; c, d)^(-1) = 1/(a d - b c) quad sqrt(x) quad bb(R) cal(F) frak(g) bold(v) $ <eq>
= Paints
#rect(fill: gradient.conic(red, yellow, blue)) #rect(stroke: 3pt + gradient.conic(red, blue)) #circle(fill: gradient.conic(..color.map.rainbow, angle: 40deg))
#rect(fill: gradient.linear(red, blue, angle: 30deg, space: oklab, relative: "parent")) #rect(fill: gradient.linear(red, blue).repeat(3, mirror: true)) #rect(fill: gradient.linear(red, blue).sharp(4))
#rect(fill: gradient.radial(red, blue.transparentize(50%), center: (30%, 30%), focal-center: (20%, 20%), focal-radius: 5%)) #text(fill: gradient.conic(red, blue))[Conic]
#rect(width: 3cm, fill: tiling(size: (10pt, 10pt), spacing: (2pt, 2pt), square(size: 8pt, fill: red, stroke: blue))) #text(fill: tiling(size: (4pt, 4pt), circle(radius: 2pt, fill: blue)))[Tiling] #rect(stroke: 3pt + tiling(size: (4pt, 4pt), circle(radius: 2pt, fill: tiling(size: (1pt, 1pt), square(size: 1pt)))))
#rect(fill: cmyk(10%, 20%, 30%, 40%), stroke: color.linear-rgb(10%, 20%, 30%)) #rect(fill: color.hsl(10deg, 50%, 50%), stroke: (left: red, right: 2pt + blue, top: (dash: "dotted"))) #rect(fill: luma(50%, 50%), radius: (left: 3pt, right: 20%))
#curve(fill: red, fill-rule: "even-odd", stroke: (paint: blue, miter-limit: 5, join: "miter"), curve.move((0pt, 0pt)), curve.quad((10pt, 20pt), (20pt, 0pt)), curve.cubic(none, (10pt, 30pt), (0pt, 10pt)), curve.close()) #polygon(fill: green, (0pt, 0pt), (10pt, 5pt), (3pt, 9pt))
#skew(ax: 10deg)[Skewed] #scale(x: -100%)[Mirrored] #rotate(90deg, reflow: true)[Rotated] #move(dx: 1e7pt)[]
#block(clip: true, radius: 3pt, height: 1cm)[#lorem(20)]
= Structure
#figure(kind: "x", supplement: [X], caption: figure.caption(position: top)[Top], alt: "Alternative")[Content] <x>
#figure(placement: top, scope: "parent", caption: [Nested], grid(columns: 2, figure(rect(), caption: [Inner]), figure(rect(), caption: [Inner 2])))
#grid(columns: 3, rows: (auto, 1cm), gutter: 3pt, grid.header([h], [h], [h]), grid.cell(rowspan: 2, fill: red)[a], [b], grid.cell(colspan: 1, stroke: blue)[c], [d], [e], grid.hline(), grid.vline(x: 1), grid.footer(grid.cell(colspan: 3)[f]))
#table(columns: 3, table.header(level: 1, [A], [B], [C]), table.cell(rowspan: 3)[tall], [1], [2], table.header(level: 2, table.cell(colspan: 2)[Sub]), [3], [4], ..range(80).map(str))
#enum(numbering: "1.a)", start: 3, tight: false, [One], enum.item(7)[Seven #enum[x][y]]) #list(marker: [•], [a #list[b #list[c]]]) #terms(tight: false, terms.item[T][D], terms.item[U][E])
#quote(attribution: [X])[Inline] #quote(block: true)[Block #footnote[In a quote #footnote[Nested]]]
#par(first-line-indent: 1em, hanging-indent: 1em)[#lorem(60)] #link("tel:123")[Call #strong[me]] #link(<eq>)[multi-line link #lorem(20)] #footnote(<fn>) #footnote[Shared] <fn>
#heading(level: 7)[Seven] #heading(outlined: false, bookmarked: true)[Bookmark] #heading(bookmarked: false)[None] #heading(level: 3)[Skip] #heading(level: 2)[Back]
#pdf.artifact[Decoration] #box(baseline: 20%, inset: 2pt, outset: 1pt, fill: aqua)[Box] #place(bottom, float: true)[Float] #place(center + horizon, rect(fill: red.transparentize(80%)))
#raw("a\n  b\nc", block: true) #raw("let x = 1;", lang: "js") #math.equation(block: true, alt: "x squared", $x^2$)
#set page(columns: 2, header: none, footer: context counter(page).display("1/1", both: true), margin: (inside: 2cm, outside: 1cm), binding: left)
#lorem(400)
#set page(numbering: "A", width: auto, height: auto)
#counter(page).update(1)
Last
