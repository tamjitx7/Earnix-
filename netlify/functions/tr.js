const { sb } = require('./core');

const MODEL = '@cf/meta/m2m100-1.2b';
const NAME = { en: 'english', ar: 'arabic', ru: 'russian' };

// script dekhe bhasha chine: Arabic / Cyrillic, nahole English
const detect = (s) => (/[\u0600-\u06FF]/.test(s) ? 'ar' : /[\u0400-\u04FF]/.test(s) ? 'ru' : 'en');
const strip = (s) => String(s).replace(/^[^\p{L}\p{N}]+/u, '').trim();

async function one(text, from, to) {
  const AI = globalThis.__AI;
  for (const [f, t] of [[from, to], [NAME[from], NAME[to]]]) { // age code (en/ar/ru), na hole naam (english/arabic/russian)
    try {
      const r = await AI.run(MODEL, { text, source_lang: f, target_lang: t });
      const out = r && (r.translated_text || r.translation);
      if (out && String(out).trim()) return String(out).trim();
    } catch (e) { console.error('translate failed', e && e.message); }
  }
  return null;
}

// text theke { src, en, ar, ru } banay. AI na thakle null
async function titles(raw) {
  const AI = globalThis.__AI;
  const text = strip(raw).slice(0, 80);
  if (!AI || !text) return null;
  const src = detect(text);
  const res = { src, en: null, ar: null, ru: null };
  res[src] = text;
  const todo = ['en', 'ar', 'ru'].filter((l) => l !== src);
  const out = await Promise.all(todo.map((l) => one(text, src, l)));
  todo.forEach((l, i) => { res[l] = out[i] ? out[i].slice(0, 60) : null; });
  return res;
}

// table = 'tasks' ba 'gates'. Kono jhamela hole throw kore na, shudhu null dey.
async function fill(table, id, raw) {
  try {
    const r = await titles(raw);
    if (!r) return null;
    const patch = {};
    if (r.ar) patch.title_ar = r.ar;
    if (r.ru) patch.title_ru = r.ru;
    if (r.src !== 'en' && r.en) patch.title = r.en; // user Arabic/Russian likhle English default hishebe translation
    if (!Object.keys(patch).length) return null;
    await sb.from(table).update(patch).eq('id', id);
    return r;
  } catch (e) {
    console.error('fill failed', e);
    return null;
  }
}

module.exports = { fill, titles, detect };
