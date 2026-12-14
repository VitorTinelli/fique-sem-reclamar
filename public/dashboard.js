import { icon } from './icons.js';

const $ = selector => document.querySelector(selector);
const day = 86_400_000;
const dates = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

export function initials(name) {
  const words = name.split(' ');
  return words[0][0] + words.at(-1)[0];
}

function time(ms) {
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, '0')).join(':');
}

function remaining(ms) {
  const minutes = Math.ceil((day - ms) / 60000);
  const hours = Math.floor(minutes / 60);
  if (minutes === 1) return 'Menos de 1 min para a meta';
  if (minutes === 60) return 'Falta 1 h para a meta';
  return `Faltam ${hours ? hours + ' h' : ''}${minutes % 60 ? ' ' + minutes % 60 + ' min' : ''} para a meta`;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function medal() {
  const span = element('span', 'medal');
  span.innerHTML = icon('trophy');
  span.title = 'Meta de 24 horas alcançada';
  span.setAttribute('role', 'img');
  span.setAttribute('aria-label', span.title);
  return span;
}

function renderMembers(members, userId) {
  const sorted = [...members].sort((a, b) => {
    if (a.id === userId) return -1;
    if (b.id === userId) return 1;
    return (a.startedAt ?? Infinity) - (b.startedAt ?? Infinity) || a.name.localeCompare(b.name, 'pt-BR');
  });
  const rows = sorted.map(member => {
    const self = member.id === userId;
    const li = element('li', self ? 'member self' : 'member');
    const info = element('div');
    const name = element('strong', '', member.name);
    if (self) name.append(element('small', '', ' (você)'));
    const status = element('div', 'status');
    info.append(name, status);
    li.append(element('span', 'avatar', initials(member.name)), info);
    if (member.startedAt === null) {
      status.textContent = 'Ainda não começou';
    } else {
      const timer = element('time');
      timer.dataset.start = member.startedAt;
      const badge = medal();
      badge.hidden = true;
      status.append(timer, badge);
      const btn = element('button', 'record');
      btn.innerHTML = icon('plus') + 'Indicar';
      btn.dataset.target = member.id;
      btn.setAttribute('aria-label', 'Indicar reclamação para ' + member.name);
      li.append(btn);
    }
    return li;
  });
  $('#members').replaceChildren(...rows);
}

function renderSuggestions(suggestions) {
  $('#suggestions').hidden = suggestions.length === 0;
  const rows = suggestions.map(item => {
    const row = element('li', 'suggestion');
    const date = element('time', '', dates.format(item.at));
    date.dateTime = new Date(item.at).toISOString();
    row.append(element('strong', '', 'Indicação de ' + item.author), date);
    row.append(element('small', '', item.visibility === 'public'
      ? 'Ao aceitar, o motivo ficará visível para o grupo.'
      : 'Ao aceitar, o motivo ficará visível para você e para quem indicou.'));
    if (item.description) row.append(element('p', 'event-description', item.description));
    const actions = element('div', 'suggestion-actions');
    for (const [decision, label, style] of [['accept', 'Aceitar e reiniciar', 'primary'], ['reject', 'Recusar', 'secondary']]) {
      const button = element('button', style, label);
      button.dataset.suggestion = item.id;
      button.dataset.decision = decision;
      actions.append(button);
    }
    row.append(actions);
    return row;
  });
  $('#suggestion-list').replaceChildren(...rows);
}

function renderHistory(container, history, members, userId, size) {
  const group = !!members;
  const who = id => id === userId ? 'Você' : members.find(m => m.id === id).name;
  if (history.length === 0) {
    const empty = element('div', 'empty');
    empty.innerHTML = icon('history');
    empty.append(element('strong', '', 'Nenhuma reclamação registrada'),
      element('p', '', group ? 'As reclamações do grupo vão aparecer aqui.' :
        'Quando você registrar uma reclamação, vai ver aqui quanto tempo ficou sem reclamar.'));
    container.replaceChildren(empty);
    return;
  }
  const list = element('ul');
  for (const item of history.slice(0, size)) {
    const row = element('li', 'event');
    const info = element('div');
    const date = element('time', '', dates.format(item.at));
    date.dateTime = new Date(item.at).toISOString();
    if (group && item.targetId !== undefined) {
      info.append(element('strong', '', who(item.targetId)));
      const actor = item.actorId === item.targetId ? 'Registro próprio' :
        'Registro por ' + (item.actorId === userId ? 'você' : who(item.actorId));
      info.append(element('div', 'actor', actor), date);
    } else {
      if (!group) row.innerHTML = icon('reset');
      info.append(element('strong', '', 'Reclamação registrada'), date);
    }
    if (item.description) info.append(element('p', 'event-description', item.description));
    row.append(info);
    if (item.durationMs !== undefined) {
      const duration = element('span', 'duration', time(item.durationMs));
      if (item.durationMs >= day) duration.prepend(medal());
      row.append(duration);
    }
    list.append(row);
  }
  container.replaceChildren(list);
  if (history.length > size) {
    container.append(element('button', 'more quiet', 'Ver mais registros'));
  } else if (history.length === 50) {
    container.append(element('p', 'limit', 'Últimos 50 registros.'));
  }
}

export function dashboard() {
  let data;
  let receivedAt;
  let mode = 'individual';
  let list = 'members';
  let size = 5;
  let lastGoal;
  let lastView;
  let groupLeader;
  const own = () => mode === 'individual' ? data.individual : memberById(data.userId);
  const memberById = id => data.group.members.find(member => member.id === id);
  const isGroup = () => mode === 'group';

  // O relógio do servidor define o ponto de partida. A contagem independe
  // da hora local e da frequência de execução do JavaScript em segundo plano.
  function tick() {
    if (!data) return;
    const now = data.now + (performance.now() - receivedAt);
    const clock = own();
    const active = clock.startedAt !== null;
    const elapsed = active ? Math.max(0, now - clock.startedAt) : 0;
    $('#timer').textContent = time(elapsed);
    $('#timer').classList.toggle('long', elapsed >= 360_000_000);
    $('#progress').style.width = Math.min(100, 100 * elapsed / day) + '%';
    const goal = !active ? 'Meta de 24 horas sem reclamar' :
      elapsed >= day ? icon('trophy') + 'Você completou 24 horas!' : remaining(elapsed);
    if (lastGoal !== goal) {
      $('#goal-text').innerHTML = goal;
      lastGoal = goal;
    }
    if (!isGroup()) {
      $('#best').textContent = active ? time(Math.max(elapsed, clock.bestMs)) : '—';
      return;
    }
    $('#group-best').textContent = groupLeader ? time(Math.max(0, now - groupLeader.startedAt)) : '—';
    if (list === 'members') {
      for (const timer of document.querySelectorAll('#members time')) {
        const ms = Math.max(0, now - Number(timer.dataset.start));
        timer.textContent = time(ms);
        timer.nextElementSibling.hidden = ms < day;
      }
    }
  }

  function render() {
    const group = isGroup();
    for (const tab of document.querySelectorAll('[data-mode]')) {
      tab.setAttribute('aria-pressed', tab.dataset.mode === mode);
    }
    if (!data) return;
    const current = own();
    const active = current.startedAt !== null;
    $('#clock-title').textContent = group ? 'Meu tempo no grupo' : 'Meu tempo sem reclamar';
    const clockButton = $('#clock-button');
    clockButton.hidden = group && active;
    clockButton.innerHTML = active ? icon('plus') + 'Reclamação' :
      icon('play') + 'Começar desafio';
    $('#details-title').textContent = group ? 'Grupo ' + data.group.name : 'Meu progresso';
    $('#details-lock').hidden = group;
    $('#details-caption').textContent = group ?
      'Indique uma reclamação para quem já começou. O relógio reinicia após o aceite.' :
      'Seu relógio é o mesmo do grupo. Só você pode ver seu histórico individual.';
    $('#group').hidden = !group;
    $('#individual').hidden = group;
    renderSuggestions(data.suggestions);

    if (group) {
      groupLeader = undefined;
      for (const member of data.group.members) {
        if (member.startedAt !== null && (!groupLeader || member.startedAt < groupLeader.startedAt)) {
          groupLeader = member;
        }
      }
      $('#group-leader').textContent = groupLeader?.name ?? 'Ninguém começou';
      $('#group-count').textContent = groupLeader?.count ?? '—';
      $('#total').textContent = data.group.members.length;
      for (const btn of document.querySelectorAll('[data-list]')) {
        btn.setAttribute('aria-pressed', btn.dataset.list === list);
      }
      $('#members').hidden = list !== 'members';
      $('#activity').hidden = list !== 'activity';
      if (list === 'members') renderMembers(data.group.members, data.userId);
      else renderHistory($('#activity'), data.group.history, data.group.members, data.userId, size);
    } else {
      $('#count').textContent = current.count;
      renderHistory($('#personal-history'), current.history, null, data.userId, size);
    }
    $('.workspace').hidden = false;
    tick();
  }

  function update(next) {
    data = next;
    receivedAt = performance.now();
    // Preserva o foco de teclado e a rolagem se apenas a hora mudou.
    const view = JSON.stringify([isGroup() ? data.group : data.individual, data.suggestions]);
    if (view !== lastView) render();
    else tick();
    lastView = view;
  }

  function reset() {
    data = lastView = lastGoal = null;
    mode = 'individual';
    list = 'members';
    size = 5;
    $('.workspace').hidden = true;
    for (const id of ['personal-history', 'activity', 'members', 'suggestion-list', 'count', 'best', 'timer', 'goal-text']) {
      $('#' + id).replaceChildren();
    }
    render();
  }

  document.querySelector('nav').addEventListener('click', e => {
    const next = e.target.closest('[data-mode]')?.dataset.mode;
    if (!next || mode === next) return;
    mode = next;
    list = 'members';
    size = 5;
    lastView = null;
    render();
  });
  $('.switch').addEventListener('click', e => {
    const next = e.target.closest('[data-list]')?.dataset.list;
    if (!next || list === next) return;
    list = next;
    size = 5;
    render();
  });
  $('.details').addEventListener('click', e => {
    if (e.target.closest('.more')) {
      size += 10;
      render();
    }
  });
  setInterval(() => { if (!document.hidden) tick(); }, 500);
  return { update, reset, own, memberById, mode: () => mode };
}
