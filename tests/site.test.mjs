import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { createHash } from 'node:crypto';

const read = (path) => readFileSync(path, 'utf8');
const app = read('site/app.js'),
  survey = read('site/survey.js');
const sql = read('setup.sql');
function fragment(code, a, b) {
  const start = code.indexOf(a),
    end = code.indexOf(b, start + 1);
  assert.ok(start >= 0 && end > start, a);
  return code.slice(start, end);
}
test('All browser scripts parse', () => {
  for (const file of readdirSync('site', { recursive: true }).filter((f) => f.endsWith('.js')))
    execFileSync(process.execPath, ['--check', 'site/' + file]);
});
for (const page of ['index', 'quiz', 'survey']) {
  test(page + ' has unique IDs, local resources and configuration', () => {
    const html = read('site/' + page + '.html');
    const ids = Array.from(html.matchAll(/\sid="([^"]+)"/g), (m) => m[1]);
    assert.equal(new Set(ids).size, ids.length);
    assert.match(html, /lang="ar" dir="rtl"/);
    const files = Array.from(html.matchAll(/(?:src|href)="([^"#]+)(?:#[^"]*)?"/g), (m) => m[1]);
    for (const f of files) assert.ok(existsSync('site/' + f), f);
    assert.ok(
      files.indexOf('config.js') >= 0 &&
        files.indexOf('config.js') < files.indexOf(page === 'index' ? 'app.js' : page + '.js'),
    );
  });
}
test('Server calls have corresponding public functions', () => {
  const source = app + survey + read('site/quiz.js') + read('site/quiz-host.js');
  const names = new Set(Array.from(source.matchAll(/'(teamqr_[a-z0-9_]+|is_admin)'/g), (m) => m[1]));
  assert.ok(names.size >= 10);
  for (const name of names) assert.ok(sql.includes('function public.' + name + '('), name);
  assert.equal((sql.match(/^commit;/gim) || []).length, 1);
  assert.equal((sql.match(/^begin;/gim) || []).length, 1);
});
test('Third-party browser assets match pinned checksums', () => {
  const sums = JSON.parse(read('tools/vendor-sha256.json'));
  for (const [file, sum] of Object.entries(sums)) {
    assert.equal(
      createHash('sha256')
        .update(readFileSync('site/vendor/' + file))
        .digest('hex'),
      sum,
    );
  }
});
test('Competition ranking preserves ties and input order', () => {
  const rank = runInNewContext(fragment(app, 'function rankList(', 'function ranking(') + '\nrankList');
  const rows = [
    { team_number: 4, points: 4 },
    { team_number: 3, points: 9 },
    { team_number: 2, points: 9 },
  ];
  const result = rank(rows);
  assert.deepEqual(
    Array.from(result, (r) => r.rank),
    [1, 1, 3],
  );
  assert.deepEqual(
    Array.from(result, (r) => r.t.team_number),
    [2, 3, 4],
  );
  assert.equal(rows[0].team_number, 4);
});
test('Manual countdown scoring stays within the permitted range', () => {
  const score = runInNewContext(
    fragment(app, 'const QUIZ_DURATION_MS', 'function quizState(') + '\nquizAvailablePoints',
  );
  assert.deepEqual(
    [31000, 30000, 20000, 100, 0, -1].map((ms) => score(30, ms)),
    [30, 30, 20, 1, 0, 0],
  );
});
test('Recreational cards and number calling', () => {
  const game = runInNewContext(
    fragment(app, 'const BINGO_LETTERS', 'function bingoPage(') + '\n({bingoDraw,bingoMakeCard})',
  );
  const values = Array.from({ length: 75 }, game.bingoDraw);
  assert.equal(new Set(values).size, 75);
  assert.equal(game.bingoDraw(), null);
  assert.ok(values.every((n) => n >= 1 && n <= 75));
  const cols = game.bingoMakeCard();
  assert.equal(cols[2][2], null);
  assert.equal(new Set(cols.flat()).size, 25);
  assert.ok(cols.every((c, i) => c.every((n) => n === null || (n > 15 * i && n <= 15 * (i + 1)))));
});
test('Audience challenge requires two different teams of matching size', () => {
  const choose = runInNewContext(
    fragment(survey, 'function chooseEqualPair(', 'function teamCaption(') + '\nchooseEqualPair',
  );
  const teams = [
    { id: 1, people_count: 3 },
    { id: 2, people_count: 1 },
    { id: 3, people_count: 3 },
  ];
  assert.equal(choose(teams.slice(0, 2)), null);
  assert.equal(choose([teams[0], teams[0]]), null);
  assert.deepEqual(
    Array.from(
      choose(teams, () => 0),
      (t) => t.id,
    ),
    [1, 3],
  );
});
test('Arabic digits and paginated data when the server caps pages', async () => {
  const env = { window: {} };
  runInNewContext(read('site/config.js'), env);
  const tools = env.window.teamQR;
  assert.equal(tools.digits('٠١٢٣٤٥٦٧٨٩ ۱۲۳'), '0123456789 123');
  const src = Array.from({ length: 1301 }, (_, id) => ({ id }));
  const db = {
    from() {
      return this;
    },
    select() {
      return this;
    },
    order() {
      return this;
    },
    range(first, last) {
      return { data: src.slice(first, Math.min(first + 240, last + 1)) };
    },
  };
  const list = await tools.rows(db, 'teams', 'id', 'id');
  assert.equal(list.length, src.length);
  assert.equal(list.at(-1).id, 1300);
});
