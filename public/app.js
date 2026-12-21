import { icon } from './icons.js';
import { dashboard, initials } from './dashboard.js';

const $ = selector => document.querySelector(selector);
const view = dashboard();
const confirmBox = $('#confirmation');
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('desafio') : null;
let user = null;
let revision = 0;
let refreshing = false;
let pending = false;
let target = null;
let noticeTimer;

function notice(text) {
  clearTimeout(noticeTimer);
  $('#notice').textContent = text;
  $('#notice').hidden = !text;
  noticeTimer = setTimeout(() => { $('#notice').hidden = true; }, 4200);
}

async function request(path, body) {
  const options = { signal: AbortSignal.timeout(15000) };
  if (body) {
    options.method = 'POST';
    options.headers = { 'Content-Type': 'application/json' };
    if (user && path !== 'login') options.headers['X-User-Id'] = String(user.id);
    options.body = JSON.stringify(body);
  }
  let response, value;
  try {
    response = await fetch('/api/' + path, options);
    value = await response.json();
  } catch {
    throw new Error('Não foi possível conectar. Confira sua conexão e tente novamente.');
  }
  if (!response.ok) throw Object.assign(new Error(value.error), { status: response.status });
  return value;
}

function profile(show) {
  $('#profile-menu').hidden = !show;
  $('#profile-button').setAttribute('aria-expanded', show);
}

function reveal(button, visible) {
  const input = document.getElementById(button.getAttribute('aria-controls'));
  input.type = visible ? 'text' : 'password';
  button.setAttribute('aria-label', visible ? 'Ocultar senha' : 'Mostrar senha');
  button.innerHTML = icon(visible ? 'blind' : 'eye');
}

function showAccount(account) {
  revision++;
  refreshing = false;
  user = account;
  target = null;
  notice('');
  profile(false);
  view.reset();
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  for (const form of document.forms) form.reset();
  for (const button of document.querySelectorAll('.reveal')) reveal(button, false);
  for (const error of document.querySelectorAll('.error')) error.textContent = '';
  const inPanel = user && !user.mustChangePassword;
  $('#login').hidden = !!user;
  $('#change').hidden = !user?.mustChangePassword;
  $('#entry').hidden = !!inPanel;
  $('#panel').hidden = !inPanel;
  $('#connection').hidden = true;
  $('#account').value = user?.mustChangePassword ? user.email : '';
  $('#account-name').textContent = user?.mustChangePassword ? user.name : '';
  $('#fullname').textContent = inPanel ? user.name : '';
  $('#address').textContent = inPanel ? user.email : '';
  $('#username').textContent = inPanel ? user.name.split(' ')[0] : '';
  $('#profile-button .avatar').textContent = inPanel ? initials(user.name) : '';
  window.scrollTo(0, 0);
  if (user?.mustChangePassword) $('#change h2').focus({ preventScroll: true });
  if (inPanel) refresh();
}

function expired() {
  showAccount(null);
  $('#login .error').textContent = 'Sua sessão mudou ou expirou. Entre novamente.';
}

async function restore() {
  const current = ++revision;
  try {
    const session = await request('session');
    if (revision === current && (session.user || user)) showAccount(session.user);
  } catch (error) {
    if (current === revision) $('#login .error').textContent = error.message;
  }
}

async function refresh() {
  if (!user || user.mustChangePassword || refreshing) return;
  refreshing = true;
  const current = ++revision;
  try {
    const data = await request('dashboard');
    if (current !== revision) return;
    if (data.userId !== user.id) return expired();
    view.update(data);
    $('#connection').hidden = true;
  } catch (error) {
    if (current !== revision) return;
    if (error.status === 401 || error.status === 403) return expired();
    $('#connection').hidden = false;
  } finally {
    if (current === revision) refreshing = false;
  }
}

async function submit(button, path, body, done, errorBox) {
  if (pending) return;
  const current = ++revision;
  refreshing = false;
  if (errorBox) errorBox.textContent = '';
  pending = true;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    const result = await request(path, body);
    if (current !== revision) return;
    if (path === 'start' || path === 'complaints' || path === 'suggestions/decision') {
      if (result.userId !== user.id) return expired();
      view.update(result);
      $('#connection').hidden = true;
      channel?.postMessage('dashboard');
    } else {
      showAccount(result.user ?? null);
      channel?.postMessage('session');
    }
    done?.(result);
  } catch (error) {
    if (current !== revision) return;
    if (error.status === 401 && path !== 'login') return expired();
    if (error.status === 409) {
      confirmBox.close();
      notice(error.message);
      refresh();
    } else if (errorBox) errorBox.textContent = error.message;
    else notice(error.message);
  } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
    pending = false;
  }
}

$('#login-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  submit(form.querySelector('[type=submit]'), 'login', {
    email: form.elements.email.value.trim(), password: form.elements.password.value
  }, null, form.querySelector('.error'));
});
$('#change-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  const newPassword = form.elements.newPassword.value;
  const error = form.querySelector('.error');
  if (newPassword !== form.elements.confirmation.value) {
    error.textContent = 'As senhas não coincidem. Confira a confirmação.';
    form.elements.confirmation.focus();
    return;
  }
  submit(form.querySelector('[type=submit]'), 'password', { newPassword }, null, error);
});
for (const button of document.querySelectorAll('.reveal')) {
  button.addEventListener('click', () => {
    const input = document.getElementById(button.getAttribute('aria-controls'));
    reveal(button, input.type === 'password');
  });
}
for (const button of document.querySelectorAll('[data-logout]')) {
  button.addEventListener('click', () => submit(button, 'logout', {}));
}
for (const button of document.querySelectorAll('[data-help]')) {
  button.addEventListener('click', () => $('#guide').showModal());
}
for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => {
    const dialog = button.closest('dialog');
    if (!pending || dialog !== confirmBox) dialog.close();
  });
}
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('click', event => {
    if (event.target !== dialog || pending) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
  });
}
$('#profile-button').addEventListener('click', () => profile($('#profile-menu').hidden));
document.addEventListener('click', e => { if (!e.target.closest('.profile')) profile(false); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('#profile-menu').hidden) {
    profile(false);
    $('#profile-button').focus();
  }
});

function ask(member) {
  if (pending || member.startedAt === null) return;
  const mode = view.mode();
  const group = mode === 'group';
  target = { mode, expectedStartedAt: member.startedAt };
  if (group) target.targetId = member.id;
  $('#question').textContent = group ? 'Indicar reclamação?' : 'Registrar reclamação?';
  $('#confirm').textContent = group ? 'Enviar indicação' : 'Registrar reclamação';
  $('#consequence').textContent = group ?
    'A indicação para ' + member.name + ' só vai contar como reclamação depois que a pessoa aceitar.' :
    'Seu relógio e histórico serão recalculados nas duas telas. Só você verá este registro e o motivo.';
  $('#confirmation .error').textContent = '';
  $('#complaint-description').value = '';
  $('#complaint-at').value = '';
  $('#group-visibility').hidden = !group;
  $('#complaint-visibility').value = 'private';
  confirmBox.showModal();
}

$('#clock-button').addEventListener('click', event => {
  if (view.own().startedAt === null) {
    submit(event.currentTarget, 'start', { mode: view.mode() });
  } else {
    ask(view.own());
  }
});
$('#members').addEventListener('click', e => {
  const button = e.target.closest('[data-target]');
  if (button) ask(view.memberById(Number(button.dataset.target)));
});
confirmBox.addEventListener('cancel', event => { if (pending) event.preventDefault(); });
$('#confirm').addEventListener('click', event => {
  const description = $('#complaint-description').value;
  const body = { ...target, description };
  const field = $('#complaint-at');
  if (field.validity.badInput) {
    $('#confirmation .error').textContent = 'Informe uma data e horário válidos.';
    return;
  }
  if (field.value) body.at = new Date(field.value).getTime();
  if (target.mode === 'group') body.visibility = $('#complaint-visibility').value;
  submit(event.currentTarget, 'complaints', body, () => {
    confirmBox.close();
    notice(body.mode === 'group' ? 'Indicação enviada. Aguardando aceite.' :
      'Reclamação registrada. Relógio e histórico atualizados.');
  }, $('#confirmation .error'));
});

$('#suggestion-list').addEventListener('click', event => {
  const button = event.target.closest('[data-suggestion]');
  if (!button) return;
  const { suggestion, decision } = button.dataset;
  submit(button, 'suggestions/decision', { id: Number(suggestion), decision }, () => {
    notice(decision === 'accept' ? 'Indicação aceita. Relógio e histórico atualizados.' : 'Indicação recusada.');
    const next = $('#suggestion-list button') ?? document.querySelector('nav button[aria-pressed="true"]');
    next.focus();
  });
});

$('#retry').addEventListener('click', () => { if (!pending) refresh(); });
channel?.addEventListener('message', event => {
  if (event.data === 'session') {
    showAccount(null);
    restore();
  } else if (!pending) refresh();
});
window.addEventListener('pageshow', event => {
  if (event.persisted) {
    showAccount(null);
    restore();
  }
});
document.addEventListener('visibilitychange', () => { if (!document.hidden && !pending) refresh(); });
setInterval(() => { if (!document.hidden && !pending) refresh(); }, 8000);
restore();
