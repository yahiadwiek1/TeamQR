// Loaded only on the host screen. Questions created by the host stay in this browser.
const examples = [
  ['ما أكبر كوكب في المجموعة الشمسية؟', ['زحل', 'الأرض', 'المشتري', 'المريخ'], 2],
  ['كم ضلعًا للمسدّس؟', ['خمسة', 'ستة', 'سبعة', 'ثمانية'], 1],
  ['ما عاصمة اليابان؟', ['طوكيو', 'سيول', 'بكين', 'كيوتو'], 0],
  [
    'ما الغاز الذي تمتصه النباتات في عملية البناء الضوئي؟',
    ['الأكسجين', 'النيتروجين', 'الهيدروجين', 'ثاني أكسيد الكربون'],
    3,
  ],
  ['كم دقيقة في ساعتين؟', ['٦٠ دقيقة', '٩٠ دقيقة', '١٢٠ دقيقة', '١٨٠ دقيقة'], 2],
].map(([question, options, correct]) => ({ question, options, correct, max: 30 }));

export function createHost({ $, db, esc, rpc, run, screen, showError, letters, uid, resume }) {
  let snapshot,
    invite,
    editIndex,
    lastRound = -1,
    reveal = false;
  const storage = 'teamqr:quiz:bank:' + uid;
  let bank = [...examples];
  try {
    const saved = JSON.parse(localStorage.getItem(storage) || 'null');
    if (saved !== null) {
      if (
        !Array.isArray(saved) ||
        !saved.length ||
        !saved.every(
          (q) =>
            typeof q?.question === 'string' &&
            q.question.trim() &&
            Array.isArray(q.options) &&
            q.options.length === 4 &&
            q.options.every((v) => typeof v === 'string' && v.trim()) &&
            Number.isInteger(q.correct) &&
            q.correct >= 0 &&
            q.correct < 4 &&
            Number.isInteger(q.max) &&
            q.max > 0 &&
            q.max <= 1000000,
        )
      )
        throw Error();
      bank = saved;
    }
  } catch {
    showError(Error('تعذرت قراءة الأسئلة المحفوظة. تم تحميل الأمثلة مؤقتًا.'));
  }
  const remember = 'teamqr:quiz:last:' + uid;
  function list(index) {
    $('bank').replaceChildren(
      ...bank.map(
        (q, i) =>
          new Option(reveal ? i + 1 + '. ' + q.question : 'السؤال ' + (i + 1) + ' من ' + bank.length, i),
      ),
    );
    $('bank').value = String(index);
    ready();
  }
  function hideText() {
    reveal = false;
    $('revealBank').textContent = 'إظهار نص الأسئلة';
    $('revealBank').setAttribute('aria-pressed', 'false');
  }
  $('revealBank').onclick = () => {
    reveal = !reveal;
    $('revealBank').textContent = reveal ? 'إخفاء نص الأسئلة' : 'إظهار نص الأسئلة';
    $('revealBank').setAttribute('aria-pressed', String(reveal));
    list(Number($('bank').value));
  };
  $('qr').onclick = () => {
    if (!window.QRCode) return;
    $('largeCode').replaceChildren();
    new QRCode($('largeCode'), {
      text: invite,
      width: 720,
      height: 720,
      correctLevel: QRCode.CorrectLevel.M,
    });
    $('bigQr').showModal();
  };
  function ready() {
    const item = bank[Number($('bank').value)];
    const waiting = !snapshot?.players;
    $('start').disabled = waiting || !item;
    $('start').textContent = snapshot?.round ? 'بدء السؤال التالي' : 'بدء السؤال الأول';
    $('ready').textContent = waiting
      ? 'يتفعّل زر البدء عند انضمام أول لاعب.'
      : 'عدّ تنازلي ٣ ثوانٍ ثم ٣٠ ثانية للإجابة. الحد الأقصى ' + item.max + ' نقطة.';
  }
  function editor(edit) {
    editIndex = edit ? Number($('bank').value) : bank.length;
    const item = bank[editIndex] || { question: '', options: ['', '', '', ''], correct: 0, max: 30 };
    $('editTitle').textContent = edit ? 'تعديل السؤال' : 'إضافة سؤال';
    $('prompt').value = item.question;
    $('points').value = item.max;
    $('choices').innerHTML = item.options
      .map(
        (opt, i) =>
          '<div class="option"><input type="radio" name="correct" value="' +
          i +
          '" aria-label="الإجابة الصحيحة ' +
          letters[i] +
          '" ' +
          (item.correct === i ? 'checked' : '') +
          '><input type="text" name="option" maxlength="150" required aria-label="الخيار ' +
          letters[i] +
          '" placeholder="الخيار ' +
          letters[i] +
          '" value="' +
          esc(opt) +
          '"></div>',
      )
      .join('');
    $('formError').textContent = '';
    $('editor').showModal();
  }
  $('editorForm').onsubmit = (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    const question = $('prompt').value.trim();
    const options = form.getAll('option').map((v) => v.trim());
    const correct = Number(form.get('correct'));
    const max = Number($('points').value);
    if (!question || options.includes('') || new Set(options.map((v) => v.toLowerCase())).size !== 4) {
      $('formError').textContent = 'اكتب سؤالًا وأربعة خيارات مختلفة.';
      return;
    }
    const copy = [...bank];
    copy[editIndex] = { question, options, correct, max };
    try {
      localStorage.setItem(storage, JSON.stringify(copy));
    } catch {
      $('formError').textContent = 'تعذّر الحفظ. تحقق من مساحة التخزين في المتصفح.';
      return;
    }
    bank[editIndex] = copy[editIndex];
    hideText();
    list(editIndex);
    $('editor').close();
  };
  $('add').onclick = () => editor(false);
  $('edit').onclick = () => editor(true);
  $('bank').onchange = ready;
  for (const button of document.querySelectorAll('[data-dismiss]'))
    button.onclick = () => button.closest('dialog').close();
  $('setup').onsubmit = (event) => {
    event.preventDefault();
    if ($('restaurant').value) run('open');
  };
  $('start').onclick = () => {
    if (!snapshot?.players || !['lobby', 'won', 'timeout'].includes(snapshot.phase)) return;
    const index = Number($('bank').value);
    const next = bank[index];
    sessionStorage.setItem(remember + ':' + snapshot.room, String((index + 1) % bank.length));
    run('start', { ...next, round: snapshot.round });
  };
  $('closeRoom').onclick = () => {
    if (confirm('إنهاء اللعبة وإغلاق رابط الانضمام؟ تبقى نقاط الفرق محفوظة.')) run('close');
  };
  $('codes').onclick = async () => {
    $('codes').disabled = true;
    try {
      const codes = await rpc('codes');
      if (!Array.isArray(codes)) return;
      $('ticketList').innerHTML =
        codes
          .map(
            (t) =>
              '<div class="ticket"><div><b>' +
              esc(t.name) +
              '</b><p>فريق ' +
              esc(t.number) +
              ' · انضم ' +
              t.joined +
              ' من ' +
              t.size +
              '</p></div><strong dir="ltr">' +
              esc(t.pin) +
              '</strong></div>',
          )
          .join('') || '<p>لم تُسجّل فرق في هذا المطعم بعد.</p>';
      $('tickets').showModal();
    } catch (e) {
      showError(e);
    } finally {
      $('codes').disabled = false;
    }
  };
  $('tickets').onclose = () => $('ticketList').replaceChildren();
  $('copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(invite);
      $('copy').textContent = 'تم نسخ الرابط';
      setTimeout(() => ($('copy').textContent = 'نسخ رابط الانضمام'), 1800);
    } catch {
      window.prompt('انسخ رابط الانضمام', invite);
    }
  };
  function update(s) {
    if (snapshot?.room !== s.room) {
      const url = new URL('quiz.html', location.href);
      url.searchParams.set('room', s.room);
      invite = url.href;
      $('qr').replaceChildren();
      if (window.QRCode)
        new QRCode($('qr'), {
          text: invite,
          width: 288,
          height: 288,
          colorDark: '#0e1933',
          correctLevel: QRCode.CorrectLevel.M,
        });
      else $('qr').textContent = 'تعذر تحميل الرمز. انسخ الرابط بدلًا منه.';
      $('place').textContent = $('restaurant').selectedOptions[0].text;
      sessionStorage.setItem(remember, $('restaurant').value);
      sessionStorage.setItem(remember + ':room', s.room);
    }
    if (s.phase === 'countdown' && snapshot?.phase !== 'countdown') {
      $('bigQr').close();
      $('tickets').close();
    }
    snapshot = s;
    $('players').textContent = s.players;
    if (s.phase === 'lobby') {
      $('board').querySelector('h1').textContent = s.players ? 'اللاعبون جاهزون' : 'بانتظار اللاعبين';
      $('board').querySelector('p').textContent = s.players
        ? 'ابدأ السؤال عندما يكتمل انضمام الفرق.'
        : 'سيظهر عدد اللاعبين هنا بعد انضمامهم.';
    }
    $('teams').textContent = s.teams;
    $('desk').hidden = ['countdown', 'play'].includes(s.phase);
    if (!$('desk').hidden) {
      if (lastRound !== s.round) {
        const index = Number(sessionStorage.getItem(remember + ':' + s.room) ?? s.round);
        hideText();
        list(Number.isInteger(index) && index >= 0 ? index % bank.length : 0);
        lastRound = s.round;
      }
      ready();
    }
  }
  function closed() {
    snapshot = null;
    lastRound = -1;
    for (const d of document.querySelectorAll('dialog[open]')) d.close();
    sessionStorage.removeItem(remember);
    sessionStorage.removeItem(remember + ':room');
    $('qr').replaceChildren();
    $('desk').hidden = true;
    screen('setup');
  }
  async function init() {
    const data = await teamQR.rows(db, 'restaurants', 'id,name', 'name');
    screen('setup');
    $('restaurant').replaceChildren(...data.map((r) => new Option(r.name, r.id)));
    $('openRoom').disabled = !data.length;
    if (!data.length) return showError(Error('أضف مطعمًا في لوحة الإدارة أولًا.'));
    const previous = sessionStorage.getItem(remember);
    if (data.some((r) => r.id === previous)) {
      $('restaurant').value = previous;
      // Resume only the exact room previously opened in this tab.
      const id = sessionStorage.getItem(remember + ':room');
      if (/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id || '')) await resume(id);
    }
  }
  return { init, update, closed, ready, uid };
}
