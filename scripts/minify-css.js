// Minify all public CSS into .min.css copies (npm run build:css).
// Layouts reference the .min files; edit the sources, then rebuild.
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'public', 'css');
const files = fs.readdirSync(SRC).filter(f => f.endsWith('.css') && !f.endsWith('.min.css'));

let totalIn = 0;
let totalOut = 0;
for (const f of files) {
  const raw = fs.readFileSync(path.join(SRC, f), 'utf8');
  let css = raw;
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');        // strip comments
  css = css.replace(/\s+/g, ' ');                      // collapse whitespace
  css = css.replace(/\s*([{}:;,>~+])\s*/g, '$1');     // tighten punctuation
  css = css.replace(/;}/g, '}');                      // drop trailing semicolons
  css = css.trim();
  const outName = f.replace(/\.css$/, '.min.css');
  fs.writeFileSync(path.join(SRC, outName), css);
  totalIn += raw.length;
  totalOut += css.length;
  console.log(`${f} -> ${outName} (${(raw.length / 1024).toFixed(1)} KB -> ${(css.length / 1024).toFixed(1)} KB)`);
}
console.log(`\ntotal: ${(totalIn / 1024).toFixed(1)} KB -> ${(totalOut / 1024).toFixed(1)} KB (${Math.round((1 - totalOut / totalIn) * 100)}% smaller)`);