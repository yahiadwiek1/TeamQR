
'use strict';

const URL_DB = 'https://fegycytdrzgnrzufsvaz.supabase.co';
const PUBLIC_KEY = 'sb_publishable_YNz9gwlvuOPnRwqNOqyqmQ_DyfwLOjo';

const $ = id => document.getElementById(id);

const esc = v => String(v ?? '').replace(
    /[&<>"']/g,
    c => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[c])
);

const fmt = v => String(v).padStart(4, '0');

const token = new URLSearchParams(location.search).get('qr');

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let db,
    restaurants = [],
    teams = [],
    authorized = false,
    timer,
    toastTimer,
    busy = false,
    pending = false,
    epoch = 0,
    lastData = '',
    query = '',
    filter = '',
    step = 1;

const titles = {
    dashboard: 'نظرة عامة',
    restaurants: 'المطاعم و QR',
    teams: 'معلومات الفرق',
    points: 'إدارة النقاط',
    ranking: 'ترتيب الفرق',
    games: 'الألعاب'
};

// ========================================
// الأدوات الأساسية
// ========================================

function show(id) {
    for (const x of ['boot', 'login', 'participant', 'admin']) {
        $(x).hidden = x !== id;
    }
}

function toast(message, bad = false) {
    const e = $('toast');

    e.textContent = message;
    e.className = bad ? 'bad' : '';
    e.hidden = false;

    clearTimeout(toastTimer);

    toastTimer = setTimeout(() => {
        e.hidden = true;
    }, 5500);
}

function errorText(e) {
    return e?.message || String(e);
}

async function result(p) {
    const { data, error } = await p;

    if (error) throw error;

    return data;
}

function restaurant(id) {
    return restaurants.find(r => r.id === id);
}

function restaurantName(id) {
    return restaurant(id)?.name ?? 'مطعم غير معروف';
}

function membersOf(t) {
    return Array.isArray(t.members) ? t.members : [];
}

function route() {
    const [page, id] = location.hash.slice(1).split('/');

    return {
        page: page === 'restaurant'
            ? 'restaurant'
            : Object.hasOwn(titles, page)
                ? page
                : 'dashboard',
        id
    };
}

function go(page, id) {
    const hash = '#' + page + (id ? '/' + id : '');

    if (location.hash === hash) {
        render();
    } else {
        location.hash = hash;
    }
}

function status(r) {
    return `
        <span class="pill ${r.active ? '' : 'closed'}">
            ${r.active ? 'التسجيل مفتوح' : 'التسجيل متوقف'}
        </span>
    `;
}

function button(
    label,
    action,
    id = '',
    cls = 'secondary',
    other = ''
) {
    return `
        <button
            class="${cls}"
            data-action="${action}"
            data-id="${esc(id)}"
            ${other}
        >
            ${label}
        </button>
    `;
}

function empty(text = 'لا توجد بيانات حتى الآن') {
    return `<div class="empty">${esc(text)}</div>`;
}

function stat(label, value, icon) {
    return `
        <div class="stat">
            <span class="stat-icon">${icon}</span>
            <strong>${esc(value)}</strong>
            <small>${label}</small>
        </div>
    `;
}

function section(title, body, actions = '') {
    return `
        <section class="panel">
            <div class="section-head">
                <h2>${title}</h2>
                <div class="actions">${actions}</div>
            </div>
            ${body}
        </section>
    `;
}

function table(headers, rows) {
    return rows.length
        ? `
            <div class="table-wrap">
                <table>
                    <thead>
                        <tr>
                            ${headers.map(h => `<th>${h}</th>`).join('')}
                        </tr>
                    </thead>
                    <tbody>
                        ${rows.join('')}
                    </tbody>
                </table>
            </div>
        `
        : empty();
}

function row(cells) {
    return `
        <tr>
            ${cells.map(c => `<td>${c}</td>`).join('')}
        </tr>
    `;
}

function score(n) {
    return `<span class="number score">${esc(n)}</span>`;
}

function teamLabel(t) {
    return `<strong>${esc(t.team_name)}</strong>`;
}

function code(t) {
    return `
        <span class="number">
            ${esc(fmt(t.team_number))}
        </span>
    `;
}

// ========================================
// البحث والتصفية
// ========================================

function filtered(items = teams) {
    const q = query.trim().toLocaleLowerCase();

    return items.filter(t =>
        (!filter || t.restaurant_id === filter) &&
        (
            !q ||
            [
                t.team_name,
                fmt(t.team_number),
                restaurantName(t.restaurant_id),
                ...membersOf(t)
            ].some(v =>
                String(v).toLocaleLowerCase().includes(q)
            )
        )
    );
}

function filters() {
    return `
        <div class="filters">

            <input
                id="search"
                aria-label="البحث عن فريق"
                placeholder="ابحث بالاسم أو الرقم أو اسم فرد..."
                value="${esc(query)}"
            >

            <select
                id="filter"
                aria-label="تصفية حسب المطعم"
            >
                <option value="">جميع المطاعم</option>

                ${restaurants.map(r => `
                    <option
                        value="${esc(r.id)}"
                        ${filter === r.id ? 'selected' : ''}
                    >
                        ${esc(r.name)}
                    </option>
                `).join('')}

            </select>

        </div>
    `;
}

// ========================================
// ترتيب الفرق
// ========================================

function rankList(items) {
    let prev = null;
    let rank = 0;

    return [...items]
        .sort((a, b) =>
            b.points - a.points ||
            Number(a.team_number) - Number(b.team_number)
        )
        .map((t, i) => {
            if (t.points !== prev) {
                rank = i + 1;
            }

            prev = t.points;

            return { t, rank };
        });
}

function ranking(items) {
    return table(
        [
            'الترتيب',
            'رقم الفريق',
            'الفريق',
            'المطعم',
            'النقاط'
        ],

        rankList(items).map(({ t, rank }) =>
            row([
                `
                    <span class="rank ${rank === 1 ? 'first' : ''}">
                        ${rank}
                    </span>
                `,
                code(t),
                teamLabel(t),
                esc(restaurantName(t.restaurant_id)),
                score(t.points)
            ])
        )
    );
}

// ========================================
// جدول الفرق + زر حذف الفريق
// ========================================

function teamTable(items, pointsMode = false) {
    return table(
        [
            'رقم الفريق',
            'اسم الفريق',
            'المطعم',
            'الأفراد',
            'النقاط',
            pointsMode ? 'تعديل النقاط' : 'التفاصيل'
        ],

        items.map(t => row([
            code(t),

            teamLabel(t),

            esc(restaurantName(t.restaurant_id)),

            esc(t.people_count),

            score(t.points),

            pointsMode
                ? `
                    <div class="actions">

                        ${button(
                            '＋',
                            'delta',
                            t.id,
                            'primary',
                            'data-sign="1"'
                        )}

                        ${button(
                            '−',
                            'delta',
                            t.id,
                            'secondary',
                            'data-sign="-1"'
                        )}

                        ${button(
                            'تعيين',
                            'set-points',
                            t.id
                        )}

                    </div>
                `
                : `
                    <div class="actions">

                        ${button(
                            'معلومات الفريق',
                            'details',
                            t.id
                        )}

                        ${button(
                            'حذف الفريق',
                            'delete-team',
                            t.id,
                            'danger'
                        )}

                    </div>
                `
        ]))
    );
}

// ========================================
// الصفحة الرئيسية
// ========================================

function dashboard() {
    return `
        <div class="hero">
            <div>
                <span class="eyebrow">CONTROL CENTER</span>
                <h1>لوحة إدارة Team QR</h1>

                <p>
                    تابع تسجيل الفرق وإدارة المطاعم والنقاط
                    من مكان واحد.
                </p>
            </div>

            <div class="hero-mark">▦</div>
        </div>

        <div class="stats">

            ${stat(
                'إجمالي المطاعم',
                restaurants.length,
                '▦'
            )}

            ${stat(
                'الفرق المسجلة',
                teams.length,
                '♙'
            )}

            ${stat(
                'إجمالي المشاركين',
                teams.reduce(
                    (s, t) => s + Number(t.people_count),
                    0
                ),
                '◎'
            )}

            ${stat(
                'مجموع النقاط',
                teams.reduce(
                    (s, t) => s + Number(t.points),
                    0
                ),
                '★'
            )}

        </div>

        ${section(
            'آخر الفرق المسجلة',
            teamTable([...teams].reverse().slice(0, 5)),
            button('عرض الجميع', 'go', 'teams')
        )}

        ${section(
            'المتصدرون',
            ranking(teams),
            button('جدول الترتيب', 'go', 'ranking')
        )}
    `;
}

// ========================================
// صفحة المطاعم
// ========================================

function restaurantsPage() {
    return `
        <div class="section-head">

            <div>
                <h2>إدارة المطاعم</h2>
                <p class="muted">
                    لكل مطعم رابط تسجيل ورمز QR مستقل.
                </p>
            </div>

            ${button(
                '＋ إضافة مطعم',
                'add',
                '',
                'primary'
            )}

        </div>

        <div class="grid">

            ${restaurants.length
                ? restaurants.map(r => `
                    <article class="restaurant-card">

                        <div>${status(r)}</div>

                        <h3>${esc(r.name)}</h3>

                        <div class="muted">
                            ${teams.filter(
                                t => t.restaurant_id === r.id
                            ).length}
                            فريق مسجل
                        </div>

                        <div class="actions">
                            ${button(
                                'فتح المطعم و QR',
                                'open-restaurant',
                                r.id,
                                'primary'
                            )}
                        </div>

                    </article>
                `).join('')
                : empty('أضف مطعمك الأول')
            }

        </div>
    `;
}

// ========================================
// روابط QR
// ========================================

function qrLink(r) {
    const u = new URL(location.href);

    u.hash = '';
    u.search = '';

    u.searchParams.set('qr', r.qr_token);

    return u.href;
}

// ========================================
// الصفحة المستقلة لكل مطعم
// ========================================

function restaurantPage(id) {
    const r = restaurant(id);

    if (!r) {
        return section(
            'المطعم',
            empty('المطعم غير موجود'),
            button('عودة', 'go', 'restaurants')
        );
    }

    const items = teams.filter(
        t => t.restaurant_id === id
    );

    return `
        <div class="section-head">

            <div>
                <h2>${esc(r.name)}</h2>
                ${status(r)}
            </div>

            <div class="actions">

                ${button('عودة', 'go', 'restaurants')}

                ${button('تعديل الاسم', 'edit', id)}

                ${button(
                    r.active
                        ? 'إيقاف التسجيل'
                        : 'فتح التسجيل',
                    'toggle',
                    id
                )}

                ${button(
                    'حذف المطعم',
                    'delete',
                    id,
                    'danger'
                )}

            </div>

        </div>

        <div class="split">

            <section class="panel qr-panel">

                <h2>${esc(r.name)}</h2>

                <p class="muted">
                    امسح الرمز لتسجيل الفريق
                </p>

                <div
                    id="qr"
                    class="qr-image"
                    aria-label="رمز QR"
                ></div>

                <div class="qr-link">
                    ${esc(qrLink(r))}
                </div>

                <div class="actions">

                    ${button('نسخ الرابط', 'copy', id)}

                    ${button(
                        'تحميل PNG',
                        'download-qr',
                        id,
                        'primary'
                    )}

                    ${button('طباعة QR', 'print', id)}

                </div>

            </section>

            <section class="panel">

                <h2>إحصائيات المطعم</h2>

                <div class="grid">

                    ${stat('الفرق', items.length, '♙')}

                    ${stat(
                        'الأفراد',
                        items.reduce(
                            (s, t) => s + Number(t.people_count),
                            0
                        ),
                        '◎'
                    )}

                    ${stat(
                        'النقاط',
                        items.reduce(
                            (s, t) => s + Number(t.points),
                            0
                        ),
                        '★'
                    )}

                </div>

                <p class="muted">
                    يبقى رمز QR ثابتاً عند تعديل اسم المطعم
                    أو إيقاف التسجيل.
                </p>

            </section>

        </div>

        ${section(
            'فرق هذا المطعم',
            teamTable(items),
            button('Excel', 'export-restaurant', id)
        )}
    `;
}

// ========================================
// صفحات الفرق والنقاط والترتيب
// ========================================

function listPage(page) {
    const isPoints = page === 'points';
    const isRank = page === 'ranking';

    return `
        <section class="panel">

            <div class="section-head">

                <div>

                    <h2>${titles[page]}</h2>

                    <p class="muted">
                        ${
                            isPoints
                                ? 'حدد قيمة الزيادة أو النقصان، ثم اضغط الزر بجانب الفريق.'
                                : isRank
                                    ? 'ترتيب تنازلي بالنقاط؛ الفرق المتعادلة لها نفس المركز.'
                                    : 'ابحث عن الفريق واعرض أسماء أفراده.'
                        }
                    </p>

                </div>

                <div class="actions">

                    ${
                        isPoints
                            ? `
                                <label style="margin:0">

                                    قيمة التعديل

                                    <input
                                        id="step"
                                        type="number"
                                        min="1"
                                        max="1000000"
                                        value="${step}"
                                        style="width:110px"
                                    >

                                </label>
                            `
                            : button(
                                '↓ تصدير Excel',
                                'export',
                                '',
                                'primary'
                            )
                    }

                </div>

            </div>

            ${filters()}

            <div id="listResults"></div>

        </section>
    `;
}

function renderList() {
    const el = $('listResults');

    if (!el) return;

    const { page } = route();

    const items = filtered();

    el.innerHTML =
        `<p class="muted">${items.length} فريق</p>` +
        (
            page === 'ranking'
                ? ranking(items)
                : teamTable(items, page === 'points')
        );
}

// ========================================
// عرض الصفحات
// ========================================


// لعبة الأسئلة — إدارة المسابقة من لوحة الأدمن
const sampleQuestions = [
    { question: 'ما أكبر كوكب في المجموعة الشمسية؟', answer: 'المشتري', points: 30 },
    { question: 'كم ضلعاً للمسدس؟', answer: 'ستة أضلاع', points: 30 },
    { question: 'ما عاصمة اليابان؟', answer: 'طوكيو', points: 30 },
    { question: 'ما الغاز الذي تمتصه النباتات في عملية البناء الضوئي؟', answer: 'ثاني أكسيد الكربون', points: 30 },
    { question: 'كم دقيقة في ساعتين؟', answer: '120 دقيقة', points: 30 }
];
let questionBank = sampleQuestions.map(q => ({...q}));
let questionIndex = 0, questionTeam = '', answerVisible = false;
let questionAwards = new Map(), questionBusy = false;
const QUIZ_DURATION_MS = 30000;
let questionDeadlines = new Map(), quizTimerHandle = null;
let quizPendingPoints = null;

// Keep the deadline independent of rendering and automatic data refresh.
function quizRemaining(index = questionIndex, now = performance.now()) {
    const deadline = questionDeadlines.get(index);
    return deadline === undefined ? QUIZ_DURATION_MS : Math.max(0, deadline - now);
}
function quizAvailablePoints(max, remaining) {
    return remaining <= 0 ? 0 : Math.min(max, Math.ceil(max * remaining / QUIZ_DURATION_MS));
}
function quizState() {
    const q = questionBank[questionIndex];
    const awarded = questionAwards.get(questionIndex);
    const started = questionDeadlines.has(questionIndex);
    const remaining = quizRemaining();
    return {started, remaining, awarded,
        running: started && remaining > 0 && !awarded && !questionBusy,
        points: awarded ? awarded.points : (quizPendingPoints ?? quizAvailablePoints(q.points, remaining))};
}
function updateQuizClock() {
    const clock = $('quizClock');
    if (!clock || !authorized) return;
    const state = quizState();
    const seconds = Math.ceil(state.remaining / 1000);
    clock.textContent = state.awarded ? '✓' : String(seconds).padStart(2,'0');
    clock.classList.toggle('urgent', state.running && seconds <= 5);
    $('quizProgress').style.width = (state.awarded ? 0 : state.remaining / QUIZ_DURATION_MS * 100) + '%';
    $('quizLivePoints').textContent = state.points;
    $('quizClockStatus').textContent = state.awarded ? 'تم احتساب النقاط' : questionBusy ? 'جارٍ حفظ الإجابة' : !state.started ? 'جاهز للبدء' : state.remaining <= 0 ? 'انتهى الوقت — لا نقاط' : 'الوقت المتبقي بالثواني';
    for (const action of ['quiz-correct','quiz-wrong']) {
        const b = $('content').querySelector('[data-action="'+action+'"]');
        if (b) b.disabled = !state.running || !questionTeam;
    }
}
function startQuizClock() {
    if (questionBusy || questionAwards.has(questionIndex) || questionDeadlines.has(questionIndex)) return;
    questionDeadlines.set(questionIndex, performance.now() + QUIZ_DURATION_MS);
    answerVisible = false;
    if (quizTimerHandle === null) quizTimerHandle = setInterval(updateQuizClock, 100);
    render();
}



// BINGO — recreational number calling, no wagers or monetary prizes.
const BINGO_LETTERS = 'BINGO';
let bingoDrawn = [];
let bingoCards = [];
let bingoDisplay = false;
function bingoLetter(n) { return BINGO_LETTERS[Math.floor((n - 1) / 15)]; }
function bingoDraw() {
    const available = Array.from({length:75}, (_,i)=>i+1).filter(n=>!bingoDrawn.includes(n));
    if (!available.length) return null;
    const n = available[Math.floor(Math.random()*available.length)];
    bingoDrawn.push(n);
    return n;
}
function bingoMakeCard() {
    const columns = Array.from({length:5}, (_,c)=>{
        const nums = Array.from({length:15}, (_,i)=>c*15+i+1);
        for (let i=nums.length-1;i>0;i--) {
            const j=Math.floor(Math.random()*(i+1));
            [nums[i],nums[j]]=[nums[j],nums[i]];
        }
        return nums.slice(0,5);
    });
    columns[2][2]=null;
    return columns;
}
function bingoCardMarkup(card, i) {
    return `<article class="bingo-paper" dir="ltr"><h3>BINGO ${i+1}</h3><p dir="rtl">اسم الفريق: ........................</p><div class="bingo-card-grid">${[...BINGO_LETTERS].map(l=>`<strong>${l}</strong>`).join('')}${Array.from({length:5},(_,r)=>card.map(c=>`<span>${c[r]===null?'FREE':c[r]}</span>`).join('')).join('')}</div></article>`;
}
function bingoPage() {
    const last = bingoDrawn.at(-1);
    const drawn = new Set(bingoDrawn);
    const board = [...BINGO_LETTERS].map((letter,i)=>`<div class="bingo-board-row"><strong class="bingo-letter-head">${letter}</strong>${Array.from({length:15},(_,j)=>{const n=i*15+j+1;return `<span class="bingo-cell${drawn.has(n)?' called':''}${n===last?' latest':''}">${n}</span>`;}).join('')}</div>`).join('');
    return `<div class="section-head"><div><h2>لعبة بينغو (BINGO)</h2><p class="muted">اسحب الأرقام واطلب من الفرق تحديدها على بطاقاتهم.</p></div><div class="actions">${button('عودة للألعاب','go','games')}${button('عرض كبير','bingo-display')}${button('جولة جديدة','bingo-reset')}</div></div>
    <section class="bingo-stage${bingoDisplay?' bingo-expanded':''}" aria-label="لوحة بينغو">
      <div class="bingo-brand" dir="ltr"><span class="bingo-counter" aria-label="الأرقام المسحوبة">${bingoDrawn.length} / 75</span><h2>BINGO</h2><span class="bingo-counter-label" dir="rtl">الأرقام المسحوبة</span></div>
      <div class="bingo-draw" dir="ltr" aria-live="polite"><span class="bingo-draw-letter">${last?bingoLetter(last):'?'}</span><b>+</b><span class="bingo-draw-number">${last??'?'}</span></div>
      <div class="bingo-controls" dir="rtl">${button(bingoDrawn.length===75?'انتهت جميع الأرقام':'◉ اسحب رقمًا — ROLL','bingo-roll','','bingo-roll',bingoDrawn.length===75?'disabled':'')}${bingoDisplay?button('إغلاق العرض الكبير','bingo-display','','secondary'):''}</div>
      <div class="bingo-board" dir="ltr">${board}</div>
      <div class="bingo-history"><strong>آخر الأرقام:</strong> <span dir="ltr">${bingoDrawn.slice(-8).reverse().map(n=>bingoLetter(n)+'-'+n).join(' · ')||'—'}</span></div>
    </section>
    <section class="panel"><div class="section-head"><div><h2>بطاقات الفرق</h2><p class="muted">بطاقات 5 × 5، يمكن طباعتها وتوزيعها مجانًا على المشاركين.</p></div><div class="actions">${button('توليد 4 بطاقات','bingo-cards','','primary')}${button('طباعة البطاقات','bingo-print','','secondary',bingoCards.length?'':'disabled')}</div></div>
    <div id="bingoPrintArea" class="bingo-paper-grid">${bingoCards.map(bingoCardMarkup).join('')}</div><p class="muted">الفوز عند إكمال صف أو عمود أو قطر بحسب قواعد الجولة. يمكن للأدمن إضافة نقاط الفريق من صفحة إدارة النقاط. حالة السحب والبطاقات مؤقتة في هذه الجلسة.</p></section>`;
}

function gamesPage() {
    return section('الألعاب', `
        <div class="grid"><article class="restaurant-card">
            <span class="stat-icon" aria-hidden="true">؟</span>
            <h3>لعبة الأسئلة</h3>
            <p class="muted">مسابقة معلومات بين الفرق: 30 ثانية لكل سؤال، والإجابة الأسرع تكسب نقاطاً أكثر.</p>
            <div class="actions">${button('فتح اللعبة', 'go', 'games/questions', 'primary')}</div>
        </article><article class="restaurant-card">
            <span class="stat-icon" aria-hidden="true">#</span>
            <h3>لعبة بينغو (BINGO)</h3>
            <p class="muted">سحب الأرقام من 1 إلى 75 بلا تكرار، مع لوحة عرض وبطاقات للفرق.</p>
            <div class="actions">${button('فتح اللعبة', 'go', 'games/bingo', 'primary')}</div>
        </article><article class="restaurant-card">
            <span class="stat-icon" aria-hidden="true">⚡</span>
            <h3>تحدي إجابات الجمهور</h3>
            <p class="muted">فريقان، زر سرعة على الهواتف، إجابات مخفية وفرصة سرقة الجولة.</p>
            <div class="actions"><a class="primary" style="padding:10px 15px;border-radius:10px;text-decoration:none" href="survey.html">فتح اللعبة</a></div>
        </article></div>`);
}

function questionsPage() {
    const q = questionBank[questionIndex];
    const awarded = questionAwards.get(questionIndex);
    if (!teams.some(t => String(t.id) === questionTeam)) questionTeam = '';
    const disabled = questionBusy ? 'disabled' : '';
    const state = quizState();
    return `
      <div class="section-head"><div><h2>لعبة الأسئلة</h2><p class="muted">اختر الفريق، واضغط بدء السؤال. سجّل الإجابة فور سماعها لاحتساب نقاط السرعة.</p></div>
      <div class="actions">${button('عودة للألعاب', 'go', 'games')}
      ${button('＋ إضافة سؤال', 'quiz-add', '', 'primary', disabled)}
      ${button('جولة جديدة', 'quiz-reset', '', 'secondary', disabled)}</div></div>
      <section class="panel quiz-panel">
        <div class="section-head"><span class="eyebrow">السؤال ${questionIndex+1} من ${questionBank.length}</span><span class="pill">${q.points} نقطة كحد أقصى</span></div>
        <div class="quiz-timer-box">
          <div><div id="quizClock" class="quiz-clock" dir="ltr">30</div><span id="quizClockStatus" class="muted">جاهز للبدء</span></div>
          <div><strong id="quizLivePoints" class="quiz-live-points">${state.points}</strong><div class="muted">النقاط المتاحة الآن</div></div>
        </div>
        <div class="quiz-progress-track" aria-hidden="true"><div id="quizProgress"></div></div>
        <h2 class="quiz-question">${state.started || awarded ? esc(q.question) : 'السؤال مخفي حتى تبدأ العدّاد'}</h2>
        ${!state.started && !awarded ? `<div class="actions">${button('▶ بدء السؤال — 30 ثانية','quiz-start','','primary',disabled)}</div>` : ''}
        ${answerVisible ? `<div class="quiz-answer"><strong>الإجابة:</strong> ${esc(q.answer)}</div>` : `<p class="muted">الإجابة مخفية حتى يطلب الأدمن إظهارها.</p>`}
        <div class="actions">${button(answerVisible ? 'إخفاء الإجابة' : 'إظهار الإجابة', 'quiz-reveal', '', 'secondary', (!state.started || questionBusy) ? 'disabled' : '')}
        ${button('تعديل السؤال', 'quiz-edit', '', 'secondary', (questionBusy || awarded || state.started) ? 'disabled' : '')}</div>
        <label>الفريق المجيب<select id="quizTeam" ${questionBusy || awarded ? 'disabled' : ''}><option value="">اختر الفريق</option>${teams.map(t=>`<option value="${esc(t.id)}" ${String(t.id)===questionTeam?'selected':''}>${esc(fmt(t.team_number)+' — '+t.team_name+' — '+restaurantName(t.restaurant_id))}</option>`).join('')}</select></label>
        ${awarded ? `<div class="quiz-answer">تم منح ${awarded.points} نقطة للفريق ${esc(awarded.name)}.</div>` : `<div class="actions">${button(questionBusy?'جارٍ الحفظ...':'✓ إجابة صحيحة — منح النقاط', 'quiz-correct', '', 'primary', (!questionTeam || !state.running) ? 'disabled' : '')}${button('إجابة خاطئة — بلا نقاط', 'quiz-wrong', '', 'secondary', (!questionTeam || !state.running) ? 'disabled' : '')}</div>`}
        ${teams.length ? '' : '<p class="muted">سجّل فريقاً أولاً لتتمكن من منحه النقاط.</p>'}
        <div class="actions quiz-navigation">${button('السابق', 'quiz-prev', '', 'secondary', (questionBusy || questionIndex===0)?'disabled':'')}${button('التالي', 'quiz-next', '', 'primary', (questionBusy || questionIndex===questionBank.length-1)?'disabled':'')}</div>
      </section>
      <p class="muted">الأسئلة وحالة الجولة مؤقتة في هذه الصفحة؛ النقاط المحفوظة تبقى في قاعدة البيانات. لكل سؤال فريق فائز واحد في الجولة الحالية. عند انتهاء الوقت لا تُمنح نقاط؛ التنقل بين الصفحات لا يعيد العدّاد.</p>`;
}

function quizQuestionForm(edit = false) {
    const index = questionIndex;
    const q = edit ? questionBank[index] : {question:'',answer:'',points:30};
    modal(edit ? 'تعديل السؤال' : 'إضافة سؤال', `
        <form id="quizForm">
          <label>السؤال<textarea id="quizQuestionInput" rows="3" maxlength="500" required>${esc(q.question)}</textarea></label>
          <label>الإجابة<input id="quizAnswerInput" maxlength="300" required value="${esc(q.answer)}"></label>
          <label>الحد الأقصى للنقاط<input id="quizPointsInput" type="number" min="1" max="1000000" step="1" required value="${q.points}"></label>
          <button class="primary" type="submit">حفظ السؤال</button>
          <p id="quizFormError" class="error"></p>
        </form>`);
    $('quizForm').onsubmit = e => {
        e.preventDefault();
        const question = $('quizQuestionInput').value.trim();
        const answer = $('quizAnswerInput').value.trim();
        const points = Number($('quizPointsInput').value);
        if (!question || !answer || !Number.isInteger(points) || points<1 || points>1000000) {
            $('quizFormError').textContent = 'أدخل السؤال والإجابة وعدد نقاط صحيحاً.'; return;
        }
        if (edit) {
            if (questionAwards.has(index) || questionDeadlines.has(index)) return;
            questionBank[index] = {question,answer,points};
            questionIndex = index;
        } else {
            questionBank.push({question,answer,points});
            questionIndex = questionBank.length-1;
        }
        answerVisible = false;
        closeModal(); render(); toast('تم حفظ السؤال للجولة الحالية');
    };
}

function render() {
    if (!authorized) return;

    const { page, id } = route();

    $('pageTitle').textContent =
        page === 'restaurant'
            ? 'تفاصيل المطعم'
            : titles[page];

    document.querySelectorAll('[data-nav]').forEach(b => {
        b.classList.toggle(
            'active',
            b.dataset.nav === (
                page === 'restaurant' ? 'restaurants' : page
            )
        );
    });

    if (page === 'games') {
        $('content').innerHTML = id === 'questions' ? questionsPage() : id === 'bingo' ? bingoPage() : gamesPage();
        if (id === 'questions') updateQuizClock();
        return;
    }

    $('content').innerHTML =
        page === 'dashboard'
            ? dashboard()
            : page === 'restaurants'
                ? restaurantsPage()
                : page === 'restaurant'
                    ? restaurantPage(id)
                    : listPage(page);

    renderList();

    if (
        page === 'restaurant' &&
        restaurant(id) &&
        $('qr')
    ) {
        if (window.QRCode) {
            new QRCode($('qr'), {
                text: qrLink(restaurant(id)),
                width: 240,
                height: 240,
                correctLevel: QRCode.CorrectLevel.M
            });
        } else {
            $('qr').textContent = 'تعذر تحميل مكتبة QR';
        }
    }
}

// ========================================
// تحميل البيانات من Supabase
// ========================================

async function allRows(tableName, columns, order) {
    const out = [];

    for (let from = 0;;) {
        const batch = await result(
            db.from(tableName)
                .select(columns)
                .order(order, { ascending: true })
                .range(from, from + 499)
        );

        if (!batch?.length) break;

        out.push(...batch);

        from += batch.length;
    }

    return out;
}

function sync(ok) {
    $('sync').classList.toggle('off', !ok);

    $('sync').innerHTML = ok
        ? '<i></i> متصل'
        : '<i></i> تعذر التحديث';

    $('sync').title = ok
        ? 'آخر تحديث ' + new Date().toLocaleTimeString('ar')
        : '';
}

// ========================================
// التحديث التلقائي
// ========================================

async function refresh(force = false) {
    if (!authorized) return;

    if (busy) {
        pending = true;
        return;
    }

    busy = true;

    const runEpoch = epoch;

    try {
        const allowed = await result(
            db.rpc('is_admin')
        );

        if (!authorized || runEpoch !== epoch) return;

        if (allowed !== true) {
            await logout();

            toast('انتهت صلاحية الوصول', true);

            return;
        }

        const [r, t] = await Promise.all([

            allRows(
                'restaurants',
                'id,name,qr_token,active,created_at',
                'id'
            ),

            allRows(
                'teams',
                'id,team_number,restaurant_id,team_name,people_count,members,points,created_at',
                'team_number'
            )

        ]);

        if (!authorized || runEpoch !== epoch) return;

        const next = JSON.stringify([r, t]);

        restaurants = r;
        teams = t;

        sync(true);

        if (force || next !== lastData) {
            lastData = next;

            if ($('listResults')) {

                const sel = $('filter');

                if (sel) {
                    sel.innerHTML =
                        '<option value="">جميع المطاعم</option>' +
                        restaurants.map(r => `
                            <option value="${esc(r.id)}">
                                ${esc(r.name)}
                            </option>
                        `).join('');

                    if (filter && !restaurant(filter)) {
                        filter = '';
                    }

                    sel.value = filter;
                }

                renderList();

            } else {
                render();
            }
        }

    } catch (e) {

        if (authorized && runEpoch === epoch) {
            sync(false);

            if (force) {
                toast(errorText(e), true);
            }
        }

    } finally {

        busy = false;

        if (pending) {
            pending = false;
            void refresh(true);
        }

    }
}

// ========================================
// النوافذ المنبثقة
// ========================================

function modal(title, html) {
    $('modalTitle').textContent = title;

    $('modalBody').innerHTML = html;

    if (!$('modal').open) {
        $('modal').showModal();
    }
}

function closeModal() {
    if ($('modal').open) {
        $('modal').close();
    }

    $('modalBody').replaceChildren();
}

function formModal(
    title,
    label,
    initial,
    submit,
    opts = {}
) {
    modal(title, `
        <form id="modalForm">

            <label>

                ${label}

                <input
                    id="modalInput"
                    ${
                        opts.number
                            ? 'type="number" min="0" max="1000000"'
                            : 'maxlength="100"'
                    }
                    value="${esc(initial)}"
                    required
                >

            </label>

            <div class="actions">

                <button class="primary" type="submit">
                    حفظ
                </button>

                <button
                    class="secondary"
                    type="button"
                    id="cancelModal"
                >
                    إلغاء
                </button>

            </div>

            <p id="modalError" class="error"></p>

        </form>
    `);

    $('cancelModal').onclick = closeModal;

    $('modalForm').onsubmit = async e => {
        e.preventDefault();

        const b = e.target.querySelector('button');

        b.disabled = true;

        try {
            await submit($('modalInput').value);

            closeModal();

            await refresh(true);

            toast('تم الحفظ بنجاح');

        } catch (e) {

            if ($('modalError')) {
                $('modalError').textContent = errorText(e);
            }

        } finally {
            b.disabled = false;
        }
    };
}

// ========================================
// تعديل البيانات والنقاط
// ========================================

async function mutate(p, msg) {
    await result(p);

    await refresh(true);

    toast(msg);
}

async function pointChange(id, value, mode) {
    await result(
        db.rpc('teamqr_points', {
            p_team_id: id,
            p_value: value,
            p_mode: mode
        })
    );
}

// ========================================
// عرض معلومات الفريق
// ========================================

function showDetails(t) {
    const names = membersOf(t);

    modal(
        'معلومات الفريق ' + fmt(t.team_number),

        `
            <p>
                <strong>${esc(t.team_name)}</strong>
            </p>

            <p>
                المطعم:
                ${esc(restaurantName(t.restaurant_id))}
            </p>

            <p>
                عدد الأفراد: ${esc(t.people_count)}
                |
                النقاط: ${esc(t.points)}
            </p>

            <h3>أسماء أفراد الفريق</h3>

            ${
                names.length
                    ? `
                        <ol class="members-list">
                            ${names.map(n => `
                                <li>${esc(n)}</li>
                            `).join('')}
                        </ol>
                    `
                    : empty(
                        'فريق قديم؛ لم تُسجّل الأسماء في النسخة السابقة.'
                    )
            }
        `
    );
}

// ========================================
// تصدير Excel
// ========================================

function exportExcel(items, rankingMode = false) {
    if (!window.XLSX) {
        throw Error('تعذر تحميل مكتبة Excel');
    }

    const rows = [[
        'رقم الفريق',
        'اسم الفريق',
        'المطعم',
        'عدد الأفراد',
        'أسماء الأفراد',
        'النقاط',
        'وقت التسجيل'
    ]];

    const sorted = rankingMode
        ? rankList(items).map(x => x.t)
        : items;

    for (const t of sorted) {
        rows.push([
            fmt(t.team_number),
            t.team_name,
            restaurantName(t.restaurant_id),
            Number(t.people_count),
            membersOf(t).join('، '),
            Number(t.points),
            t.created_at || ''
        ]);
    }

    const ws = XLSX.utils.aoa_to_sheet(rows);

    ws['!cols'] = [
        { wch: 14 },
        { wch: 25 },
        { wch: 24 },
        { wch: 14 },
        { wch: 48 },
        { wch: 12 },
        { wch: 27 }
    ];

    const book = XLSX.utils.book_new();

    XLSX.utils.book_append_sheet(book, ws, 'الفرق');

    book.Workbook = {
        Views: [{ RTL: true }]
    };

    XLSX.writeFile(
        book,
        'TeamQR-' + new Date().toISOString().slice(0, 10) + '.xlsx'
    );
}

// ========================================
// تحميل QR
// ========================================

function downloadQR(r) {
    const raw = $('qr')?.querySelector('canvas');

    const img = $('qr')?.querySelector('img');

    if (!raw && !img) {
        throw Error('لم يتم إنشاء الرمز');
    }

    const canvas = document.createElement('canvas');

    canvas.width = canvas.height = 288;

    const ctx = canvas.getContext('2d');

    ctx.fillStyle = 'white';

    ctx.fillRect(0, 0, 288, 288);

    ctx.drawImage(raw || img, 24, 24, 240, 240);

    const a = document.createElement('a');

    a.href = canvas.toDataURL('image/png');

    a.download = 'TeamQR-' + r.id + '.png';

    a.click();
}

// ========================================
// أحداث البحث والتصفية
// ========================================

$('content').addEventListener('input', e => {

    if (e.target.id === 'search') {
        query = e.target.value;
        renderList();
    }

    if (e.target.id === 'step') {

        const v = Number(e.target.value);

        if (
            Number.isInteger(v) &&
            v >= 1 &&
            v <= 1000000
        ) {
            step = v;
        }
    }
});

$('content').addEventListener('change', e => {

    if (e.target.id === 'quizTeam') {
        questionTeam = e.target.value;
        render();
        return;
    }

    if (e.target.id === 'filter') {

        filter = e.target.value;

        renderList();
    }

});

// ========================================
// جميع إجراءات لوحة الأدمن
// ========================================

$('content').addEventListener('click', async e => {

    const b = e.target.closest('[data-action]');

    if (!b || !authorized) return;

    const { action, id } = b.dataset;

    const r = restaurant(id);

    const t = teams.find(t => String(t.id) === id);

    if (b.disabled) return;

    b.disabled = true;

    try {

        switch (action) {
            case 'bingo-roll':
                bingoDraw(); render(); break;
            case 'bingo-reset':
                if (confirm('بدء جولة جديدة ومسح الأرقام المسحوبة؟')) { bingoDrawn = []; render(); }
                break;
            case 'bingo-display':
                bingoDisplay = !bingoDisplay; render(); break;
            case 'bingo-cards':
                bingoCards = Array.from({length:4},()=>bingoMakeCard()); render(); break;
            case 'bingo-print':
                if (bingoCards.length) {
                    document.body.classList.add('bingo-printing');
                    try { window.print(); } finally { document.body.classList.remove('bingo-printing'); }
                }
                break;
            case 'quiz-start':
                startQuizClock();
                break;
            case 'quiz-add':
            case 'quiz-edit':
                if (!questionBusy && (action === 'quiz-add' || !questionDeadlines.has(questionIndex))) quizQuestionForm(action === 'quiz-edit');
                break;
            case 'quiz-reveal':
                answerVisible = !answerVisible; render(); break;
            case 'quiz-prev':
            case 'quiz-next':
                if (!questionBusy) {
                    questionIndex = Math.max(0, Math.min(questionBank.length-1, questionIndex+(action==='quiz-next'?1:-1)));
                    answerVisible = false; questionTeam = ''; render();
                }
                break;
            case 'quiz-reset':
                if (!questionBusy && confirm('بدء جولة جديدة؟ النقاط السابقة ستبقى محفوظة ولن تُصفّر.')) {
                    questionAwards.clear(); questionDeadlines.clear(); questionIndex=0; questionTeam=''; answerVisible=false; render();
                }
                break;
            case 'quiz-wrong':
                if (quizState().running) {
                    questionTeam=''; render(); toast('إجابة خاطئة: لم تُضف أي نقاط.');
                }
                break;
            case 'quiz-correct': {
                if (!quizState().running) break;
                const team = teams.find(t=>String(t.id)===questionTeam);
                const q = questionBank[questionIndex];
                if (!team || !q) throw Error('اختر الفريق أولاً.');
                const remaining = quizRemaining();
                const earned = quizAvailablePoints(q.points, remaining);
                if (!earned) { updateQuizClock(); break; }
                if (Number(team.points)+earned>1000000) throw Error('المنح يتجاوز الحد الأقصى للنقاط.');
                const currentIndex=questionIndex, currentEpoch=epoch;
                questionBusy=true; quizPendingPoints=earned; render();
                try {
                    await pointChange(String(team.id), earned, 'delta');
                    if (authorized && epoch===currentEpoch) {
                        questionAwards.set(currentIndex,{name:team.team_name,points:earned});
                        await refresh(true);
                        if (authorized && epoch===currentEpoch) toast('تم منح الفريق '+earned+' نقطة');
                    }
                } finally {
                    questionBusy=false; quizPendingPoints=null;
                    if (authorized && route().page==='games') render();
                }
                break;
            }


            case 'go':

                go(id);

                break;

            case 'open-restaurant':

                go('restaurant', id);

                break;

            // إضافة أو تعديل مطعم

            case 'add':
            case 'edit':

                formModal(
                    action === 'add'
                        ? 'إضافة مطعم'
                        : 'تعديل المطعم',

                    'اسم المطعم',

                    r?.name || '',

                    async v => {

                        const name = v.trim();

                        if (!name) {
                            throw Error('اسم المطعم مطلوب');
                        }

                        await result(
                            action === 'add'

                                ? db.from('restaurants')
                                    .insert({ name })

                                : db.from('restaurants')
                                    .update({ name })
                                    .eq('id', id)
                                    .select('id')
                                    .single()
                        );
                    }
                );

                break;

            // إيقاف وفتح التسجيل

            case 'toggle':

                if (r) {
                    await mutate(

                        db.from('restaurants')
                            .update({ active: !r.active })
                            .eq('id', id)
                            .select('id')
                            .single(),

                        r.active
                            ? 'تم إيقاف التسجيل'
                            : 'تم فتح التسجيل'
                    );
                }

                break;

            // حذف المطعم

            case 'delete':

                if (r) {

                    if (
                        teams.some(
                            t => t.restaurant_id === id
                        )
                    ) {
                        throw Error(
                            'المطعم يحتوي فرقاً. أوقف التسجيل بدلاً من الحذف.'
                        );
                    }

                    if (
                        confirm(
                            'حذف المطعم «' + r.name + '» نهائياً؟'
                        )
                    ) {
                        await mutate(
                            db.rpc('teamqr_delete_restaurant', {
                                p_id: id
                            }),
                            'تم حذف المطعم'
                        );

                        go('restaurants');
                    }
                }

                break;

            // نسخ رابط التسجيل

            case 'copy':

                try {
                    await navigator.clipboard.writeText(
                        qrLink(r)
                    );

                    toast('تم نسخ الرابط');

                } catch {

                    modal(
                        'رابط التسجيل',
                        `
                            <input
                                readonly
                                value="${esc(qrLink(r))}"
                                dir="ltr"
                                onclick="this.select()"
                            >
                        `
                    );
                }

                break;

            // تحميل QR

            case 'download-qr':

                downloadQR(r);

                break;

            // طباعة QR

            case 'print':

                window.print();

                break;

            // معلومات الفريق

            case 'details':

                if (t) showDetails(t);

                break;

            // ========================================
            // الميزة الجديدة: حذف الفريق
            // ========================================

            case 'delete-team':

                if (
                    t &&
                    confirm(
                        'هل تريد حذف الفريق «' +
                        t.team_name +
                        '» (رقم ' +
                        fmt(t.team_number) +
                        ') نهائياً؟ ستُحذف بيانات الأفراد والنقاط ولا يمكن التراجع.'
                    )
                ) {

                    await mutate(

                        db.from('teams')
                            .delete()
                            .eq('id', id)
                            .select('id')
                            .single(),

                        'تم حذف الفريق بنجاح'

                    );
                }

                break;

            // زيادة أو نقصان النقاط

            case 'delta': {

                const current = Number(
                    $('step')?.value
                );

                if (
                    !Number.isInteger(current) ||
                    current < 1 ||
                    current > 1000000
                ) {
                    throw Error(
                        'أدخل قيمة صحيحة من 1 إلى 1000000'
                    );
                }

                await pointChange(
                    id,
                    current * Number(b.dataset.sign),
                    'delta'
                );

                await refresh(true);

                toast('تم تحديث النقاط');

                break;
            }

            // تعيين النقاط

            case 'set-points':

                if (t) {

                    formModal(
                        'تعيين نقاط الفريق',

                        'مجموع النقاط',

                        t.points,

                        v => pointChange(
                            id,
                            Number(v),
                            'set'
                        ),

                        { number: true }
                    );
                }

                break;

            // تصدير الفرق

            case 'export':

                exportExcel(
                    filtered(),
                    route().page === 'ranking'
                );

                break;

            // تصدير فرق مطعم معين

            case 'export-restaurant':

                exportExcel(
                    teams.filter(
                        t => t.restaurant_id === id
                    )
                );

                break;
        }

    } catch (e) {

        toast(errorText(e), true);

    } finally {

        b.disabled = false;

    }

});

// ========================================
// القائمة الجانبية
// ========================================

$('nav').addEventListener('click', e => {

    const b = e.target.closest('[data-nav]');

    if (b) {

        query = '';
        filter = '';

        go(b.dataset.nav);

        $('sidebar').classList.remove('open');
    }
});

$('menu').onclick = () => {
    $('sidebar').classList.toggle('open');
};

$('content').addEventListener('click', () => {
    $('sidebar').classList.remove('open');
});

$('refresh').onclick = () => refresh(true);

$('closeModal').onclick = closeModal;

$('modal').addEventListener('close', () => {
    $('modalBody').replaceChildren();
});

window.addEventListener('hashchange', render);

// ========================================
// تسجيل الدخول والخروج
// ========================================

function clearAdmin() {

    authorized = false;
    bingoDrawn = []; bingoCards = []; bingoDisplay = false;
    questionBank = sampleQuestions.map(q => ({...q}));
    questionAwards.clear();
    questionDeadlines.clear();
    clearInterval(quizTimerHandle); quizTimerHandle = null; quizPendingPoints = null;
    questionIndex = 0; questionTeam = ''; answerVisible = false;

    epoch++;

    clearInterval(timer);

    restaurants = [];
    teams = [];
    lastData = '';
    query = '';
    filter = '';

    $('content').replaceChildren();

    $('sidebar').classList.remove('open');

    closeModal();
}

async function logout() {

    clearAdmin();

    show('login');

    $('password').value = '';

    try {

        await result(db.auth.signOut());

    } catch (e) {

        $('loginError').textContent = errorText(e);

    }
}

$('logout').onclick = logout;

async function enter(session) {

    const ok = await result(
        db.rpc('is_admin')
    );

    if (ok !== true) {

        await result(db.auth.signOut());

        throw Error(
            'هذا الحساب ليس ضمن admin_users.'
        );
    }

    authorized = true;

    epoch++;

    $('accountEmail').textContent =
        session.user.email || '';

    show('admin');

    render();

    await refresh(true);

    clearInterval(timer);

    timer = setInterval(() => {

        if (!document.hidden) {
            void refresh();
        }

    }, 8000);
}

$('loginForm').onsubmit = async e => {

    e.preventDefault();

    $('loginError').textContent = '';

    const b = e.target.querySelector('button');

    b.disabled = true;

    try {

        const data = await result(
            db.auth.signInWithPassword({

                email: $('email').value.trim(),

                password: $('password').value

            })
        );

        await enter(data.session);

        $('password').value = '';

    } catch (e) {

        clearAdmin();

        show('login');

        $('loginError').textContent = errorText(e);

    } finally {

        b.disabled = false;

    }
};

// ========================================
// صفحة تسجيل المشاركين
// ========================================

function namesInput() {

    return $('members').value
        .split(/\r?\n/)
        .map(v => v.trim())
        .filter(Boolean);
}

function countMembers() {

    $('memberCount').textContent =
        `الأسماء المدخلة: ${namesInput().length} من ${$('people').value || 0}`;
}

$('members').oninput = countMembers;

$('people').oninput = countMembers;

// حفظ التسجيل حسب المتصفح والمطعم. لا نخزن أسماء المشاركين محلياً.
const receiptStorageKey = 'teamqr:receipt:v1:' + (token || '').toLowerCase();
let publicWorking = false;

function browserReceipt(create = false) {
    let key = localStorage.getItem(receiptStorageKey);
    if (key && !uuid.test(key)) key = null;
    if (!key && create) {
        key = crypto.randomUUID();
        localStorage.setItem(receiptStorageKey, key);
        if (localStorage.getItem(receiptStorageKey) !== key) {
            throw Error('تعذر حفظ التسجيل في هذا المتصفح.');
        }
    }
    return key;
}

function showSavedTeam(number) {
    $('teamCode').textContent = fmt(number);
    $('registerForm').hidden = true;
    $('registerSuccess').hidden = false;
    $('anotherTeam').hidden = true;
    $('publicStatus').textContent = 'تسجيلك محفوظ. احتفظ برقم فريقك حتى يحذفه الأدمن.';
}

async function publicPage() {
    if (publicWorking) return;
    publicWorking = true;
    show('participant');
    $('anotherTeam').hidden = true;
    try {
        if (!uuid.test(token || '')) throw Error('رمز QR غير صالح.');
        const rows = await result(db.rpc('teamqr_lookup', {p_qr_token: token}));
        const r = rows?.[0];
        if (!r) throw Error('لم يتم العثور على المطعم.');
        $('publicName').textContent = r.name;
        const receipt = browserReceipt();
        const number = receipt ? await result(db.rpc('teamqr_receipt_number', {
            p_qr_token: token, p_receipt: receipt
        })) : null;
        if (number !== null && number !== undefined) {
            showSavedTeam(number);
            return;
        }
        $('registerSuccess').hidden = true;
        $('teamCode').textContent = '';
        $('publicStatus').textContent = r.active
            ? 'أدخل معلومات فريقك للتسجيل.'
            : 'التسجيل متوقف في هذا المطعم.';
        $('registerForm').hidden = !r.active;
        countMembers();
    } catch (e) {
        // خطأ اتصال ليس دليلاً على حذف الفريق. لا نمسح مفتاح التسجيل.
        $('publicStatus').textContent = errorText(e) + ' — ستتم إعادة المحاولة.';
        $('registerForm').hidden = true;
        $('registerSuccess').hidden = true;
    } finally {
        publicWorking = false;
    }
}

$('registerForm').onsubmit = async e => {
    e.preventDefault();
    if (publicWorking) return;
    publicWorking = true;
    const b = e.target.querySelector('button');
    b.disabled = true;
    $('registerError').textContent = '';
    try {
        const n = Number($('people').value);
        const m = namesInput();
        const name = $('teamName').value.trim();
        if (!name || !Number.isInteger(n) || n < 1 || n > 100 || m.length !== n || m.some(v => v.length > 100)) {
            throw Error('أدخل اسم الفريق وتأكد من تطابق عدد الأسماء مع عدد الأفراد.');
        }
        const receipt = browserReceipt(true);
        const number = await result(db.rpc('teamqr_register_remembered', {
            p_qr_token: token, p_receipt: receipt,
            p_team_name: name, p_people_count: n, p_members: m
        }));
        if (number === null || number === undefined) throw Error('تعذر تأكيد التسجيل.');
        showSavedTeam(number);
        e.target.reset();
    } catch (e) {
        $('registerError').textContent = errorText(e);
    } finally {
        b.disabled = false;
        publicWorking = false;
    }
};

$('anotherTeam').onclick = () => { void publicPage(); };

// ========================================
// تشغيل التطبيق والاتصال بقاعدة البيانات
// ========================================

async function start() {

    try {

        if (!window.supabase) {
            throw Error(
                'تعذر تحميل مكتبة Supabase. تحقق من الاتصال بالإنترنت.'
            );
        }

        db = window.supabase.createClient(
            URL_DB,
            PUBLIC_KEY,
            {
                auth: {
                    persistSession: !token,
                    autoRefreshToken: !token,
                    detectSessionInUrl: false
                }
            }
        );

        if (token !== null) {

            await publicPage();
            if (uuid.test(token || '')) {
                setInterval(() => { if (!document.hidden) void publicPage(); }, 5000);
                document.addEventListener('visibilitychange', () => { if (!document.hidden) void publicPage(); });
                window.addEventListener('storage', e => { if (e.key === receiptStorageKey) void publicPage(); });
            }
            return;
        }

        const data = await result(
            db.auth.getSession()
        );

        if (data.session) {

            await enter(data.session);

        } else {

            show('login');

        }

        document.addEventListener(
            'visibilitychange',

            () => {

                if (!document.hidden && authorized) {

                    void refresh();

                }
            }
        );

    } catch (e) {

        clearAdmin();

        show(
            token !== null
                ? 'participant'
                : 'login'
        );

        $(
            token !== null
                ? 'publicStatus'
                : 'loginError'
        ).textContent = errorText(e);
    }
}

start();
