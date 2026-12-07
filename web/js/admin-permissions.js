/**
 * The Permissions tab of the Admin page (web/access.py, GET/POST /api/admin/permissions): choose who
 * (everyone, or one or more accounts) and set each permission — Allow, Deny, or "As for everyone".
 * An account's own setting counts first; admins always have everything. Each change is saved at once.
 */
import { el, toast } from './util.js';

const api = async (method, url, body) => {
  const r = await fetch(url, body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .catch(() => null);
  if (!r) throw new Error('The app could not reach its server.');
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `It did not work (${r.status}).`);
  return d;
};

export function permissionsAdmin() {
  let data = null;
  let scope = 'chosen'; // 'everyone' | 'chosen'
  const picked = new Set();
  const find = el('input', { type: 'search', class: 'input', placeholder: 'Find a name or e-mail', 'aria-label': 'Find an account' });
  const which = el('select', { class: 'select', 'aria-label': 'Which accounts' },
    ...[['all', 'All accounts'], ['own', 'With settings of their own'], ['none', 'Without settings of their own'], ['blocked', 'Blocked']]
      .map(([v, label]) => el('option', { value: v }, label)));
  const people = el('div', { class: 'perm-people' });
  const count = el('span', { class: 'hint', 'aria-live': 'polite' });
  const table = el('div', { class: 'perm-table' });
  const title = el('h3', {});
  const note = el('p', { class: 'hint' });
  const root = el('div', { class: 'perm' }, el('p', { class: 'hint' }, 'Choose who, then Allow or Deny each thing. “As for everyone” takes an account’s own setting away. '
    + 'Admins always have everything. The paid AI services (scripts, AI pictures, AI page layouts) are given as an amount: open the account in the Users tab.'),
  el('div', { class: 'perm-cols' },
    el('section', { class: 'perm-who' }, el('h3', {}, 'Who'),
      el('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Who the permissions are for' },
        ...[['chosen', 'Chosen accounts'], ['everyone', 'Everyone']].map(([k, label]) => el('button', { type: 'button', role: 'radio', dataset: { scope: k },
          'aria-checked': String(k === scope), onclick: () => { scope = k; draw(); } }, label))),
      el('div', { class: 'perm-find' }, find, which),
      el('div', { class: 'give-tools' }, el('button', { class: 'link-btn', type: 'button', dataset: { act: 'all' }, onclick: () => { shown().forEach((u) => picked.add(u.id)); draw(); } }, 'Choose all shown'),
        ' · ', el('button', { class: 'link-btn', type: 'button', dataset: { act: 'clear' }, onclick: () => { picked.clear(); draw(); } }, 'Clear'), count),
      people),
    el('section', { class: 'perm-what' }, title, note, table)));

  const effective = (u, f) => (Object.hasOwn(u.own, f.key) ? u.own[f.key] : f.everyone);
  const shown = () => {
    if (!data) return [];
    const q = find.value.trim().toLowerCase();
    return data.users.filter((u) => (!q || u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q))
      && (which.value === 'all' || (which.value === 'own' && Object.keys(u.own).length) || (which.value === 'none' && !Object.keys(u.own).length)
        || (which.value === 'blocked' && u.blocked)));
  };
  const chosen = () => (data ? data.users.filter((u) => picked.has(u.id)) : []);

  async function change(changes, said) {
    try {
      data = await api('POST', '/api/admin/permissions', { users: scope === 'everyone' ? 'everyone' : [...picked], changes });
      toast(said);
      draw();
    } catch (err) { toast(err.message); }
  }

  function drawPeople() {
    const list = shown();
    for (const id of [...picked]) if (!data.users.some((u) => u.id === id)) picked.delete(id);
    count.textContent = ` ${picked.size} chosen`;
    people.hidden = scope === 'everyone';
    people.replaceChildren(...(list.length ? list.map((u) => {
      const own = Object.keys(u.own).length;
      const box = el('input', { type: 'checkbox', checked: picked.has(u.id), dataset: { user: u.id }, 'aria-label': `Choose ${u.name}` });
      box.addEventListener('change', () => { if (box.checked) picked.add(u.id); else picked.delete(u.id); draw(); });
      return el('label', { class: 'give-row' }, box, el('span', {}, u.name, u.blocked ? el('span', { class: 'badge warn' }, 'Blocked') : null),
        el('span', { class: 'hint' }, u.email), own ? el('span', { class: 'badge', title: 'Settings of its own' }, `${own} own`) : null);
    }) : [el('p', { class: 'hint' }, data.users.length ? 'No account fits.' : 'No accounts yet: people sign up on the website.')]));
  }

  function drawTable() {
    const who = scope === 'everyone' ? [] : chosen();
    const everyone = scope === 'everyone';
    title.textContent = everyone ? 'Permissions for everyone' : who.length === 1 ? `Permissions of ${who[0].name}` : `Permissions of the ${who.length} chosen accounts`;
    note.textContent = everyone
      ? 'For every account that has no setting of its own. An account’s own setting counts first.'
      : who.length ? 'Allow or deny for the chosen accounts, or take their own setting away (“As for everyone”).' : 'Choose one or more accounts on the left.';
    if (!everyone && !who.length) { table.replaceChildren(); return; }
    const bulk = el('div', { class: 'perm-bulk' },
      el('button', { class: 'btn small', type: 'button', dataset: { bulk: 'allow' }, onclick: () => change(Object.fromEntries(data.features.map((f) => [f.key, true])), 'Everything is allowed.') }, 'Allow everything'),
      el('button', { class: 'btn small', type: 'button', dataset: { bulk: 'deny' }, onclick: () => change(Object.fromEntries(data.features.map((f) => [f.key, false])), 'Everything is denied.') }, 'Deny everything'),
      everyone ? null : el('button', { class: 'btn small', type: 'button', dataset: { bulk: 'reset' }, onclick: () => change(Object.fromEntries(data.features.map((f) => [f.key, null])), 'Back to as for everyone.') }, 'All as for everyone'));
    const groups = [...new Set(data.features.map((f) => f.group))];
    table.replaceChildren(bulk, ...groups.flatMap((g) => [el('h4', {}, g), ...data.features.filter((f) => f.group === g).map((f) => {
      let state;
      if (everyone) state = f.everyone ? 'Allowed' : 'Denied';
      else {
        const on = who.filter((u) => effective(u, f)).length, own = who.filter((u) => Object.hasOwn(u.own, f.key)).length;
        const how = on === who.length ? 'Allowed' : on === 0 ? 'Denied' : `Allowed for ${on}, denied for ${who.length - on}`;
        state = `${how}${own === 0 ? ' · as for everyone' : own === who.length ? ' · own setting' : ` · ${own} with own setting`}`;
      }
      const bad = (label, value, said) => el('button', { class: 'btn small', type: 'button', dataset: { set: String(value) },
        onclick: () => change({ [f.key]: value }, said) }, label);
      return el('div', { class: 'perm-row', dataset: { feature: f.key } }, el('b', {}, f.name), el('span', { class: 'hint perm-state' }, state),
        el('span', { class: 'perm-acts' }, bad('Allow', true, `${f.name}: allowed.`), bad('Deny', false, `${f.name}: denied.`),
          everyone ? null : bad('As for everyone', null, `${f.name}: as for everyone.`)));
    })]));
  }

  function draw() {
    if (!data) return;
    root.querySelectorAll('[data-scope]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.scope === scope)));
    drawPeople();
    drawTable();
  }
  find.addEventListener('input', draw);
  which.addEventListener('change', draw);
  api('GET', '/api/admin/permissions').then((d) => { data = d; draw(); }).catch((err) => { root.append(el('p', { class: 'form-msg', role: 'alert' }, err.message)); });
  return root;
}
