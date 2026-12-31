#set page("a5", numbering: "1", header: context [Page #counter(page).display() #h(1fr) Book])
#set par(justify: true)
#set heading(numbering: "1.")
#outline()
#let pool = ("typesetting", "algorithm", "performance", "the", "of", "incremental", "layout", "and", "document", "considerable", "is", "with", "browser", "paragraph", "optimization", "a", "compilation", "representation", "result", "between")
#let words(seed, n) = range(n).map(i => pool.at(calc.rem(i * i * 7 + i * seed + seed * 13, pool.len()))).join(" ")
#for c in range(1, 41) [
  = Chapter #c
  #for p in range(12) [
    #words(c * 17 + p, 130). We know that $x_#p = (#c + sqrt(#[#p])) / 2$ holds.

  ]
]
