import { el } from './util.js';

const endpoint = '/api/admin/processing';
const kinds = { upload: 'Upload', layouts: 'Page layouts', sample: 'Preview', make: 'Build book',
  pages: 'Rebuild pages', pdf: 'Replace PDF', translation: 'Translation', voice: 'Voices' };
const labels = { working: 'Running', waiting: 'Queued', finishing: 'Finishing', paused: 'Paused', pausing: 'Pausing',
  interrupted: 'Needs file', cancelling: 'Cancelling', cancelled: 'Cancelled', partial: 'Unread pages', superseded: 'Superseded', error: 'Needs attention', done: 'Completed' };
const limits = { workers: 'Book workers', books_per_user: 'Books per user', user_mb: 'Storage per user (MB)', pdf_mb: 'PDF or Word (MB)' };
const button = (label, onclick) => el('button', { type: 'button', class: 'btn small', onclick }, label);
const when = (stamp) => stamp ? new Date(stamp * 1000).toLocaleString() : '';
const bytes = (n) => n >= 2 ** 30 ? (n / 2 ** 30).toFixed(1) + ' GB' : n >= 2 ** 20 ? (n / 2 ** 20).toFixed(1) + ' MB' : Math.ceil(n / 1024) + ' KB';
const table = (cols, rows) => el('div', { class: 'table-scroll' }, el('table', { class: 'admin-table' },
  el('thead', {}, el('tr', {}, cols.map((s) => el('th', {}, s)))), el('tbody', {}, rows)));
const filter = (name, choices, onchange) => el('select', { class: 'input', 'aria-label': name, onchange },
  el('option', { value: '' }, name), Object.entries(choices).map(([value, label]) => el('option', { value }, label)));

function eta(job) {
  if (job.state === 'interrupted') return 'Select the same file in Add a book';
  if (job.state === 'waiting') return 'Queue #' + job.position;
  if (job.state !== 'working') return when(job.updated);
  if (!job.seconds) return 'Estimating…';
  const m = Math.ceil(job.seconds / 60);
  return 'About ' + (m >= 60 ? Math.floor(m / 60) + ' h ' : '') + (m % 60) + ' min left';
}

export function processingCenter(api, owner) {
  let snapshot, timer, request = 0;
  const metrics = el('div', { class: 'processing-metrics' });
  const list = el('div');
  const message = el('p', { role: 'status', class: 'hint' }, 'Loading tasks…');
  const settings = el('details', {}, el('summary', {}, 'Processing limits'));
  const audit = el('details', {}, el('summary', {}, 'Recent admin activity'));
  const events = el('div');
  audit.append(events);
  const search = el('input', { class: 'input', type: 'search', placeholder: 'Find a book or user', 'aria-label': 'Find a book or user', oninput: draw });
  const kind = filter('All tasks', kinds, draw);
  const state = filter('All states', labels, draw);
  const view = filter('Current tasks', { history: 'Completed & cancelled', all: 'All recent tasks' }, draw);
  const root = el('section', { class: 'processing-center' },
    el('h3', {}, 'Processing Center'), metrics,
    el('p', { class: 'hint' }, 'Keep the browser open during upload. Once uploaded, queued work continues on the server. Pausing a build takes effect at the next checkpoint.'),
    el('div', { class: 'processing-filters' }, search, kind, state, view, button('Refresh', () => refresh())),
    message, list, owner && settings, owner && audit);

  function actions(job) {
    const { id, task, part, lane, state: mode } = job;
    const choices = [];
    const add = (action, label) => choices.push(button(label, async (e) => {
      if (action === 'cancel' && !window.confirm('Cancel ' + kinds[lane] + ' for “' + job.title + '”? Unfinished file transfers will be discarded.')) return;
      e.currentTarget.disabled = true;
      await refresh({ id, task, part, lane, action });
    }));
    if (mode === 'waiting') add('priority', 'Move to front');
    if (mode === 'paused') add('resume', 'Resume');
    if (mode === 'partial') add('retry', 'Retry unread pages');
    if (mode === 'error' && lane !== 'pdf' && job.latest !== 0) add('retry', 'Retry');
    if (!(mode === 'working' && lane === 'pdf')) {
      if (['waiting', 'working', 'interrupted'].includes(mode)) add('pause', 'Pause');
      if (['waiting', 'working', 'paused', 'interrupted'].includes(mode)) add('cancel', 'Cancel');
    }
    return el('div', { class: 'processing-acts' }, choices);
  }

  function draw() {
    if (!snapshot) return;
    const history = (job) => ['done', 'cancelled', 'superseded'].includes(job.state);
    const q = search.value.trim().toLowerCase();
    const jobs = snapshot.jobs.filter((j) => (!kind.value || j.lane === kind.value)
      && (state.value ? j.state === state.value : view.value === 'all' || history(j) === (view.value === 'history'))
      && [j.title, j.user, j.id, String(j.owner)].some((s) => s.toLowerCase().includes(q)))
      .sort((a, b) => Object.keys(labels).indexOf(a.state) - Object.keys(labels).indexOf(b.state)
        || (a.position || 0) - (b.position || 0) || b.updated - a.updated);
    const rows = jobs.map((j) => {
      const fmt = (n) => j.lane === 'upload' ? bytes(n) : n.toLocaleString();
      return el('tr', { dataset: { task: j.lane, state: j.state } },
        el('td', {}, el('strong', {}, j.title), el('div', { class: 'hint' }, j.user + ' · #' + j.owner + ' · ' + j.visibility)),
        el('td', {}, kinds[j.lane], el('div', { class: 'hint' }, j.stage)),
        el('td', {}, labels[j.state], el('div', { class: 'hint' }, eta(j))),
        el('td', {}, j.total > 0 ? [el('progress', { max: j.total, value: j.done, 'aria-label': j.title }),
          el('div', { class: 'hint' }, fmt(j.done) + ' / ' + fmt(j.total))] : '—'),
        el('td', {}, actions(j)));
    });
    list.replaceChildren(rows.length ? table(['Book and user', 'Task', 'Status', 'Progress', 'Actions'], rows)
      : el('p', { class: 'hint' }, 'No matching tasks.'));
  }

  function showLimits() {
    const form = el('form', { class: 'processing-filters', onsubmit: (e) => {
      e.preventDefault();
      refresh({ action: 'settings', settings: Object.fromEntries(Object.keys(limits).map((k) => [k, Number(form.elements[k].value)])) });
    } });
    for (const [name, label] of Object.entries(limits)) {
      const [min, max] = snapshot.ranges[name];
      form.append(el('label', {}, label, el('input', { class: 'input', type: 'number', min, max, name, required: true, value: snapshot.limits[name] })));
    }
    form.append(el('button', { class: 'btn', type: 'submit' }, 'Save limits'));
    settings.append(el('p', { class: 'hint' }, 'Book workers handle builds and previews. Translation and voice each have one separate worker. File and account limits apply to regular users.'), form);
  }

  async function refresh(change) {
    clearTimeout(timer);
    const serial = ++request;
    try {
      if (change) await api('POST', endpoint, change);
      const data = await api('GET', endpoint);
      if (serial !== request || !root.isConnected) return;
      snapshot = data;
      const { jobs, metrics: m } = data;
      const count = (s) => jobs.filter((j) => j.state === s).length;
      const pct = (n) => n == null ? '—' : n + '%';
      metrics.replaceChildren(...Object.entries({ Running: count('working') + count('finishing'), Queued: count('waiting'),
        Paused: count('paused'), 'Needs attention': count('error') + count('partial') + count('interrupted'), CPU: pct(m.cpu), RAM: pct(m.memory),
        'Free disk': bytes(m.free) + ' / ' + bytes(m.total) }).map(([name, value]) => el('div', {}, name, el('strong', {}, value))));
      if (owner && !settings.querySelector('form')) showLimits();
      if (owner) events.replaceChildren(table(['Time', 'Admin', 'Action', 'Book ID'], data.events.map((e) =>
        el('tr', {}, ...[when(e.stamp), e.name, e.action, e.book].map((s) => el('td', {}, s || '—'))))));
      message.textContent = (change ? 'Updated. ' : '') + 'Last checked ' + new Date().toLocaleTimeString();
      draw();
    } catch (err) {
      message.textContent = err.message;
    } finally {
      if (serial === request && root.isConnected) timer = setTimeout(() => {
        if (root.isConnected) refresh();
      }, 5000);
    }
  }
  refresh();
  return root;
}
