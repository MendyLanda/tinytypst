// The invoice layout. The app provides the data in these two files.
#let invoice = json("/invoice.json")
#let logo = if invoice.hasLogo { image("/logo", width: 100%, height: 100%, fit: "contain") }

#let brand = rgb(invoice.color)
#let muted = luma(110)

// Decimals are exact, unlike the floating-point numbers in JSON. Empty fields count as 0.
#let amount(number) = if number == "" { decimal(0) } else { decimal(str(number)) }

// Formats 1234.5 as 1,234.50, after the currency symbol.
#let money(value) = {
  let cents = str(int(calc.round(calc.abs(value) * 100)))
  while cents.len() < 3 { cents = "0" + cents }
  let whole = cents.slice(0, -2)
  let groups = whole.rev().clusters().chunks(3).map(array.join)
  if value < 0 [−]
  invoice.currency + groups.join(",").rev() + "." + cents.slice(-2)
}

// Rounded, so that the amounts on the invoice add up exactly.
#let item-total(item) = calc.round(amount(item.quantity) * amount(item.price), digits: 2)
#let subtotal = invoice.items.map(item-total).sum(default: decimal(0))
#let tax = calc.round(subtotal * amount(invoice.taxRate) / 100, digits: 2)

#set document(title: "Invoice " + invoice.number)
#set text(size: 10.5pt)
#set page(
  paper: "a4",
  margin: (x: 2cm, top: 2.2cm, bottom: 2cm),
  background: place(top, rect(width: 100%, height: 6pt, fill: brand)),
  footer: context {
    set text(size: 9pt, fill: muted)
    invoice.company
    h(1fr)
    [Page #counter(page).display("1 of 1", both: true)]
  },
)

#let label(body) = text(size: 9pt, fill: muted, body)

#grid(
  columns: (1fr, auto),
  align: (left + horizon, right + horizon),
  {
    if logo != none {
      box(width: 5cm, height: 1.8cm, align(left, logo))
      v(4pt)
    }
    text(size: 15pt, weight: "bold", invoice.company)
  },
  text(size: 28pt, weight: "bold", fill: brand)[Invoice],
)

#v(1cm)

#grid(
  columns: (1fr, auto, auto),
  column-gutter: 1.2cm,
  row-gutter: 7pt,
  label[Billed to], label[Invoice number], label[Date],
  invoice.customer, invoice.number, invoice.date,
)

#v(1cm)

#table(
  columns: (1fr, auto, auto, auto),
  align: (left, right, right, right),
  inset: (x: 8pt, y: 9pt),
  stroke: (x, y) => (bottom: if y == 0 { 1.2pt + brand } else { 0.5pt + luma(220) }),
  table.header(..([Description], [Quantity], [Price], [Amount]).map(strong)),
  ..for item in invoice.items {
    (
      item.description,
      str(item.quantity),
      money(amount(item.price)),
      money(item-total(item)),
    )
  },
)

#align(right, block(breakable: false, grid(
  columns: 2,
  align: right,
  column-gutter: 1cm,
  inset: (x: 8pt, y: 7pt),
  [Subtotal], money(subtotal),
  [Tax (#str(invoice.taxRate)%)], money(tax),
  grid.hline(stroke: 1.2pt + brand),
  text(size: 13pt, strong[Total]), text(size: 13pt, fill: brand, strong(money(subtotal + tax))),
)))

#if invoice.note != "" {
  v(1cm)
  label[Note]
  parbreak()
  invoice.note
}
