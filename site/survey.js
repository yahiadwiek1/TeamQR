'use strict';
const $ = (id) => document.getElementById(id);
let db, userId;
const key = new URLSearchParams(location.search).get('join');
const player = key !== null;
const escapeHtml = (x) =>
  String(x ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
let room = null,
  state = null,
  locked = false,
  last = '',
  poll = null,
  linksFor = null,
  queue = Promise.resolve();
const examples = [
  ['اذكر شيئًا يضعه الناس في حقيبة المدرسة.', 'كتب|30\nدفاتر|25\nأقلام|20\nمقلمة|15\nزجاجة ماء|10'],
  ['اذكر شيئًا تراه في المطبخ.', 'ثلاجة|30\nفرن|25\nأكواب|20\nملاعق|15\nأطباق|10'],
  ['اذكر نشاطًا يقوم به الأصدقاء في العطلة.', 'زيارة|30\nألعاب|25\nرياضة|20\nرحلة|15\nمشاهدة فيلم|10'],
];
function status(t, bad = false) {
  $('status').textContent = t;
  $('status').className = bad ? 'error' : '';
}
async function rpc(name, args) {
  const request = db.rpc(name, args);
  const { data, error } = await (AbortSignal.timeout
    ? request.abortSignal(AbortSignal.timeout(10000))
    : request);
  if (error) throw error;
  return data;
}
function host(action, payload = {}) {
  return rpc('teamqr_survey_v2_host', {
    p_room: room,
    p_action: action,
    p_payload: { rev: state?.rev ?? null, ...payload },
  });
}
function joinUrl(k) {
  const url = new URL(location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('join', k);
  return url.href;
}
function showLinks(s) {
  if (player || linksFor === s.id) return;
  linksFor = s.id;
  $('links').hidden = s.phase !== 'lobby';
  $('qrs').replaceChildren();
  for (const [i, k] of [s.key_a, s.key_b].entries()) {
    const url = joinUrl(k),
      div = document.createElement('div');
    div.className = 'linkbox';
    const title = document.createElement('strong');
    title.textContent = s.names[i];
    const qr = document.createElement('div');
    qr.className = 'qr';
    const a = document.createElement('a');
    a.href = url;
    a.textContent = 'فتح رابط الفريق';
    const copy = document.createElement('button');
    copy.textContent = 'نسخ الرابط';
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(url);
        copy.textContent = 'تم النسخ';
      } catch {
        prompt('انسخ الرابط:', url);
      }
    };
    div.append(title, qr, a, copy);
    $('qrs').append(div);
    if (window.QRCode) new QRCode(qr, { text: url, width: 130, height: 130 });
    else qr.textContent = 'QR غير متاح';
  }
}
function fillExample(n) {
  const x = examples[n % examples.length];
  $('q').value = x[0];
  $('items').value = x[1];
}
function render(s) {
  if (state && (state.rev > s.rev || state.phase === 'closed')) return;
  state = s;
  const sig = JSON.stringify(s);
  if (sig === last) return;
  last = sig;
  $('board').hidden = false;
  $('setup').hidden = true;
  $('scores').innerHTML = s.names
    .map((n, i) => `<div class="scorebox">${escapeHtml(n)}<strong>${s.totals[i]}</strong></div>`)
    .join('');
  const name = (i) => s.names[i - 1] || '';
  const phase = {
    lobby: 'بانتظار بدء الجولة',
    buzz: s.buzzer ? 'الأسرع: ' + name(s.buzzer) : 'اضغط زر السرعة!',
    play: 'دور ' + name(s.active),
    steal: 'فرصة السرقة: ' + name(3 - s.active),
    done: 'فاز بالجولة: ' + name(s.winner),
    closed: 'أُغلقت الغرفة',
  };
  $('phase').textContent = `الجولة ${s.round} · ${phase[s.phase] || ''}`;
  $('question').textContent = s.question || 'استعدوا!';
  $('answers').innerHTML = s.answers
    .map((a, i) => {
      const open = a.revealed;
      const visible = open || !player;
      return `<div class="answer${open ? ' open' : ''}"><b>${i + 1}</b><span>${visible ? escapeHtml(a.text) : '؟ ؟ ؟'}</span>${visible ? `<strong>${a.points}</strong>` : ''}${!player && !open && ['play', 'steal'].includes(s.phase) ? `<button data-act="reveal" data-index="${i}">كشف</button>` : ''}</div>`;
    })
    .join('');
  $('pot').textContent = 'نقاط الجولة: ' + s.pot;
  $('strikes').textContent = 'الأخطاء: ' + ('✕ '.repeat(s.strikes) || '—');
  $('controls').hidden = s.phase === 'closed';
  if (s.phase === 'closed') clearInterval(poll);
  if (player) {
    $('controls').innerHTML =
      `<button class="buzz" data-act="buzz" ${s.phase !== 'buzz' || s.buzzer ? 'disabled' : ''}>${s.phase === 'buzz' && !s.buzzer ? 'اضغط الآن!' : s.buzzer === s.side ? 'فريقك ضغط أولًا' : 'انتظر الجولة'}</button>`;
    return;
  }
  if (s.phase === 'closed') {
    $('links').hidden = true;
    $('qrs').replaceChildren();
    $('toggleLinks').hidden = true;
    $('newRoom').hidden = false;
    sessionStorage.removeItem('teamqr:survey:v2:' + userId);
    clearInterval(poll);
  } else {
    showLinks(s);
    if (s.phase !== 'lobby') $('links').hidden = true;
    $('toggleLinks').hidden = false;
    labelLinks();
  }
  const edit = ['lobby', 'done'].includes(s.phase);
  if (edit && $('editor').hidden) fillExample(s.round);
  $('editor').hidden = !edit;
  let html = '';
  if (s.phase === 'buzz' && s.buzzer) {
    html = `<button data-act="choose" data-side="${s.buzzer}">يلعب ${escapeHtml(name(s.buzzer))}</button><button data-act="choose" data-side="${3 - s.buzzer}">يمرر للفريق الآخر</button><button data-act="reset_buzz">إعادة المواجهة</button>`;
  }
  if (['play', 'steal'].includes(s.phase))
    html += '<button class="wrong" data-act="wrong">✕ إجابة خاطئة</button>';
  if (s.phase !== 'closed') html += '<button data-act="close">إنهاء الغرفة</button>';
  $('controls').innerHTML = html;
}
function run(fn, background = false) {
  if (background && locked) return Promise.resolve();
  locked = true;
  const task = queue.then(async () => {
    try {
      const s = await fn();
      if (s) {
        render(s);
        status('متصل');
      }
    } catch (e) {
      if (!player && ['42501', 'PGRST301', 'PGRST303'].includes(e?.code))
        location.replace('index.html#games');
      status(teamQR.message(e), true);
    }
  });
  queue = task.finally(() => {
    if (queue === tail) locked = false;
  });
  const tail = queue;
  return queue;
}
async function refresh() {
  if (document.hidden || state?.phase === 'closed') return;
  if (player)
    return run(() => rpc('teamqr_survey_v2_player', { p_key: key, p_buzz: false, p_rev: null }), true);
  if (room) return run(() => host('state'), true);
}

function labelLinks() {
  $('toggleLinks').textContent = $('links').hidden ? 'عرض روابط اللاعبين' : 'إخفاء روابط اللاعبين';
}
$('toggleLinks').onclick = () => {
  $('links').hidden = !$('links').hidden;
  labelLinks();
};
$('newRoom').onclick = () => location.reload();
let selectedPair = null,
  drawButton = null,
  drawMessage = null;
const teamColumns = 'id,team_number,team_name,people_count,restaurant_id';
function chooseEqualPair(rows, random = Math.random) {
  const groups = new Map(),
    seen = new Set();
  for (const t of rows) {
    const n = Number(t.people_count);
    if (!Number.isInteger(n) || n < 1 || t.id == null || seen.has(String(t.id))) continue;
    seen.add(String(t.id));
    if (!groups.has(n)) groups.set(n, []);
    groups.get(n).push(t);
  }
  const eligible = [...groups.values()].filter((g) => g.length >= 2);
  const total = eligible.reduce((s, g) => s + (g.length * (g.length - 1)) / 2, 0);
  if (!total) return null;
  let ticket = Math.floor(random() * total);
  for (const g of eligible) {
    const w = (g.length * (g.length - 1)) / 2;
    if (ticket >= w) {
      ticket -= w;
      continue;
    }
    const i = Math.floor(random() * g.length);
    let j = Math.floor(random() * (g.length - 1));
    if (j >= i) j++;
    return [g[i], g[j]];
  }
  return null;
}
function teamCaption(t) {
  return ('#' + String(t.team_number).padStart(4, '0') + ' — ' + String(t.team_name || '')).slice(0, 60);
}
async function allRegisteredTeams() {
  const id = $('place').value;
  if (!id) throw Error('اختر المطعم أولًا.');
  return teamQR.rows(db, 'teams', teamColumns, 'id', id);
}
function paintPair(pair, message) {
  selectedPair = pair;
  $('a').value = pair ? teamCaption(pair[0]) : '';
  $('b').value = pair ? teamCaption(pair[1]) : '';
  $('create').disabled = !pair;
  drawMessage.textContent =
    message ||
    (pair
      ? 'عدد الأعضاء في كل فريق: ' + pair[0].people_count
      : 'اضغط النرد لاختيار فريقين متساويين في عدد الأعضاء.');
}
function setupRandomPicker() {
  $('a').readOnly = true;
  $('b').readOnly = true;
  $('a').placeholder = 'رقم واسم الفريق الأول';
  $('b').placeholder = 'رقم واسم الفريق الثاني';
  drawButton = document.createElement('button');
  drawButton.type = 'button';
  drawButton.id = 'drawTeams';
  drawButton.textContent = '🎲 رمي النرد — اختيار فريقين';
  drawMessage = document.createElement('p');
  drawMessage.id = 'drawMessage';
  drawMessage.setAttribute('role', 'status');
  $('create').before(drawButton, drawMessage);
  paintPair(null);
  $('place').onchange = () => paintPair(null);
  drawButton.onclick = async () => {
    if (drawButton.disabled) return;
    $('place').disabled = true;
    drawButton.disabled = true;
    $('resume').disabled = true;
    paintPair(null, 'جارٍ اختيار فريقين...');
    try {
      const pair = chooseEqualPair(await allRegisteredTeams());
      paintPair(
        pair,
        pair
          ? 'تم الاختيار! عدد الأعضاء في كل فريق: ' + pair[0].people_count
          : 'لا يوجد فريقان مسجلان لهما العدد نفسه من الأعضاء.',
      );
    } catch (e) {
      paintPair(null, 'تعذر جلب الفرق: ' + (e.message || String(e)));
    } finally {
      $('place').disabled = false;
      drawButton.disabled = false;
      $('resume').disabled = false;
    }
  };
}
$('create').onclick = () => {
  if ($('create').disabled || !selectedPair || !drawButton) return;
  const picked = selectedPair.slice();
  $('place').disabled = true;
  $('create').disabled = true;
  drawButton.disabled = true;
  $('resume').disabled = true;
  run(async () => {
    const { data, error } = await db
      .from('teams')
      .select(teamColumns)
      .in(
        'id',
        picked.map((t) => t.id),
      );
    if (error) throw error;
    const current = picked.map((t) => (data || []).find((x) => String(x.id) === String(t.id)));
    if (
      !current[0] ||
      !current[1] ||
      current.some((t) => t.restaurant_id !== $('place').value) ||
      Number(current[0].people_count) !== Number(current[1].people_count) ||
      Number(current[0].people_count) < 1
    ) {
      paintPair(null, 'تغيّرت بيانات الفرق. اضغط النرد للاختيار مجددًا.');
      throw Error('اختيار فريقين متساويين في عدد الأعضاء مطلوب.');
    }
    paintPair(current);
    $('create').disabled = true;
    const s = await host('create', { a: current[0].id, b: current[1].id });
    room = s.id;
    sessionStorage.setItem('teamqr:survey:v2:' + userId, room);
    return s;
  }).finally(() => {
    $('place').disabled = false;
    $('create').disabled = !selectedPair;
    drawButton.disabled = false;
    $('resume').disabled = false;
  });
};
$('resume').onclick = () => {
  if (locked) return;
  room = sessionStorage.getItem('teamqr:survey:v2:' + userId);
  $('resume').disabled = true;
  run(() => host('state')).finally(() => {
    if (!state) room = null;
    $('resume').disabled = false;
  });
};
$('start').onclick = () => {
  if ($('start').disabled) return;
  $('start').disabled = true;
  run(() => {
    const answers = $('items')
      .value.split('\n')
      .filter((l) => l.trim())
      .map((l) => {
        const [text, raw, ...rest] = l.split('|');
        const p = teamQR.digits(raw || '');
        if (rest.length || !text?.trim() || !p?.trim() || !/^\d+$/.test(p.trim()))
          throw Error('اكتب إجابة | نقاط في كل سطر');
        return { text: text.trim(), points: Number(p) };
      });
    if (
      !$('q').value.trim() ||
      answers.length < 2 ||
      answers.length > 12 ||
      answers.some((a) => a.text.length > 150 || a.points < 1 || a.points > 9999) ||
      new Set(answers.map((a) => a.text.toLowerCase())).size !== answers.length
    )
      throw Error('تحقّق من السؤال ومن عدد الإجابات وتفرّدها وقيمة النقاط.');
    return host('start', { question: $('q').value.trim(), answers });
  }).finally(() => {
    $('start').disabled = false;
  });
};
document.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-act]');
  if (!b || b.disabled) return;
  const action = b.dataset.act,
    rev = state?.rev;
  if (action === 'buzz' && player) {
    b.disabled = true;
    rpc('teamqr_survey_v2_player', { p_key: key, p_buzz: true, p_rev: rev })
      .then((s) => {
        render(s);
        status('متصل');
      })
      .catch((e) => status(teamQR.message(e), true))
      .finally(() => {
        if (b.isConnected) b.disabled = state?.phase !== 'buzz' || !!state?.buzzer;
      });
    return;
  }
  if (player) return;
  if (action === 'close' && !confirm('إنهاء الغرفة لجميع اللاعبين؟')) return;
  b.disabled = true;
  run(() => host(action, { rev, index: Number(b.dataset.index), side: Number(b.dataset.side) })).finally(
    () => {
      if (b.isConnected) b.disabled = false;
    },
  );
});
(async () => {
  try {
    db = teamQR.client(player);
    if (player) {
      $('back').hidden = true;
      if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(key)) throw Error('رابط الفريق غير صالح.');
      await refresh();
    } else {
      const {
        data: { session },
      } = await db.auth.getSession();
      if (!session || !(await rpc('is_admin', {}))) {
        status('سجّل دخول المشرف من Team QR أولًا.', true);
        return;
      }
      userId = session.user.id;
      db.auth.onAuthStateChange((event, s) => {
        if (event === 'SIGNED_OUT' || (event === 'SIGNED_IN' && s?.user?.id !== session.user.id))
          location.replace('index.html#games');
      });
      const places = await teamQR.rows(db, 'restaurants', 'id,name', 'name');
      $('place').replaceChildren(...places.map((r) => new Option(r.name, r.id)));
      setupRandomPicker();
      $('setup').hidden = false;
      $('resume').hidden = !sessionStorage.getItem('teamqr:survey:v2:' + userId);
      if (!places.length) {
        drawButton.disabled = true;
        status('أضف مطعمًا في لوحة الإدارة أولًا.', true);
        return;
      }
      status('متصل');
    }
    if (state?.phase !== 'closed') poll = setInterval(refresh, 1100);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refresh();
    });
  } catch (e) {
    status(teamQR.message(e), true);
  }
})();
