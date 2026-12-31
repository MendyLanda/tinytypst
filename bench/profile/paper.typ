#set page("a4", numbering: "1", columns: 2)
#set par(justify: true)
#set text(lang: "en", size: 10pt)
#set heading(numbering: "1.1")
#show link: underline

#align(center, text(17pt)[*A Synthetic Paper for Benchmarking*])
#outline()

#let words(seed, n) = {
  let pool = ("typesetting", "algorithm", "performance", "the", "of", "incremental", "layout", "and", "document", "considerable", "is", "with", "browser", "paragraph", "optimization", "a", "compilation", "representation", "result", "between")
  range(n).map(i => pool.at(calc.rem(i * i * 7 + i * seed + seed * 13, pool.len()))).join(" ")
}

#for s in range(1, 13) [
  = Section #s
  #words(s, 120).

  $ integral_0^infinity e^(-x^#s) dif x = sum_(k=0)^#s (binom(#[#s], k) x^k) / sqrt(1 + alpha_k) quad mat(1, 2; 3, #[#s]) $

  == Details
  #words(s + 3, 160). See also #ref(label("fig-" + str(s))).

  #figure(
    table(columns: 4, stroke: 0.5pt, ..range(20).map(i => [#(i * s)])),
    caption: [Values for section #s],
  ) #label("fig-" + str(s))

  ```rust
  fn main() { println!("section {}", 1); }
  ```

  #words(s + 5, 140)#footnote[Note #s.].
]
