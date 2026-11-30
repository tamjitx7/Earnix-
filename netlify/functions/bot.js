const C = require('./core');
const { sb, tg, send, sendRaw, editRaw, ack, show, t, S, btn, ubtn, mkBtn, norm, dur, fmt, cleanTitle, locTitle, setState, loadCache, isAdmin, BOT_USERNAME, ADMINS, getGates, gateKb, missingGates, trackUrl, DEFAULT_TIERS, parseTiers, refReward, tierLines, creditReferral } = C;
const { EM, fx, plain, parseBtn, taskIcon } = require('./emoji');
const { T, NAMES, LANGS } = require('./i18n');
const admin = require('./admin');
const ads = require('./ads');
const live = require('./live');
const story = require('./story');

const nm = (u) => u.first_name || u.username || 'friend';
const esc = (s) => String(s).replace(/\{\{/g, '{\u200b{');

// ---------- Keyboards ----------
// Layout: [Profile][Tasks] / [Language][Live chat] / [Admin Panel] (admin) / [Add task] (shobar shesh)
const STY = { profile: 'primary', tasks: 'success', lang: 'primary', live: 'danger', ads: 'primary' }; // primary=blue success=green danger=red
function mk(l, k) {
  const p = parseBtn(t(l, 'btn_' + k));
  return { text: p.text, style: STY[k], ...(p.icon ? { icon_custom_emoji_id: p.icon } : {}) };
}
const menuKb = (l, adm) => ({
  keyboard: [
    [mk(l, 'profile'), mk(l, 'tasks')],
    [mk(l, 'lang'), mk(l, 'live')],
    ...(adm ? [[{ text: 'Admin Panel', style: 'primary', icon_custom_emoji_id: EM.lock[0] }]] : []),
    [mk(l, 'ads')]
  ],
  resize_keyboard: true
});
const LSTY = { ar: 'primary', ru: 'success', en: 'danger' }; // blue, green, red
const langInline = () => ({ inline_keyboard: LANGS.map((k) => [btn(NAMES[k], `lg:${k}`, LSTY[k])]) });

// button text milay (emoji bad diye). Purano keyboard er bal / ref / sup button o kaj kore.
const ACTION_KEYS = ['profile', 'tasks', 'live', 'ads', 'lang', 'bal', 'ref', 'sup'];
function actionOf(text) {
  const x = norm(text);
  if (!x) return null;
  for (const k of ACTION_KEYS)
    for (const l of LANGS)
      for (const label of [t(l, 'btn_' + k), T['btn_' + k][l]])
        if (norm(parseBtn(label).text) === x) return k === 'sup' ? 'live' : k;
  return null;
}

// ---------- User ----------
async function getUser(from, ref) {
  let { data: u } = await sb.from('users').select('*').eq('id', from.id).maybeSingle();
  if (u) {
    if (!u.last_active || Date.now() - new Date(u.last_active).getTime() > 300000)
      await sb.from('users').update({ last_active: new Date().toISOString() }).eq('id', from.id);
    return u;
  }
  let rb = ref && ref !== from.id ? ref : null;
  if (rb) {
    const { data: r } = await sb.from('users').select('id').eq('id', rb).maybeSingle();
    if (!r) rb = null;
  }
  // Referral spam rule: window er moddhe max er beshi notun referral hole extra gulo spam
  let spam = false;
  if (rb) {
    const max = Number(S('ref_spam_max') ?? 1), win = Number(S('ref_spam_minutes') ?? 2);
    if (max > 0 && win > 0) {
      const since = new Date(Date.now() - win * 60000).toISOString();
      const { count } = await sb.from('users').select('id', { count: 'exact', head: true }).eq('referred_by', rb).eq('ref_spam', false).gte('created_at', since);
      spam = (count || 0) >= max;
    }
  }
  const ins = await sb.from('users')
    .insert({ id: from.id, username: from.username || null, first_name: from.first_name || null, referred_by: rb, ...(spam ? { ref_spam: true } : {}) })
    .select().single();
  if (ins.data) return ins.data;
  return (await sb.from('users').select('*').eq('id', from.id).single()).data;
}

// ---------- Force-join ----------
async function passGate(user) {
  await sb.from('users').update({ gate_ok: true }).eq('id', user.id);
  user.gate_ok = true;
  // spam referral hole kono reward nai
  if (user.referred_by && !user.ref_valid && !user.ref_spam) await creditReferral(user);
}
async function gateBlocked(chat, user, adm) {
  if (adm || user.gate_ok || S('gate_enabled') === 'off') return false;
  const gates = await getGates();
  if (!gates.length) { await passGate(user); return false; }
  const l = user.lang || 'ar';
  await send(chat, t(l, 'gateTitle', { name: nm(user) }), { reply_markup: gateKb(l, gates) });
  return true;
}
async function recheckGate(chat, user, adm) {
  if (adm || S('gate_enabled') === 'off') return false;
  const gates = await getGates();
  if (!gates.length) return false;
  if (!(await missingGates(user.id, gates)).length) return false;
  await sb.from('users').update({ gate_ok: false }).eq('id', user.id);
  user.gate_ok = false;
  return gateBlocked(chat, user, adm);
}
const welcome = (chat, user, adm) => send(chat, t(user.lang, 'welcome', { name: nm(user) }), { reply_markup: menuKb(user.lang, adm) });
async function entry(chat, user, adm) {
  if (!user.lang) return send(chat, t('ar', 'chooseLang'), { reply_markup: langInline() }); // prothome shudhu Arabic
  if (await gateBlocked(chat, user, adm)) return;
  return welcome(chat, user, adm);
}

// ---------- Anti-spam (button / command beshi bar chaple) ----------
// true return korle: user ke ekhon restrict kora hoyeche, ei action process korbe na
async function flood(user, chat, l) {
  const now = Date.now();
  const thr = Number(S('spam_threshold') || 10);
  const win = Number(S('spam_window_sec') || 30) * 1000;
  const decay = Number(S('spam_decay_hours') || 24) * 3600000;
  const inWin = user.spam_at && now - new Date(user.spam_at).getTime() < win;
  const count = inWin ? (user.spam_count || 0) + 1 : 1;
  const upd = { spam_count: count };
  if (!inWin) upd.spam_at = new Date(now).toISOString();
  let blocked = false;
  if (count >= thr) {
    blocked = true;
    const prev = user.offense_at && now - new Date(user.offense_at).getTime() > decay ? 0 : user.offenses || 0;
    const n = prev + 1;
    const ladder = (S('spam_ladder') || '1,3,5,30').split(',').map(Number).filter((x) => x > 0);
    Object.assign(upd, { spam_count: 0, spam_at: null, offenses: n, offense_at: new Date(now).toISOString() });
    if (n === 1) await send(chat, t(l, 'spamWarn'));
    else if (n - 2 < ladder.length) {
      const mins = ladder[n - 2];
      upd.mute_until = new Date(now + mins * 60000).toISOString();
      await send(chat, t(l, 'spamMute', { time: dur(mins * 60) }));
    } else { upd.banned = true; await send(chat, t(l, 'spamBan')); }
  }
  await sb.from('users').update(upd).eq('id', user.id);
  Object.assign(user, upd);
  return blocked;
}

// ---------- Withdraw limits ----------
// ekta withdraw er por next withdraw er cooldown (seconds left, 0 = ok)
async function cooldownLeft(uid) {
  const hours = Number(S('withdraw_cooldown_hours') ?? 6);
  if (!hours) return 0;
  const { data } = await sb.from('withdrawals').select('created_at').eq('user_id', uid).neq('status', 'rejected').order('created_at', { ascending: false }).limit(1);
  if (!data || !data[0]) return 0;
  const left = new Date(data[0].created_at).getTime() + hours * 3600000 - Date.now();
  return left > 0 ? Math.ceil(left / 1000) : 0;
}
// rolling 24 ghonta e sorboccho koyta withdraw (seconds left, 0 = ok)
async function dailyLeft(uid) {
  const max = Number(S('withdraw_daily_max') ?? 3);
  if (!max) return 0;
  const since = new Date(Date.now() - 86400000).toISOString();
  const { data } = await sb.from('withdrawals').select('created_at').eq('user_id', uid).neq('status', 'rejected').gte('created_at', since).order('created_at', { ascending: false }).limit(max);
  if (!data || data.length < max) return 0;
  const left = new Date(data[max - 1].created_at).getTime() + 86400000 - Date.now();
  return left > 0 ? Math.ceil(left / 1000) : 0;
}
const limitMsg = (l, key, left) => (key === 'daily'
  ? t(l, 'wdDaily', { max: S('withdraw_daily_max') ?? 3, time: dur(left) })
  : t(l, 'cooldown', { time: dur(left), hours: S('withdraw_cooldown_hours') ?? 6 }));
// Withdraw shuru: shob check, tarpor Story step, tarpor device verify
async function beginWithdraw(chat, user, adm) {
  const l = user.lang;
  if (S('withdraw_enabled') === 'off') return send(chat, t(l, 'wdOff'));
  if (await recheckGate(chat, user, adm)) return;
  const min = Number(S('min_withdraw') || 0);
  if (Number(user.balance) < min || Number(user.balance) <= 0) return send(chat, t(l, 'insufficient', { balance: fmt(user.balance), min: fmt(min) }));
  const left = await cooldownLeft(user.id);
  if (left > 0) return send(chat, limitMsg(l, 'cooldown', left));
  const dl = await dailyLeft(user.id);
  if (dl > 0) return send(chat, limitMsg(l, 'daily', dl));
  if (await story.gate(chat, user)) return; // [Earnix] name tag + story share
  if (!user.device_verified) {
    return send(chat, t(l, 'verifyNeeded'), { reply_markup: { inline_keyboard: [[mkBtn(t(l, 'verifyBtn'), { web_app: { url: `${process.env.SITE_URL}/verify.html?lang=${l}` } }, 'primary')]] } });
  }
  await setState(user.id, 'w_uid');
  return send(chat, t(l, 'sendUid'));
}
exports.handler = async (event) => {
  if (event.headers['x-telegram-bot-api-secret-token'] !== process.env.WEBHOOK_SECRET) return { statusCode: 401 };
  try {
    await loadCache();
    const u = JSON.parse(event.body);
    if (u.message) await onMessage(u.message);
    else if (u.callback_query) await onCallback(u.callback_query);
  } catch (e) { console.error(e); }
  return { statusCode: 200 };
};

// ====================== MESSAGES ======================
async function onMessage(m) {
  if (m.chat.type !== 'private') return;
  const raw = m.text || '';
  const st = raw.match(/^\/start(?:\s+ref_(\d+))?/);
  const user = await getUser(m.from, st && st[1] ? Number(st[1]) : null);
  const chat = m.chat.id, adm = isAdmin(user.id), l = user.lang || 'ar';
  const maint = !adm && S('maintenance') === 'on';

  if (user.banned) return send(chat, t(l, 'banned'));
  if (!adm && user.mute_until && new Date(user.mute_until) > new Date()) return;

  // Admin Telegram Reply diye live chat e uttor dile
  if (adm && m.reply_to_message && (await live.adminReply(m))) return;

  // sticker, photo, file: live chat khola thakle admin er kache jay, nahole kichu hoy na
  if (!m.text) { if (user.live_chat && !maint) await live.relay(m, user); return; }
  if (maint) return send(chat, t(l, 'maint'));
  const text = raw.trim();

  // Admin emoji-only message pathale premium emoji ID bole dey
  if (adm && m.entities && !(user.state || '').startsWith('a_') && !/[\p{L}\p{N}]/u.test(text)) {
    const ids = m.entities.filter((e) => e.type === 'custom_emoji').map((e) => e.custom_emoji_id);
    if (ids.length) return sendRaw(chat, ids.join('\n'));
  }

  // Shudhu bot er button / command spam hishab hoy. Onno text kichu kore na.
  const act = actionOf(text);
  const counted = !!st || !!act || /^\/promo(\s|$)/.test(text);
  if (!adm && counted && (await flood(user, chat, l))) return;

  if (st) { await setState(user.id, null); return entry(chat, user, adm); }
  if (!user.lang) return entry(chat, user, adm);
  if (await gateBlocked(chat, user, adm)) return;

  if (adm) {
    if (text === '/admin' || text === '/cancel' || norm(text) === 'adminpanel') { await setState(user.id, null); return admin.home(chat); }
    if ((user.state || '').startsWith('a_') && !act && !text.startsWith('/')) return admin.input(m, user);
  }

  if (/^\/promo(\s|$)/.test(text)) {
    const code = text.split(/\s+/)[1];
    if (!code) return send(chat, t(l, 'promoUsage'));
    const { data } = await sb.rpc('redeem_promo', { p_code: code, uid: user.id });
    const n = Number(data);
    if (n >= 0) return send(chat, t(l, 'promoOk', { reward: fmt(n) }));
    return send(chat, t(l, n === -3 ? 'promoUsed' : n === -2 ? 'promoEnd' : 'promoBad'));
  }

  if (act) {
    await setState(user.id, null);
    if (act === 'lang') return send(chat, t(l, 'chooseLang'), { reply_markup: langInline() });
    if (act === 'ads') return ads.intro(chat, user, null);
    if (act === 'live') return live.intro(chat, user, null);
    if (act === 'profile') return showProfile(chat, user, null);
    if (act === 'bal') return showBalance(chat, user, null);
    if (act === 'tasks') return showTasks(chat, user, null);
    if (act === 'ref') return showRef(chat, user, null);
  }

  if (user.state === 'w_uid') {
    if (!/^\d{4,20}$/.test(text)) return send(chat, t(l, 'badUid'));
    await setState(user.id, 'w_amount', { uid: text });
    return send(chat, t(l, 'sendAmount', { min: S('min_withdraw'), max: S('max_withdraw') }));
  }
  if (user.state === 'w_amount') {
    const amt = Number(text.replace(',', '.'));
    const min = Number(S('min_withdraw')), max = Number(S('max_withdraw'));
    if (!isFinite(amt) || amt < min || amt > max || amt > Number(user.balance)) return send(chat, t(l, 'badAmount'));
    const data = { ...user.state_data, amount: amt };
    await setState(user.id, 'w_confirm', data);
    return send(chat, t(l, 'confirm', { uid: data.uid, amount: fmt(amt) }),
      { reply_markup: { inline_keyboard: [[btn(t(l, 'btnConfirm'), 'wc', 'success'), btn(t(l, 'btnCancel'), 'wx', 'danger')]] } });
  }
  // Add Task / Deposit flow er text input (link, title, quantity, hash...)
  if ((user.state || '').startsWith('ad_')) return ads.input(m, user);
  // Live chat khola thakle free text admin er kache jay
  if (user.live_chat && !text.startsWith('/')) { await live.relay(m, user); return; }
  // bot er baire onno kichu: kono uttor nai, spam-o gona hoy na
}

// ---------- Profile / Balance / Referral ----------
async function showProfile(chat, user, mid) {
  const l = user.lang;
  return show(chat, mid, t(l, 'profile', {
    name: esc(nm(user)), username: user.username ? '@' + esc(user.username) : '-', id: user.id,
    joined: user.created_at ? String(user.created_at).slice(0, 10) : '-',
    balance: fmt(user.balance), earned: fmt(user.total_earned), withdrawn: fmt(user.total_withdrawn)
  }), [
    [btn(t(l, 'btn_bal'), 'pf:bal', 'primary'), btn(t(l, 'btn_ref'), 'pf:ref', 'success')]
  ]);
}
async function showBalance(chat, user, mid) {
  const l = user.lang;
  return show(chat, mid, t(l, 'bal', { balance: fmt(user.balance), earned: fmt(user.total_earned), withdrawn: fmt(user.total_withdrawn) }), [
    [btn(t(l, 'withdraw'), 'wd', 'success')],
    [btn(t(l, 'adBackBtn'), 'pf:home')]
  ]);
}
async function showRef(chat, user, mid) {
  const l = user.lang;
  const { data: s } = await sb.rpc('ref_stats', { uid: user.id });
  const r = s || { total: 0, valid: 0, spam: 0, earned: 0 };
  const spamN = Number(r.spam) || 0;
  const link = `https://t.me/${BOT_USERNAME}?start=ref_${user.id}`;
  const share = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(plain(t(l, 'refShareText')))}`;
  const base = Number(S('ref_reward')) || 0;
  const tiers = parseTiers(S('ref_tiers')) || parseTiers(DEFAULT_TIERS);
  const maxN = Number(S('ref_spam_max') ?? 1), win = Number(S('ref_spam_minutes') ?? 2);
  const rule = maxN > 0 && win > 0 ? '\n\n' + t(l, 'refRule', { n: maxN, m: win }) : '';
  const text = t(l, 'ref', {
    reward: fmt(refReward(Number(r.valid) + 1)), total: r.total, valid: r.valid, pending: Math.max(0, r.total - r.valid - spamN), spam: spamN,
    refEarned: fmt(r.earned), link, tiers: tierLines(tiers, base), rule
  });
  return show(chat, mid, text, [[ubtn(t(l, 'refShareBtn'), share, 'success')], [btn(t(l, 'adBackBtn'), 'pf:home')]]);
}

// ---------- Tasks ----------
// Channel task (membership verify) e asol link, baki shob task e click-tracker link
const taskUrl = (tk, uid) => ((tk.type === 'channel' && tk.chat_id) || S('task_click_required') === 'off' ? tk.link : trackUrl(uid, tk.id));

async function showTasks(chat, user, mid) {
  const l = user.lang;
  const [{ data: tasks }, { data: rows }] = await Promise.all([
    sb.from('tasks').select('*').eq('active', true).or(`owner_id.is.null,owner_id.neq.${user.id}`).order('id'),
    sb.from('user_tasks').select('task_id,last_done,earned').eq('user_id', user.id)
  ]);
  if (!tasks || !tasks.length) return show(chat, mid, t(l, 'noTasks'), []);
  const gr = Number(S('task_reset_hours') ?? 24), now = Date.now();
  const map = Object.fromEntries((rows || []).map((r) => [r.task_id, r]));
  let doneN = 0, next = null;
  const open = [];
  for (const tk of tasks) {
    const r = map[tk.id], rh = tk.reset_hours ?? gr;
    if (!r) { open.push(tk); continue; }
    const readyAt = rh > 0 ? new Date(r.last_done).getTime() + rh * 3600000 : null;
    if (readyAt !== null && now >= readyAt) open.push(tk);
    else { doneN++; if (readyAt !== null) next = next === null ? readyAt - now : Math.min(next, readyAt - now); }
  }
  const earned = (rows || []).reduce((a, r) => a + Number(r.earned || 0), 0);
  let text = t(l, 'tasksTitle', { total: tasks.length, done: doneN, remaining: open.length, earned: fmt(earned), next: next !== null ? '\n' + t(l, 'tasksNext', { time: dur(next / 1000) }) : '' });
  if (!open.length) text += '\n\n' + t(l, 'tasksNone');
  const kb = open.map((tk) => [
    ubtn(`{{${taskIcon(tk)}}} ${cleanTitle(locTitle(tk, l))} (+$${tk.reward})`, taskUrl(tk, user.id), 'primary'),
    btn(t(l, 'check'), `chk:${tk.id}`, 'success')
  ]);
  return show(chat, mid, text, kb);
}

// ====================== CALLBACKS ======================
async function onCallback(q) {
  const { data: user } = await sb.from('users').select('*').eq('id', q.from.id).maybeSingle();
  if (!user || user.banned) return ack(q.id);
  const l = user.lang || 'ar', chat = q.message.chat.id, mid = q.message.message_id, d = q.data, adm = isAdmin(user.id);
  const A = (text) => ack(q.id, text);

  if (!adm && user.mute_until && new Date(user.mute_until) > new Date())
    return A(t(l, 'muted', { time: dur((new Date(user.mute_until).getTime() - Date.now()) / 1000) }));
  if (!adm && (await flood(user, chat, l))) return A();

  if (d.startsWith('lg:')) {
    const k = d.slice(3);
    if (!LANGS.includes(k)) return A();
    await A();
    await sb.from('users').update({ lang: k, state: null }).eq('id', user.id);
    user.lang = k; user.state = null;
    await tg('deleteMessage', { chat_id: chat, message_id: mid });
    return entry(chat, user, adm);
  }
  if (d.startsWith('a:')) {
    if (!adm) return A();
    await A();
    return admin.cb(q, user, d.slice(2));
  }
  if (!adm && S('maintenance') === 'on') return A(t(l, 'maint'));
  if (!user.lang) { await A(); return entry(chat, user, adm); }

  if (d === 'gate:chk') {
    const gates = await getGates();
    const miss = await missingGates(user.id, gates);
    if (miss.length) return A(t(l, 'gateMissing', { list: miss.map((g) => locTitle(g, l)).join(', ') }));
    await A();
    await passGate(user);
    await tg('deleteMessage', { chat_id: chat, message_id: mid });
    await send(chat, t(l, 'gateOk'));
    return welcome(chat, user, adm);
  }
  if (await gateBlocked(chat, user, adm)) return A();

  // Profile screen
  if (d.startsWith('pf:')) {
    await A();
    const k = d.slice(3);
    if (k === 'bal') return showBalance(chat, user, mid);
    if (k === 'ref') return showRef(chat, user, mid);
    return showProfile(chat, user, mid);
  }
  // Live chat
  if (d.startsWith('lv:')) return live.cb(q, user, d.slice(3));
  // Add Task / Deposit flow
  if (d.startsWith('ad:')) return ads.cb(q, user, d.slice(3));

  if (d === 'wd') {
    await A();
    if (S('withdraw_enabled') === 'off') return send(chat, t(l, 'wdOff'));
    if (await recheckGate(chat, user, adm)) return;
    const min = Number(S('min_withdraw') || 0);
    if (Number(user.balance) < min || Number(user.balance) <= 0) return send(chat, t(l, 'insufficient', { balance: fmt(user.balance), min: fmt(min) }));
    const left = await cooldownLeft(user.id);
    if (left > 0) return send(chat, limitMsg(l, 'cooldown', left));
    const dl = await dailyLeft(user.id);
    if (dl > 0) return send(chat, limitMsg(l, 'daily', dl));
    if (!user.device_verified) {
      return send(chat, t(l, 'verifyNeeded'), { reply_markup: { inline_keyboard: [[mkBtn(t(l, 'verifyBtn'), { web_app: { url: `${process.env.SITE_URL}/verify.html?lang=${l}` } }, 'primary')]] } });
    }
    await setState(user.id, 'w_uid');
    return send(chat, t(l, 'sendUid'));
  }
  if (d === 'wx') { await A(); await setState(user.id, null); return send(chat, t(l, 'cancelled')); }
  if (d === 'wc') {
    await A();
    if (user.state !== 'w_confirm' || !user.state_data) return;
    const { uid, amount } = user.state_data;
    if (!user.device_verified) return send(chat, t(l, 'verifyFail'));
    const left = await cooldownLeft(user.id);
    if (left > 0) { await setState(user.id, null); return send(chat, limitMsg(l, 'cooldown', left)); }
    const dl = await dailyLeft(user.id);
    if (dl > 0) { await setState(user.id, null); return send(chat, limitMsg(l, 'daily', dl)); }
    const { data: wid, error } = await sb.rpc('request_withdrawal', { uid: user.id, acc: String(uid), amt: amount });
    await setState(user.id, null);
    if (error) return send(chat, t(l, 'insufficient', { balance: fmt(user.balance), min: fmt(S('min_withdraw') || 0) }));
    await send(chat, t(l, 'submitted'));
    for (const a of ADMINS) {
      await send(a, `{{bell}} Withdrawal #${wid}\n{{profile}} User: ${user.id} @${user.username || '-'}\nMethod: {{binance}} Binance UID\nUID: ${uid}\n{{money}} Amount: $${fmt(amount)} USDT${user.dup_flag ? `\n{{warn}} Flags: ${user.dup_flag}` : ''}`,
        { reply_markup: { inline_keyboard: admin.approveRow(wid) } });
    }
    return;
  }

  if (d.startsWith('chk:')) {
    const id = Number(d.split(':')[1]);
    const { data: tk } = await sb.from('tasks').select('*').eq('id', id).eq('active', true).maybeSingle();
    if (!tk) return A();
    if (tk.owner_id && Number(tk.owner_id) === user.id) return A(t(l, 'adOwnTask'));
    const rh = tk.reset_hours ?? Number(S('task_reset_hours') ?? 24);
    const { data: ut } = await sb.from('user_tasks').select('last_done').eq('user_id', user.id).eq('task_id', id).maybeSingle();

    // age check: already done / reset er jonno wait
    if (ut) {
      if (rh <= 0) return A(t(l, 'already'));
      const readyAt = new Date(ut.last_done).getTime() + rh * 3600000;
      if (Date.now() < readyAt) return A(t(l, 'wait', { time: dur((readyAt - Date.now()) / 1000) }));
    }

    if (tk.type === 'channel' && tk.chat_id) {
      // channel task: sotti member kina
      const r = await tg('getChatMember', { chat_id: tk.chat_id, user_id: user.id });
      const s = r.ok ? r.result.status : '';
      if (!['member', 'administrator', 'creator'].includes(s) && !(s === 'restricted' && r.result.is_member)) return A(t(l, 'notJoined'));
    } else if (S('task_click_required') !== 'off') {
      // baki task: user ke link e click korte hobe, tarpor kichu second wait
      const { data: ck } = await sb.from('task_clicks').select('clicked_at').eq('user_id', user.id).eq('task_id', id).maybeSingle();
      const clickedAt = ck ? new Date(ck.clicked_at).getTime() : 0;
      if (!ck || (ut && ut.last_done && clickedAt <= new Date(ut.last_done).getTime())) return A(t(l, 'clickFirst'));
      const left = Math.ceil((clickedAt + Number(S('task_min_seconds') ?? 10) * 1000 - Date.now()) / 1000);
      if (left > 0) return A(t(l, 'clickWait', { time: dur(left) }));
    }

    // user er banano task: limit er slot age claim kore
    let claimed = false;
    if (tk.owner_id) {
      const { data: okc } = await sb.rpc('ad_claim', { tid: id });
      if (!okc) return A(t(l, 'adFull'));
      claimed = true;
    }

    const { data: res, error } = await sb.rpc('complete_task', { uid: user.id, tid: id, rew: tk.reward, reset_h: rh });
    const r = Number(res);
    if (error || r !== 0) {
      if (claimed) await sb.rpc('ad_release', { tid: id });
      if (error) { console.error(error); return A(t(l, 'notJoined')); }
      if (r === -1) return A(t(l, 'already'));
      return A(t(l, 'wait', { time: dur(r) }));
    }
    if (claimed && tk.max_completions && (tk.completions || 0) + 1 >= tk.max_completions) await ads.finished(tk);
    await A(t(l, 'done', { reward: fmt(tk.reward) }));
    return showTasks(chat, user, mid);
  }

  if ((d.startsWith('ok:') || d.startsWith('no:')) && adm) {
    const wid = Number(d.split(':')[1]), approve = d.startsWith('ok:');
    const { data } = await sb.rpc('resolve_withdrawal', { wid, approve });
    await A();
    if (!data || !data.length) return send(chat, `#${wid} already processed.`);
    const w = data[0];
    const { data: wu } = await sb.from('users').select('lang').eq('id', w.user_id).single();
    const wl = (wu && wu.lang) || 'en';
    await send(w.user_id, t(wl, approve ? 'approved' : 'rejected', { amount: fmt(w.amount) }));
    // purano message er premium emoji rekhe shudhu status line jog kore
    const base = q.message.text || '';
    const f = fx(`\n\n${approve ? '{{verified}} APPROVED' : '{{cancel}} REJECTED'}`);
    const ents = [...(q.message.entities || []), ...f.entities.map((e) => ({ ...e, offset: e.offset + base.length }))];
    return editRaw(chat, mid, base + f.text, ents);
  }
  return A();
}
