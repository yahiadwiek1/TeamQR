'use strict';

const $ = (id) => document.getElementById(id);
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const letters = ['أ', 'ب', 'ج', 'د'];
const params = new URLSearchParams(location.search);
const player = params.has('room');
let room = params.get('room'),
  device,
  db,
  host;
let state,
  signature = '',
  busy = false,
  generation = 0,
  timer,
  offset = 0,
  failures = 0;
const live = () => ['countdown', 'play'].includes(state?.phase);
const serverNow = () => performance.now() + offset;
const remaining = () => Math.max(0, state.start + 30000 - serverNow());
const digits = teamQR.digits;

function showError(e, background = false) {
  const missing = ['PGRST202', '42883'].includes(e?.code);
  $('error').textContent = missing
    ? 'يحتاج وضع اللعب المباشر إلى تشغيل تحديث قاعدة البيانات الخاص بلعبة الأسئلة.'
    : background
      ? 'انقطع الاتصال مؤقتًا. نحاول استعادته…'
      : teamQR.message(e);
  $('error').hidden = false;
}
function signal(ok) {
  $('online').className = ok ? 'signal ok' : 'signal';
  $('online').textContent = ok ? 'متصل' : 'إعادة الاتصال';
}
function screen(name) {
  for (const id of ['boot', 'setup', 'join', 'arena', 'finished']) $(id).hidden = id !== name;
  $('adminTop').hidden = player;
  $('roomActions').hidden = player || name !== 'arena';
  $('invite').hidden = player;
}
async function rpc(action, data = {}) {
  const args = { p_action: action, p_room: room, p_data: data };
  if (player) args.p_device = device;
  else args.p_restaurant = $('restaurant').value || null;
  const request = db.rpc(player ? 'teamqr_quiz_play' : 'teamqr_quiz_host', args);
  const { data: out, error } = await (AbortSignal.timeout
    ? request.abortSignal(AbortSignal.timeout(9000))
    : request);
  if (error) throw error;
  return out;
}

function paintBoard(s) {
  const { phase, round, attempted, options, correct, team, mine, winner, award, ms } = s;
  const badge = player ? '<span class="team">' + esc(team) + '</span>' : '<span class="team">المشرف</span>';
  const title =
    '<div class="topline">' +
    badge +
    '<span>' +
    (round ? 'السؤال ' + round : 'غرفة الانتظار') +
    '</span></div>';
  let html = '';
  if (phase === 'lobby') {
    html =
      '<div class="welcome"><div class="decor" aria-hidden="true">؟</div>' +
      '<h1>' +
      (player ? 'أنت جاهز للّعب!' : 'بانتظار اللاعبين') +
      '</h1><p>' +
      (player
        ? 'سيظهر السؤال هنا عندما يبدأ المشرف. أبقِ هذه الصفحة مفتوحة.'
        : 'عند انضمام اللاعبين، اختر السؤال واضغط على زر البدء.') +
      '</p></div>';
  } else if (phase === 'countdown') {
    html =
      '<div class="welcome"><h2>استعدّ للسؤال</h2><strong id="countdown" aria-live="off">٣</strong></div>';
  } else {
    const ended = phase === 'won' || phase === 'timeout';
    let result = '';
    if (!ended) {
      html =
        '<div class="meter" aria-live="off"><div><b id="seconds">30</b> ثانية</div>' +
        '<div class="available"><b id="available"></b> نقطة</div></div>' +
        '<div class="track"><i id="progress"></i></div>';
    } else if (phase === 'won') {
      result =
        '<div class="result win"><b>' +
        (mine ? 'فاز فريقك!' : 'فاز فريق ' + esc(winner)) +
        '</b><span>' +
        (award ? 'أُضيفت ' + award + ' نقطة' : 'بلغ الفريق الحد الأعلى للنقاط') +
        ' · ' +
        (ms / 1000).toFixed(2) +
        ' ثانية</span></div>';
    } else {
      result = '<div class="result"><b>انتهى الوقت</b>لم يُجب أحد إجابة صحيحة. لا نقاط لهذا السؤال.</div>';
    }
    html += '<h1 class="question">' + esc(s.question) + '</h1>' + result;
    html +=
      '<div class="answers">' +
      options
        .map((option, i) => {
          const right = ended && i === correct;
          const content =
            '<span class="letter">' +
            letters[i] +
            '</span><b>' +
            esc(option) +
            '</b>' +
            (right ? '<span class="check" aria-label="الإجابة الصحيحة">✓</span>' : '');
          return player && !ended && !attempted
            ? '<button class="answer" data-choice="' + i + '">' + content + '</button>'
            : '<div class="answer' + (right ? ' right' : '') + '">' + content + '</div>';
        })
        .join('') +
      '</div>';
    if (player) {
      html +=
        '<p class="feedback">' +
        (ended
          ? 'انتظر السؤال التالي…'
          : attempted
            ? 'إجابتك غير صحيحة. ما زال بإمكان زملائك المحاولة.'
            : 'اضغط على الإجابة الصحيحة. لديك محاولة واحدة.') +
        '</p>';
    }
  }
  $('board').innerHTML = '<div class="spotlight">' + title + html + '</div>';
}

function tick() {
  if (!live()) return;
  if (state.phase === 'countdown') {
    const n = Math.ceil((state.start - serverNow()) / 1000);
    $('countdown').textContent = n > 0 ? n : '…';
    return;
  }
  const left = remaining();
  $('seconds').textContent = Math.ceil(left / 1000);
  $('available').textContent = Math.ceil((state.max * left) / 30000);
  $('progress').style.width = left / 300 + '%';
  $('progress').classList.toggle('low', left <= 5000);
  for (const el of document.querySelectorAll('[data-choice]')) el.disabled = busy || !left;
}
function apply(s, startTime) {
  state = s;
  room = s.room || room;
  if (s.now) offset = s.now - (startTime + performance.now()) / 2;
  if (s.phase === 'closed') {
    if (player) localStorage.removeItem('teamqr:quiz:pin:' + room);
    signature = '';
    if (player) screen('finished');
    else {
      room = null;
      host.closed();
    }
    return;
  }
  if (s.phase === 'join') {
    signature = '';
    $('board').replaceChildren();
    screen('join');
    return;
  }
  screen('arena');
  const key = [room, s.round, s.phase, s.attempted, s.team].join('|');
  if (key !== signature) {
    signature = key;
    paintBoard(s);
  }
  if (!player) host.update(s);
  tick();
}

// An answer may overtake an outstanding poll. Only the newest request can paint the page.
function schedule() {
  clearTimeout(timer);
  if (!room || ['join', 'closed'].includes(state?.phase) || document.hidden) return;
  let delay = state?.phase === 'play' ? 650 : 1200;
  if (state?.phase === 'countdown') delay = Math.max(35, Math.min(1100, state.start - serverNow() + 12));
  if (state?.phase === 'play') delay = Math.max(100, Math.min(delay, remaining() + 35));
  if (failures) delay = Math.min(6000, 900 * failures);
  timer = setTimeout(() => run('state'), delay);
}
async function run(action, data = {}) {
  if (busy) return;
  const poll = action === 'state';
  clearTimeout(timer);
  const seq = ++generation;
  busy = !poll;
  if (!poll) {
    $('error').hidden = true;
    document
      .querySelectorAll('#join button,#openRoom,#start,#closeRoom,[data-choice]')
      .forEach((b) => (b.disabled = true));
  }
  if (action === 'open') $('restaurant').disabled = true;
  const sent = performance.now();
  try {
    const s = await rpc(action, data);
    if (seq !== generation) return;
    if (!poll || failures || state?.round !== s.round || state?.phase !== s.phase) $('error').hidden = true;
    failures = 0;
    signal(true);
    apply(s, sent);
  } catch (err) {
    if (seq !== generation) return;
    if (!player && ['42501', 'PGRST301', 'PGRST303'].includes(err.code)) {
      location.replace('index.html#games');
      return;
    }
    if (poll) {
      failures++;
      signal(false);
    }
    showError(err, poll && !!state);
  } finally {
    if (seq === generation) {
      busy = false;
      document.querySelector('#join button').disabled = false;
      $('restaurant').disabled = false;
      $('openRoom').disabled = !$('restaurant').value;
      $('closeRoom').disabled = false;
      if (!player && host && !$('desk').hidden) host.ready();
      tick();
      schedule();
    }
  }
}
$('join').onsubmit = (event) => {
  event.preventDefault();
  const pin = digits($('pin').value.trim());
  if (!/^\d{6}$/.test(pin)) return showError(Error('أدخل رمزًا من ستة أرقام.'));
  run('join', { pin });
};
$('board').onclick = (event) => {
  const choice = event.target.closest('button[data-choice]');
  if (choice && !busy && player && state.phase === 'play' && remaining() && !state.attempted)
    run('answer', { round: state.round, choice: Number(choice.dataset.choice) });
};
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(timer);
  else if (room && !['join', 'closed'].includes(state?.phase)) run('state');
});
async function init() {
  if (!window.supabase) throw Error('تعذر تحميل مكتبة الاتصال. تحقق من الإنترنت ثم حدّث الصفحة.');
  db = teamQR.client(player);
  if (!player)
    db.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || (event === 'SIGNED_IN' && host && session?.user?.id !== host.uid))
        location.replace('index.html#games');
    });
  document.body.classList.toggle('player', player);
  setInterval(tick, 100);
  if (player) {
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(room)) {
      $('online').hidden = true;
      return screen('finished');
    }
    room = room.toLowerCase();
    const key = 'teamqr:quiz:device:' + room;
    device = localStorage.getItem(key);
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(device || '')) {
      if (!crypto.randomUUID) throw Error('افتح رابط اللعبة الآمن عبر HTTPS.');
      device = crypto.randomUUID();
    }
    localStorage.setItem(key, device);
    $('pin').value = localStorage.getItem('teamqr:quiz:pin:' + room) || '';
    return run('state');
  }
  const {
    data: { session },
  } = await db.auth.getSession();
  const admin = session && (await db.rpc('is_admin'));
  if (admin?.error) throw admin.error;
  if (admin?.data !== true) {
    location.replace('index.html#games/questions');
    return;
  }
  const { createHost } = await import('./quiz-host.js');
  host = createHost({
    $,
    db,
    esc,
    rpc,
    run,
    screen,
    showError,
    letters,
    uid: session.user.id,
    resume(id) {
      room = id;
      return run('state');
    },
  });
  await host.init();
  if (!failures) signal(true);
}
init().catch((e) => {
  $('boot').hidden = true;
  showError(e);
});
