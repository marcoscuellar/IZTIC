// Server-side brand extraction. Runs on Vercel, so client websites can't block it with CORS.
// GET /api/brand?url=https://example.com  ->  { brandPrimary, brandAccent, brandBg, brandText, source }

const IGNORE = new Set(['#FFFFFF', '#000000', '#F7F7F7', '#FAFAFA', '#F5F5F5', '#EEEEEE', '#333333', '#222222', '#111111', '#666666', '#999999', '#CCCCCC']);

function expand(hex) {
  hex = hex.toUpperCase();
  return hex.length === 4 ? '#' + hex[1] + hex[1] + hex[2] + hex[2] + hex[3] + hex[3] : hex;
}

function saturation(hex) {
  const r = parseInt(hex.slice(1, 3), 16) / 255, g = parseInt(hex.slice(3, 5), 16) / 255, b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  return max === 0 ? 0 : (max - min) / max;
}

function pickColors(text) {
  const theme = (text.match(/name=["']theme-color["'][^>]*content=["'](#[0-9a-f]{3,6})/i) ||
    text.match(/content=["'](#[0-9a-f]{3,6})["'][^>]*name=["']theme-color/i) || [])[1];
  const all = (text.match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g) || []).map(expand);
  const count = {};
  all.forEach((c) => { if (!IGNORE.has(c)) count[c] = (count[c] || 0) + 1; });
  const ranked = Object.keys(count).sort((a, b) => count[b] - count[a]);
  if (!theme && !ranked.length) return null;
  const lightness = (h) => (parseInt(h.slice(1, 3), 16) + parseInt(h.slice(3, 5), 16) + parseInt(h.slice(5, 7), 16)) / 765;
  const usable = (h) => h && lightness(h) < 0.85;
  const themeHex = theme ? expand(theme) : null;
  const primary = usable(themeHex) ? themeHex : (ranked.find(usable) || '#181A1E');
  // Accent = most-used colorful shade that isn't the primary.
  const accent = ranked.find((c) => c !== primary && saturation(c) > 0.35) || ranked.find((c) => c !== primary) || '#FF7A59';
  return { brandPrimary: primary, brandAccent: accent, brandBg: '#F7F7F3', brandText: '#181A1E' };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 's-maxage=3600');
  let url;
  try {
    url = new URL(String(req.query.url || ''));
    if (!/^https?:$/.test(url.protocol)) throw new Error('bad protocol');
  } catch (e) {
    return res.status(400).json({ error: 'Enter a valid website URL.' });
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const page = await fetch(url.href, { signal: controller.signal, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (IZTIC brand scan)' } });
    let html = (await page.text()).slice(0, 2000000);
    // Also read the first couple of stylesheets, where most brand colors live.
    const sheets = [...html.matchAll(/<link[^>]+rel=["']stylesheet["'][^>]*href=["']([^"']+)["']/gi)].slice(0, 3).map((m) => new URL(m[1], url.href).href);
    for (const href of sheets) {
      try { const css = await fetch(href, { signal: controller.signal }); html += '\n' + (await css.text()).slice(0, 1000000); } catch (e) {}
    }
    clearTimeout(timer);
    const brand = pickColors(html);
    if (!brand) return res.status(422).json({ error: 'No brand colors found on that site.' });
    return res.status(200).json({ ...brand, source: url.hostname });
  } catch (e) {
    return res.status(502).json({ error: 'Could not reach that website.' });
  }
};
