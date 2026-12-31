// Draws the comparison in the README: node scripts/chart.js
// The numbers are those of the tables in the README.
import fs from 'node:fs';
import path from 'node:path';

const rows = [
  { factor: '6.6×', claim: 'smaller download', detail: 'Compiler and fonts, before the first render', values: [1.39, 9.15], unit: 'MB' },
  { factor: '5.2×', claim: 'sooner on screen', detail: 'Opening a page on 4G, nothing cached', values: [1.8, 9.3], unit: 's' },
  { factor: '2.1×', claim: 'faster edits', detail: 'Updating a 10-page document, in Chromium', values: [37, 78], unit: 'ms' },
];
const themes = {
  light: { surface: '#ffffff', text: '#191919', muted: '#666666', bars: ['#257de0', '#b4b4b4'], line: '#e4e4e4' },
  dark: { surface: '#191919', text: '#efefef', muted: '#9c9c9c', bars: ['#338ced', '#666666'], line: '#333333' },
};
const width = 840;
const rowHeight = 122;
const left = 456;
const longest = 280;
const bar = (x, y, w) => `M${x} ${y}h${w - 4}a4 4 0 0 1 4 4v14a4 4 0 0 1-4 4h${4 - w}z`;

for (const [name, c] of Object.entries(themes)) {
  const height = rows.length * rowHeight + 12;
  const label = rows.map((r) => `${r.claim}: tinytypst ${r.values[0]} ${r.unit}, typst.ts ${r.values[1]} ${r.unit}`).join('; ');
  const body = rows.map(({ factor, claim, detail, values, unit }, i) => {
    const top = i * rowHeight + 6;
    const bars = values.map((value, k) => {
      const y = top + 28 + k * 34;
      const w = (value / Math.max(...values)) * longest;
      return `<text x="${left - 12}" y="${y + 16.5}" text-anchor="end" font-size="16" fill="${k ? c.muted : c.text}" font-weight="${k ? 400 : 600}">${k ? 'typst.ts' : 'tinytypst'}</text>
<path d="${bar(left, y, w)}" fill="${c.bars[k]}"/>
<text x="${left + w + 10}" y="${y + 16.5}" font-size="16" fill="${k ? c.muted : c.text}" font-weight="${k ? 400 : 600}">${value} ${unit}</text>`;
    });
    return `${i ? `<path d="M24 ${top}H${width - 24}" stroke="${c.line}"/>` : ''}
<text x="24" y="${top + 58}" font-size="36" font-weight="700" fill="${c.text}">${factor}<tspan dx="10" font-size="20" font-weight="600">${claim}</tspan></text>
<text x="24" y="${top + 86}" font-size="14.5" fill="${c.muted}">${detail}</text>
${bars.join('\n')}`;
  });
  fs.writeFileSync(
    path.resolve(import.meta.dirname, `../docs/comparison-${name}.svg`),
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${label}" font-family="system-ui, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif">
<rect width="${width}" height="${height}" rx="10" fill="${c.surface}"/>
${body.join('\n')}
</svg>
`,
  );
}
