import { useState } from 'react';
import { TypstPages, useTypst } from 'tinytypst/react';
import { TypstWorker } from 'tinytypst/worker';
import template from './invoice.typ?raw';

// One compiler for the whole app. It is loaded when it is first used.
const typst = new TypstWorker({ assets: `${import.meta.env.BASE_URL}tinytypst/` });

const example = {
  company: 'Northwind Studio',
  color: '#0f766e',
  number: '2026-042',
  date: 'December 31, 2026',
  customer: 'Acme Inc.\n12 Harbor Street\nPortland, OR 97201',
  currency: '$',
  items: [
    { description: 'Brand identity design', quantity: 1, price: 2400 },
    { description: 'Website development, per hour', quantity: 32, price: 95 },
    { description: 'Hosting, per month', quantity: 12, price: 18.5 },
  ],
  taxRate: 8,
  note: 'Thank you for your business! Please pay within 30 days.',
};

export default function App() {
  const [invoice, setInvoice] = useState(example);
  const [logo, setLogo] = useState(null);
  // What users enter is passed as files, and never becomes a part of the Typst source.
  const { document, diagnostics, error, loading } = useTypst(typst, template, {
    files: { 'invoice.json': { ...invoice, hasLogo: !!logo }, logo },
  });
  const errors = error ? [error] : diagnostics.filter((d) => d.severity === 'error');

  const update = (changes) => setInvoice({ ...invoice, ...changes });
  const updateItem = (index, changes) =>
    update({ items: invoice.items.map((item, i) => (i === index ? { ...item, ...changes } : item)) });

  function removeLogo(event) {
    event.target.form.elements.logo.value = '';
    setLogo(null);
  }

  return (
    <main>
      <form onSubmit={(event) => event.preventDefault()}>
        <h1>Invoice editor</h1>

        <div className="row">
          <Field label="Company" value={invoice.company} onChange={(company) => update({ company })} />
          <Field label="Brand color" type="color" value={invoice.color} onChange={(color) => update({ color })} />
        </div>

        <div className="row">
          <label>
            Logo (PNG, JPG or SVG)
            <input name="logo" type="file" accept=".png,.jpg,.jpeg,.svg" onChange={(e) => setLogo(e.target.files[0] ?? null)} />
          </label>
          {logo && <button type="button" onClick={removeLogo}>Remove logo</button>}
        </div>

        <div className="row">
          <Field label="Invoice number" value={invoice.number} onChange={(number) => update({ number })} />
          <Field label="Date" value={invoice.date} onChange={(date) => update({ date })} />
        </div>

        <label>
          Customer
          <textarea rows="3" value={invoice.customer} onChange={(e) => update({ customer: e.target.value })} />
        </label>

        <fieldset>
          <legend>Items</legend>
          {invoice.items.map((item, i) => (
            <div className="item" key={i}>
              <Field label="Description" value={item.description} onChange={(description) => updateItem(i, { description })} />
              <Field label="Quantity" type="number" value={item.quantity} onChange={(quantity) => updateItem(i, { quantity })} />
              <Field label="Price" type="number" value={item.price} onChange={(price) => updateItem(i, { price })} />
              <button
                type="button"
                aria-label={`Remove item ${i + 1}`}
                onClick={() => update({ items: invoice.items.filter((_, other) => other !== i) })}
              >
                ×
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => update({ items: [...invoice.items, { description: '', quantity: 1, price: 0 }] })}
          >
            Add item
          </button>
        </fieldset>

        <Field label="Tax (%)" type="number" value={invoice.taxRate} onChange={(taxRate) => update({ taxRate })} />

        <label>
          Note
          <textarea rows="3" value={invoice.note} onChange={(e) => update({ note: e.target.value })} />
        </label>
      </form>

      <section aria-label="Preview" aria-busy={loading}>
        {errors.length > 0 && (
          <p className="error" role="alert">
            The preview could not be updated: {errors.map((e) => e.message).join(', ')}
          </p>
        )}
        {!document && loading && <p>Loading preview…</p>}
        <TypstPages document={document} alt="Invoice" />
      </section>
    </main>
  );
}

function Field({ label, type = 'text', value, onChange }) {
  // An empty number field stays empty, and counts as 0 in the invoice.
  const parse = (text) => (type === 'number' && text !== '' ? Number(text) : text);
  return (
    <label>
      {label}
      <input type={type} step="any" value={value} onChange={(e) => onChange(parse(e.target.value))} />
    </label>
  );
}
