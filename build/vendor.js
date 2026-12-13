// Copies the offline OCR engine (Tesseract) and Hebrew/English models into renderer/vendor.
const fs = require('fs');
const path = require('path');

const out = path.join(__dirname, '..', 'renderer', 'vendor', 'ocr');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'core'), { recursive: true });
fs.mkdirSync(path.join(out, 'lang'), { recursive: true });

const tdir = path.dirname(require.resolve('tesseract.js/package.json'));
fs.copyFileSync(path.join(tdir, 'dist', 'tesseract.esm.min.js'), path.join(out, 'tesseract.esm.min.js'));
fs.copyFileSync(path.join(tdir, 'dist', 'worker.min.js'), path.join(out, 'worker.min.js'));

const cdir = path.dirname(require.resolve('tesseract.js-core/package.json'));
for (const f of fs.readdirSync(cdir)) {
  if (/lstm\.wasm\.js$/.test(f)) fs.copyFileSync(path.join(cdir, f), path.join(out, 'core', f));
}

for (const lang of ['heb', 'eng']) {
  const d = path.dirname(require.resolve(`@tesseract.js-data/${lang}/package.json`));
  fs.copyFileSync(path.join(d, '4.0.0_best_int', `${lang}.traineddata.gz`), path.join(out, 'lang', `${lang}.traineddata.gz`));
}
console.log('OCR assets copied to', out);
