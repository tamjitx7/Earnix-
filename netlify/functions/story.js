const crypto = require('node:crypto');
const C = require('./core');
const { sb, tg, show, ack, btn, mkBtn, t, S, dur, loadCache } = C;
const { T } = require('./i18n');

// ---------- Texts (Admin Panel → Edit texts e eigulo edit kora jay) ----------
Object.assign(T, {
  stIntro: {
    vars: '%tag% %s1% %s2%',
    en: '{{lock}} Quick verification before withdrawal\n\nComplete these 2 steps to unlock your withdrawal:\n\n%s1% Step 1 · Add [%tag%] to your Telegram name\n%s2% Step 2 · Share our story with the button below\n\n{{info}} After sharing, come back here and tap Verify.',
    ar: '{{lock}} تحقق سريع قبل السحب\n\nأكمل هاتين الخطوتين لفتح السحب:\n\n%s1% الخطوة 1 · أضف [%tag%] إلى اسمك في تيليجرام\n%s2% الخطوة 2 · شارك قصتنا بالزر أدناه\n\n{{info}} بعد المشاركة عد إلى هنا واضغط تحقق.',
    ru: '{{lock}} Быстрая проверка перед выводом\n\nВыполните 2 шага, чтобы разблокировать вывод:\n\n%s1% Шаг 1 · Добавьте [%tag%] в своё имя в Telegram\n%s2% Шаг 2 · Поделитесь нашей историей кнопкой ниже\n\n{{info}} После публикации вернитесь сюда и нажмите «Проверить».'
  },
  stShareBtn: { vars: '', en: '{{announce}} Share story', ar: '{{announce}} مشاركة القصة', ru: '{{announce}} Поделиться историей' },
  stVerifyBtn: { vars: '', en: '{{verified}} Verify', ar: '{{verified}} تحقق', ru: '{{verified}} Проверить' },
  stNoName: {
    vars: '%tag%',
    en: '{{warn}} Your Telegram name must contain [%tag%]. Add it in Telegram Settings → Edit profile, then tap Verify again.',
    ar: '{{warn}} يجب أن يحتوي اسمك في تيليجرام على [%tag%]. أضفه من الإعدادات ← تعديل الملف الشخصي، ثم اضغط تحقق مرة أخرى.',
    ru: '{{warn}} Ваше имя в Telegram должно содержать [%tag%]. Добавьте его в Настройки → Изменить профиль и снова нажмите «Проверить».'
  },
  stNoShare: { vars: '', en: '{{warn}} Please share the story first (tap Share story), then tap Verify.', ar: '{{warn}} يرجى مشاركة القصة أولاً (اضغط مشاركة القصة)، ثم اضغط تحقق.', ru: '{{warn}} Сначала поделитесь историей (нажмите «Поделиться историей»), затем нажмите «Проверить».' },
  stWait: { vars: '%time%', en: '{{time}} Please finish sharing first. Tap Verify again in %time%.', ar: '{{time}} أكمل المشاركة أولاً. اضغط تحقق مرة أخرى بعد %time%.', ru: '{{time}} Сначала завершите публикацию. Нажмите «Проверить» снова через %time%.' },
  stDone: { vars: '', en: '{{done}} Verified! You can continue your withdrawal.', ar: '{{done}} تم التحقق! يمكنك متابعة السحب.', ru: '{{done}} Проверка пройдена! Можно продолжить вывод.' }
});

const cfg = () => {
  const media = (S('story_media') || '').trim();
  return {
    required: S('story_required') !== 'off',
    tag: (S('story_tag') || 'Earnix').trim() || 'Earnix',
    caption: ((S('story_caption') || '').trim() || 'Earn USDT rewards on Telegram with Earnix').slice(0, 200),
    media: media && media !== '-' ? media : `${process.env.SITE_URL}/story.mp4`,
    wait: Number(S('story_wait') ?? 15)
  };
};

// user er live Telegram name e [tag] ache kina
async function hasTag(uid, tag) {
  const r = await tg('getChat', { chat_id: uid });
  if (!r.ok) { console.error('getChat failed', r.description); return false; }
  const name = `${r.result.first_name || ''} ${r.result.last_name || ''}`.toLowerCase();
  return name.includes(`[${tag.toLowerCase()}]`);
}

async function screen(chat, user, mid, nameOk) {
  const l = user.lang, c = cfg();
  const mark = (ok) => (ok ? '{{done}}' : '⬜');
  return show(chat, mid, t(l, 'stIntro', { tag: c.tag, s1: mark(nameOk), s2: mark(!!user.story_ok) }), [
    [mkBtn(t(l, 'stShareBtn'), { web_app: { url: `${process.env.SITE_URL}/story.html?lang=${l}` } }, 'primary')],
    [btn(t(l, 'stVerifyBtn'), 'sp:chk', 'success')]
  ]);
}

// true = step baki, screen dekhano hoyeche (withdraw ekhane thamo)
async function gate(chat, user) {
  const c = cfg();
  if (!c.required) return false;
  const nameOk = await hasTag(user.id, c.tag);
  if (nameOk && user.story_ok) return false;
  await screen(chat, user, null, nameOk);
  return true;
}

// Verify button
async function cb(q, user, d, cont) {
  const chat = q.message.chat.id, mid = q.message.message_id, l = user.lang, c = cfg();
  const A = (text) => ack(q.id, text);
  if (d !== 'chk') return A();
  const nameOk = await hasTag(user.id, c.tag);
  if (!nameOk) { await A(t(l, 'stNoName', { tag: c.tag })); return screen(chat, user, mid, false); }
  if (!user.story_ok) {
    const at = user.story_at ? new Date(user.story_at).getTime() : 0;
    if (!at) return A(t(l, 'stNoShare'));
    const left = Math.ceil((at + c.wait * 1000 - Date.now()) / 1000);
    if (left > 0) return A(t(l, 'stWait', { time: dur(left) }));
    await sb.from('users').update({ story_ok: true }).eq('id', user.id);
    user.story_ok = true;
  }
  await A();
  await show(chat, mid, t(l, 'stDone'), []);
  return cont();
}

// Admin: user er story step reset / sobar reset
async function adminCb(q, user, sec, a1) {
  const c = q.message.chat.id, mid = q.message.message_id;
  if (sec === 'usr') {
    await sb.from('users').update({ story_ok: false, story_at: null }).eq('id', Number(a1));
    return show(c, null, `{{done}} Story step reset for user ${a1}. They must do it again at the next withdrawal.`, []);
  }
  if (sec === 'stra') {
    return show(c, mid, '🔄 Everyone must redo the story step at their next withdrawal?', [[btn('{{verified}} Yes, reset', 'a:strd', 'danger'), btn('{{cancel}} Cancel', 'a:s:story')]]);
  }
  if (sec === 'strd') {
    await sb.from('users').update({ story_ok: false, story_at: null }).neq('id', 0);
    return show(c, mid, '{{done}} Done. Everyone must redo the story step.', [[btn('⬅️ Back', 'a:s:story')]]);
  }
}

// ---------- Mini App (public/story.html) theke ashe ----------
function validInitData(initData) {
  const p = new URLSearchParams(initData);
  const hash = p.get('hash'); p.delete('hash');
  const dcs = [...p.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(process.env.BOT_TOKEN).digest();
  const calc = crypto.createHmac('sha256', secret).update(dcs).digest('hex');
  if (calc !== hash) return null;
  if (Date.now() / 1000 - Number(p.get('auth_date')) > 3600) return null;
  return JSON.parse(p.get('user'));
}

const handler = async (event) => {
  const res = (code, obj) => ({ statusCode: code, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });
  if (event.httpMethod !== 'POST') return res(405, { ok: false });
  let body;
  try { body = JSON.parse(event.body || '{}'); } catch (e) { return res(400, { ok: false }); }
  const u = body.initData && validInitData(body.initData);
  if (!u) return res(401, { ok: false });
  await loadCache();
  const c = cfg();
  await sb.from('users').update({ story_at: new Date().toISOString() }).eq('id', u.id); // share button chapar somoy
  return res(200, { ok: true, media: c.media, text: c.caption, link: `https://t.me/${C.BOT_USERNAME}` });
};

module.exports = { gate, cb, adminCb, handler, hasTag };
