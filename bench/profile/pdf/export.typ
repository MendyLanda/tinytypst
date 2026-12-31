// What is only relevant for exporting PDFs, in addition to the other documents.
#set document(title: [An _export_], author: ("A", "B"), keywords: ("x", "y"), description: "About", date: datetime(year: 2024, month: 2, day: 3))
#set page(width: 14cm, height: 18cm, margin: 1.5cm, numbering: "i", fill: luma(250), background: rotate(30deg, text(40pt, luma(230))[Draft]))
#set heading(numbering: "1.")
#set par(justify: true)
#outline()
#outline(target: figure)
= Images <images>
#figure(image("photo.jpg", width: 4cm, alt: "A photo"), caption: [A photo]) <photo>
#image("icon.png", width: 1cm) #image("gray.png", width: 1cm, scaling: "pixelated")
#image(bytes("<svg xmlns='http://www.w3.org/2000/svg' width='80' height='40' viewBox='0 0 80 40'><defs><linearGradient id='g'><stop offset='0' stop-color='red'/><stop offset='1' stop-color='blue' stop-opacity='.5'/></linearGradient><clipPath id='c'><circle cx='20' cy='20' r='15'/></clipPath></defs><rect width='80' height='40' fill='url(#g)'/><g clip-path='url(#c)' opacity='.5'><path d='M0 0L40 40Q10 5 40 0C1 2 3 4 5 6Z' stroke='green' stroke-dasharray='3 2' fill='#ff0'/></g><text x='30' y='20' font-family='Libertinus Serif' font-size='9'>Label</text></svg>"), format: "svg", width: 3cm)
#box(clip: true, radius: 4pt, width: 1cm, height: 1cm, image("photo.jpg", height: 1cm))
= Tables
#figure(table(
  columns: (1fr, auto, 2cm),
  fill: (_, y) => if calc.odd(y) { aqua.lighten(70%) },
  align: (left, center, right),
  table.header([Name], [Value], [$x$]),
  [A], table.cell(colspan: 2)[Both], table.cell(rowspan: 2)[Tall], [1], [2], [3], [4],
  table.footer([Sum], [5], [6]),
), caption: [Data])
#table(columns: 2, stroke: (x, y) => (bottom: 0.5pt + red), ..range(60).map(i => [#i]))
= Links and lists
See @photo, @images, #link("https://example.com")[a page], #link(<photo>)[here], #link((page: 1, x: 0pt, y: 0pt))[there], and a note#footnote[Note with a #link("https://example.org").].
- a
- b
  + c
  + d
/ Term: What it means
#quote(block: true, attribution: [Someone])[Words]
```rust
fn main() { println!("Hi"); }
```
Inline `code`, #strike[old], #underline[under], #highlight[high], #super[up], #sub[down], #smallcaps[Small], #text(fill: gradient.linear(red, blue))[gradient], #text(stroke: 0.3pt + red)[outlined], #text(lang: "de")[Wörter]
= Shapes
#rect(fill: gradient.linear(red, yellow, blue), stroke: 2pt + rgb(0, 0, 255, 50%), radius: 3pt)
#circle(fill: gradient.radial(white, black), radius: 5mm)
#rect(fill: red.transparentize(50%), stroke: (dash: "dashed", cap: "round", join: "bevel", paint: green))
#ellipse(fill: cmyk(10%, 20%, 30%, 0%)) #polygon.regular(fill: oklch(60%, 0.2, 30deg), vertices: 5) #line(length: 50%, stroke: gray)
#rotate(20deg, scale(80%, square(size: 5mm, fill: olive)))
#place(top + right, dx: 2pt)[Placed]
#columns(2)[#lorem(30) #colbreak() #lorem(20)]
$ sum_(k=1)^n k = integral_0^1 f(x) dif x + mat(1, 2; 3, 4) $ <eq>
#pagebreak()
#set page(flipped: true, header: [Header], footer: [Footer])
== Deep
=== Deeper
#hide[Hidden] #repeat[.] #lorem(80)
