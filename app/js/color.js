// Picks an accent color from an album cover, so each week's page takes on its album's colors.

export const DEFAULT_ACCENT = '#e2673a';
const memo = new Map();

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const dd = max - min;
  const s = l > 0.5 ? dd / (2 - max - min) : dd / (max + min);
  let h;
  if (max === r) h = (g - b) / dd + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / dd + 2;
  else h = (r - g) / dd + 4;
  return [h / 6, s, l];
}
function hslToHex(h, s, l) {
  const f = (n) => {
    const k = (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

// The most prominent colorful hue, brightened enough to read on the dark background.
function pick(data) {
  const bins = Array.from({ length: 24 }, () => ({ w: 0, h: 0, s: 0, l: 0 }));
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 200) continue;
    const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
    if (l < 0.12 || l > 0.92 || s < 0.25) continue;
    const w = s * s * (1 - Math.abs(l - 0.5));
    const bin = bins[Math.floor(h * 24) % 24];
    bin.w += w; bin.h += h * w; bin.s += s * w; bin.l += l * w;
  }
  const best = bins.reduce((a, b) => (b.w > a.w ? b : a));
  if (best.w < 6) return null; // a mostly black, white or grey cover
  const h = best.h / best.w;
  const s = Math.min(Math.max(best.s / best.w, 0.45), 0.85);
  const l = Math.min(Math.max(best.l / best.w, 0.6), 0.72);
  return hslToHex(h, s, l);
}

export function coverAccent(url) {
  if (!url) return Promise.resolve(DEFAULT_ACCENT);
  if (memo.has(url)) return memo.get(url);
  const key = `ftr-accent:${url}`;
  const saved = localStorage.getItem(key);
  if (saved) { const p = Promise.resolve(saved); memo.set(url, p); return p; }
  const p = new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = c.height = 32;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, 32, 32);
        const color = pick(ctx.getImageData(0, 0, 32, 32).data) || DEFAULT_ACCENT;
        try { localStorage.setItem(key, color); } catch { /* storage full: fine */ }
        resolve(color);
      } catch {
        resolve(DEFAULT_ACCENT);
      }
    };
    img.onerror = () => resolve(DEFAULT_ACCENT);
    img.src = url;
  });
  memo.set(url, p);
  return p;
}

export function setAccent(color) {
  document.documentElement.style.setProperty('--accent', color || DEFAULT_ACCENT);
}
