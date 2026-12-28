/**
 * The API part of the Admin page (web/services.py): only the owner of the website sees it. Every
 * online service the app uses, whether its key is saved (its last 4 characters, never the key),
 * its model, a Test button, and the free services' state. A key is typed into a password box and
 * saved; '' takes it out. The e-mail account of "Forgot password?" (mailer.py): server, port,
 * address, password and the sender's name, with a test e-mail to the owner.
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
const when = (t) => (t ? new Date(t * 1000).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const GROUPS = { scripts: 'Scripts of audio and video (ElevenLabs)', openai: 'Pictures and page layouts (OpenAI)', backup: 'Paid backups of the free services' };

export function servicesAdmin() {
  const box = el('section', { class: 'services-admin' }, el('p', { class: 'hint' }, 'Loading…'));
  let d;
  const load = async () => {
    try { d = await api('GET', '/api/admin/services'); } catch (err) { box.replaceChildren(el('p', { class: 'form-msg' }, err.message)); return; }
    draw();
  };
  const state = (s) => (!s ? el('span', { class: 'hint' }, 'Not tried yet')
    : el('span', { class: `badge ${s.ok ? 'public' : 'warn'}`, title: s.said }, `${s.ok ? 'Working' : 'Not working'} · ${when(s.at)}`));

  function row(s) {
    const key = el('input', { type: 'password', class: 'input', autocomplete: 'new-password', placeholder: s.saved ? `Saved (…${s.hint}); type a new one to change it` : 'Paste the key',
      'aria-label': `${s.name}: key` });
    const model = 'model' in s ? el('input', { type: 'text', class: 'input', value: s.model, maxlength: 100, 'aria-label': `${s.name}: model` }) : null;
    const region = 'region' in s ? el('input', { type: 'text', class: 'input', value: s.region, maxlength: 40, 'aria-label': 'Azure region', placeholder: 'eastasia' }) : null;
    const said = el('p', { class: 'hint service-said', 'aria-live': 'polite' });
    const save = el('button', { class: 'btn small primary', type: 'button', dataset: { save: s.key } }, 'Save');
    save.addEventListener('click', async () => {
      const body = {};
      if (key.value.trim()) body[s.key] = key.value.trim();
      if (model && model.value.trim() !== s.model) body[{ speechKey: 'speechModel', imageKey: 'imageModel', layoutKey: 'layoutModel' }[s.key]] = model.value.trim();
      if (region && region.value.trim() !== s.region) body.azureSpeechRegion = region.value.trim();
      if (!Object.keys(body).length) { said.textContent = 'Nothing to save.'; return; }
      try { d = await api('PUT', '/api/admin/services', body); } catch (err) { said.textContent = err.message; return; }
      toast('Saved. The key is kept on the server only.');
      draw();
    });
    const test = el('button', { class: 'btn small', type: 'button', dataset: { test: s.key } }, 'Test');
    test.addEventListener('click', async () => {
      test.disabled = true;
      said.textContent = 'Trying…';
      try {
        const r = await api('POST', `/api/admin/services/${s.key}/test`);
        said.textContent = r.said;
        said.classList.toggle('err', !r.ok);
      } catch (err) { said.textContent = err.message; }
      test.disabled = false;
      load();
    });
    const remove = s.saved ? el('button', { class: 'link-btn', type: 'button', onclick: async () => {
      if (!confirm(`Take the key of ${s.name} out?`)) return;
      try { d = await api('PUT', '/api/admin/services', { [s.key]: '' }); } catch (err) { toast(err.message); return; }
      draw();
    } }, 'Take the key out') : null;
    return el('div', { class: 'service', dataset: { service: s.key } },
      el('div', { class: 'service-head' }, el('b', {}, s.name),
        el('span', { class: `badge ${s.saved ? 'public' : ''}` }, s.saved ? `Key saved …${s.hint}` : s.usesImageKey ? 'Uses the pictures key' : 'No key'),
        s.saved ? state(s.state) : null),
      el('p', { class: 'hint' }, s.note),
      el('div', { class: 'service-fields' }, key, model ? el('label', { class: 'field' }, el('span', {}, 'Model'), model) : null,
        region ? el('label', { class: 'field' }, el('span', {}, 'Region'), region) : null),
      el('div', { class: 'form-buttons user-acts' }, save, s.saved || s.usesImageKey ? test : null, remove), said);
  }

  function mailSetting() {
    const m = d.mail || {};
    const input = (attrs) => el('input', { class: 'input', autocomplete: 'off', spellcheck: 'false', ...attrs });
    const host = input({ type: 'text', value: m.host || '', placeholder: 'smtp.gmail.com', 'aria-label': 'E-mail server' });
    const port = input({ type: 'number', value: String(m.port || 465), min: 1, max: 65535, 'aria-label': 'Port' });
    const user = input({ type: 'email', value: m.user || '', placeholder: 'books@example.com', 'aria-label': 'E-mail address' });
    const pass = input({ type: 'password', autocomplete: 'new-password', 'aria-label': 'E-mail password',
      placeholder: m.saved ? `Saved (…${m.hint}); type a new one to change it` : 'Its password (Gmail: an App password)' });
    const name = input({ type: 'text', value: m.name || 'Lingua Books', maxlength: 60, 'aria-label': 'Sender’s name' });
    const said = el('p', { class: 'hint service-said', 'aria-live': 'polite' });
    const field = (label, box) => el('label', { class: 'field' }, el('span', {}, label), box);
    const save = el('button', { class: 'btn small primary', type: 'button', dataset: { save: 'mail' } }, 'Save e-mail');
    save.addEventListener('click', async () => {
      const body = { mailHost: host.value.trim(), mailPort: port.value.trim(), mailUser: user.value.trim(), mailName: name.value.trim() };
      if (pass.value.trim()) body.mailPassword = pass.value.trim();
      save.disabled = true;
      try { d = await api('PUT', '/api/admin/services', body); } catch (err) { said.textContent = err.message; save.disabled = false; return; }
      toast('E-mail saved. The password is kept on the server only.');
      draw();
    });
    const test = el('button', { class: 'btn small', type: 'button', dataset: { test: 'mail' },
      title: 'Send an e-mail to your own address now.' }, 'Send a test e-mail');
    test.addEventListener('click', async () => {
      test.disabled = true;
      said.textContent = 'Sending…';
      try {
        const r = await api('POST', '/api/admin/services/mail/test');
        said.textContent = r.said;
        said.classList.toggle('err', !r.ok);
      } catch (err) { said.textContent = err.message; }
      test.disabled = false;
    });
    const remove = m.saved ? el('button', { class: 'link-btn', type: 'button', onclick: async () => {
      if (!confirm('Take the e-mail account out? “Forgot password?” will then say to ask the admin.')) return;
      try { d = await api('PUT', '/api/admin/services', { mailHost: '', mailPort: '', mailUser: '', mailPassword: '', mailName: '' }); } catch (err) { toast(err.message); return; }
      draw();
    } }, 'Take the e-mail account out') : null;
    return el('div', { class: 'service-group mail-setting', dataset: { service: 'mail' } },
      el('h3', {}, 'E-mail (for “Forgot password?”)'),
      el('div', { class: 'service-head' }, el('b', {}, 'The account the website sends e-mails from'),
        el('span', { class: `badge ${m.ready ? 'public' : ''}` }, m.ready ? 'Ready' : 'Not set'), m.ready ? state(m.state) : null),
      el('p', { class: 'hint' }, 'When someone forgets their password, the website e-mails them a code. '
        + 'Gmail: server smtp.gmail.com, port 465, your Gmail address and an App password (Google account → Security → 2-Step Verification → App passwords). '
        + 'A Hostinger mailbox: smtp.hostinger.com, port 465, the mailbox address and its password.'),
      el('div', { class: 'service-fields' }, field('Server', host), field('Port', port), field('E-mail address', user),
        field('Password', pass), field('Sender’s name', name)),
      el('div', { class: 'form-buttons user-acts' }, save, m.ready ? test : null, remove), said);
  }

  function draw() {
    const groups = Object.entries(GROUPS).map(([g, title]) => el('div', { class: 'service-group' }, el('h3', {}, title),
      ...d.services.filter((s) => s.group === g).map(row)));
    const free = d.free.map((f) => {
      const said = el('span', { class: 'hint service-said' });
      const test = el('button', { class: 'btn small', type: 'button', dataset: { test: f.key }, onclick: async () => {
        test.disabled = true;
        said.textContent = 'Trying…';
        try { const r = await api('POST', `/api/admin/services/${f.key}/test`); said.textContent = r.said; } catch (err) { said.textContent = err.message; }
        test.disabled = false;
        load();
      } }, 'Test');
      return el('div', { class: 'service free', dataset: { service: f.key } }, el('div', { class: 'service-head' }, el('b', {}, f.name), state(f.state), test), said);
    });
    const googleId = el('input', { type: 'text', class: 'input', autocomplete: 'off', spellcheck: 'false',
      value: d.google?.clientId || '', placeholder: '123456789-example.apps.googleusercontent.com',
      'aria-label': 'Google OAuth Web client ID' });
    const googleMsg = el('p', { class: 'hint service-said', 'aria-live': 'polite' });
    const googleSave = el('button', { class: 'btn small primary', type: 'button' }, 'Save Google sign-in');
    googleSave.addEventListener('click', async () => {
      googleSave.disabled = true;
      try {
        d = await api('PUT', '/api/admin/services', { googleClientId: googleId.value.trim() });
        googleMsg.textContent = d.google?.enabled ? 'Google sign-in is ready. It may take a moment for the change to appear.' : 'Google sign-in is turned off.';
        toast('Google sign-in setting saved.');
      } catch (err) { googleMsg.textContent = err.message; }
      googleSave.disabled = false;
    });
    const google = el('div', { class: 'service-group google-signin-setting' },
      el('h3', {}, 'Google sign-in'),
      el('p', { class: 'hint' }, 'Optional. Create an OAuth client with type Web application in Google Cloud Console. Add your site origin (for example, https://dolinguabooks.com) under Authorized JavaScript origins, then paste the client ID here. No Google client secret is needed.'),
      el('div', { class: 'service-fields' }, googleId),
      el('div', { class: 'form-buttons user-acts' }, googleSave), googleMsg);
    box.replaceChildren(
      el('p', { class: 'hint' }, 'Only you see this page. Keys are kept on the server (web/server-config.json), never shown again, and never sent to anyone’s browser.'),
      google,
      mailSetting(),
      ...groups,
      el('div', { class: 'service-group' }, el('h3', {}, 'Free services (no key)'),
        el('p', { class: 'hint' }, 'When one of these fails, its paid backup above is used, if its key is saved.'), ...free));
  }

  load();
  return box;
}
