// Offline text reading for "identify from image" (Tesseract, Hebrew + English models bundled).
let workerPromise = null;

async function getWorker() {
  if (workerPromise) return workerPromise;
  workerPromise = (async () => {
    const mod = await import('./vendor/ocr/tesseract.esm.min.js');
    const createWorker = (mod.default && mod.default.createWorker) || mod.createWorker;
    const base = new URL('./vendor/ocr/', location.href).href;
    return createWorker(['heb', 'eng'], 1, {
      workerPath: base + 'worker.min.js',
      corePath: base + 'core/',
      langPath: base + 'lang',
      gzip: true,
      workerBlobURL: false,
      cacheMethod: 'none'
    });
  })();
  workerPromise.catch(() => { workerPromise = null; });
  return workerPromise;
}

// canvas -> recognized text (single line, cleaned)
export async function readText(canvas) {
  const w = await getWorker();
  // upscale small crops: Tesseract reads text best around 30-40px cap height
  let src = canvas;
  if (canvas.height < 80) {
    const k = Math.min(4, 80 / canvas.height);
    src = document.createElement('canvas');
    src.width = Math.round(canvas.width * k); src.height = Math.round(canvas.height * k);
    const g = src.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(canvas, 0, 0, src.width, src.height);
  }
  const { data } = await w.recognize(src);
  return (data.text || '').replace(/[|_~`]/g, '').replace(/\s+/g, ' ').trim();
}
