#set document(title: "Profile", author: "A")
#set page(paper: "us-letter", margin: 2cm, numbering: "1 / 1", header: [Head #h(1fr) *Right*], footer: context align(center, counter(page).display()))
#set par(justify: true, leading: 0.6em, first-line-indent: 1em)
#set text(size: 11pt, lang: "en", fill: rgb("#222"))
#set heading(numbering: "1.1")
#set list(marker: [--])
#set math.equation(numbering: "(1)")
#show heading.where(level: 1): it => block(below: 1em, text(blue.darken(20%), it))
#show link: underline
#show "Typst": name => strong(name)
#show regex("\d{4}"): set text(red)
#let note(body, color: yellow) = box(fill: color.lighten(60%), inset: 4pt, radius: 2pt, stroke: 0.5pt + gray, body)
#let data = (name: "x", values: (1, 2, 3).map(x => x * 2).filter(x => x > 2), nested: (a: 1.5))
#align(center)[#text(20pt, weight: "bold")[Title] \ Someone \ #datetime(year: 2024, month: 5, day: 1).display("[month repr:long] [day], [year]")]
#outline(depth: 2)
= Introduction <intro>
Typst in 2024 has _emphasis_, *strong*, `code`, "smart quotes", #smallcaps[Small], #super[2], #sub[3], #strike[no], #highlight[yes], #lower("ABC") #upper("abc"), and https://typst.app. See @intro, @tab, @eq and a note#footnote[With _text_.]. #note[Boxed #data.values.len()] #lorem(40)
+ One
+ Two
  - Nested
  - Items
/ Term: Description
== Math
$ sum_(i=1)^n i = (n(n+1))/2, quad vec(a, b) dot mat(1, 2; 3, 4) != cases(x &"if" x > 0, -x &"else") $ <eq>
Inline $alpha -> beta$, $sqrt(x^2 + y_1)$, $bb(R)$, $cal(F)$, $hat(x)$, $lr([a/b])$, $lim_(x->0) sin x$, $abs(x) <= norm(y)$.
$ a &= b + c \ &= underbrace(d + e, "sum") $
#figure(table(columns: (1fr, auto, 2cm), align: (left, center, right), stroke: 0.5pt, fill: (x, y) => if y == 0 { luma(230) }, table.header[A][B][C], [1], [2], [3], table.cell(colspan: 2)[Wide], [6]), caption: [Table]) <tab>
#figure(rect(width: 50%, height: 1cm, fill: gradient.linear(red, blue)), caption: "Shape")
#grid(columns: 2, gutter: 1em, [Left #lorem(20)], [Right #lorem(20)])
#columns(2)[#lorem(60) #colbreak() #lorem(30)]
#quote(attribution: [Me], block: true)[Quoted]
#stack(dir: ltr, spacing: 4pt, circle(radius: 5pt), square(size: 10pt), ellipse(width: 10pt), line(length: 1cm), polygon((0pt, 0pt), (5pt, 0pt), (0pt, 5pt)))
#place(top + right, rotate(10deg)[Rotated]) #scale(80%)[Scaled] #move(dx: 2pt)[Moved] #hide[Hidden] #pad(4pt)[Padded] #v(1em)
```python
def f(x):
    return "a" + str(x)  # comment
```
```typ
#let x = 1
```
#for i in range(3) { if calc.rem(i, 2) == 0 [Even #i] else [Odd #i, ] }
#let i = 0; #while i < 2 { i += 1 }
#context { let c = counter(heading).get(); let s = state("s", 0); [#c.first() #s.get() #here().page()] }
#str(calc.round(3.14159, digits: 2)) #"a,b".split(",").join("-") #"abc".replace("b", "x") #repr((1, "a"))
#pagebreak()
#set page(flipped: true, columns: 2)
= Appendix
#lorem(100)
#enum(start: 3)[A][B] #terms(([T], [D])) #ref(<intro>, supplement: "Sec.")
