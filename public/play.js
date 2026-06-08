'use strict';

// ---- persistent identity --------------------------------------------------
function getToken() {
  let t = localStorage.getItem('aligned:token');
  if (!t) {
    t = (crypto.randomUUID && crypto.randomUUID()) ||
      'tok-' + Math.random().toString(36).slice(2) + Date.now();
    localStorage.setItem('aligned:token', t);
  }
  return t;
}
const TOKEN = getToken();

// ---- elements -------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const views = {
  join: $('joinView'),
  wait: $('waitView'),
  question: $('questionView'),
  over: $('overView'),
};
function show(name) {
  Object.entries(views).forEach(([k, el]) => el.classList.toggle('hidden', k !== name));
}

function setBanner(group) {
  const banner = $('groupBanner');
  if (!group) { banner.classList.add('hidden'); return; }
  banner.classList.remove('hidden');
  banner.style.background = group.color;
  $('groupName').textContent = group.name;
}

// prefill code from ?code=
const params = new URLSearchParams(location.search);
if (params.get('code')) $('codeInput').value = params.get('code').toUpperCase();
// restore last name
$('nameInput').value = localStorage.getItem('aligned:name') || '';

// ---- socket ---------------------------------------------------------------
const socket = io({ auth: { role: 'player', token: TOKEN } });

let state = { group: null, round: -1, answered: false, options: [] };
let countdownTimer = null;
let endsAt = null;
let availableGroups = [];
let me = { status: null, sessionStatus: null, name: '', groupId: null };

$('joinBtn').addEventListener('click', join);
$('nameInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') join(); });

function join() {
  const code = $('codeInput').value.trim().toUpperCase();
  const name = $('nameInput').value.trim();
  const groupId = $('groupSelect').value;
  $('joinError').classList.add('hidden');
  if (!code) return showJoinError('Enter the room code.');
  if (!name) return showJoinError('Enter your name.');
  if (!groupId) return showJoinError('Pick a group.');
  localStorage.setItem('aligned:name', name);
  $('joinBtn').disabled = true;
  socket.emit('player:join', { code, name, token: TOKEN, groupId }, (res) => {
    $('joinBtn').disabled = false;
    if (res && res.error) return showJoinError(res.error);
  });
}

// ---- available groups (join dropdown + lobby edit) ------------------------
socket.on('groups:available', (data) => {
  availableGroups = data.groups || [];
  renderJoinGroups();
  renderEditGroups();
});

function renderJoinGroups() {
  const sel = $('groupSelect');
  const prev = sel.value;
  if (!availableGroups.length) {
    sel.innerHTML = '<option value="">No groups yet — ask the host</option>';
    $('joinBtn').disabled = true;
    return;
  }
  $('joinBtn').disabled = false;
  sel.innerHTML = availableGroups
    .map((g) => {
      const label = `${g.name} (${g.count}/${g.capacity})${g.full ? ' — full' : ''}`;
      return `<option value="${g.id}" ${g.full ? 'disabled' : ''}>${escapeHtml(label)}</option>`;
    })
    .join('');
  if (prev && availableGroups.some((g) => g.id === prev && !g.full)) sel.value = prev;
}
function showJoinError(msg) {
  const el = $('joinError');
  el.textContent = msg;
  el.classList.remove('hidden');
}

// ---- server-driven state --------------------------------------------------
socket.on('player:state', (s) => {
  state.group = s.group;
  me.status = s.status;
  me.sessionStatus = s.sessionStatus;
  me.name = s.name || me.name;
  me.groupId = s.group ? s.group.id : me.groupId;
  setBanner(s.group);
  updateEditPanel();
  if (s.status === 'pending') {
    show('wait');
    $('waitTitle').textContent = 'Waiting to be admitted';
    $('waitMsg').textContent = 'The game already started. The host will let you in shortly.';
    $('waitAlignment').classList.add('hidden');
    return;
  }
  if (s.status === 'kicked') { showKicked(); return; }

  if (s.sessionStatus === 'ended') { show('over'); return; }

  if (s.question && s.roundOpen) {
    renderQuestion(s.question, s.round, s.myAnswer);
  } else {
    showLobbyWait(s);
  }
});

// ---- lobby edit (change name/group before the game starts) ----------------
function updateEditPanel() {
  const canEdit = me.status === 'active' && me.sessionStatus === 'lobby';
  $('editPanel').classList.toggle('hidden', !canEdit);
  if (!canEdit) {
    $('editForm').classList.add('hidden');
    $('editToggle').classList.remove('hidden');
  }
}

function renderEditGroups() {
  const sel = $('editGroup');
  if (!sel) return;
  sel.innerHTML = availableGroups
    .map((g) => {
      const disabled = g.full && g.id !== me.groupId;
      const label = `${g.name} (${g.count}/${g.capacity})${g.full ? ' — full' : ''}`;
      return `<option value="${g.id}" ${disabled ? 'disabled' : ''}>${escapeHtml(label)}</option>`;
    })
    .join('');
  if (me.groupId) sel.value = me.groupId;
}

$('editToggle').addEventListener('click', () => {
  $('editName').value = me.name || '';
  renderEditGroups();
  $('editError').classList.add('hidden');
  $('editForm').classList.remove('hidden');
  $('editToggle').classList.add('hidden');
});
$('editCancel').addEventListener('click', () => {
  $('editForm').classList.add('hidden');
  $('editToggle').classList.remove('hidden');
});
$('editSave').addEventListener('click', () => {
  const name = $('editName').value.trim();
  const groupId = $('editGroup').value;
  $('editError').classList.add('hidden');
  socket.emit('player:update', { name, groupId }, (res) => {
    if (res && res.error) {
      const el = $('editError');
      el.textContent = res.error;
      el.classList.remove('hidden');
      return;
    }
    $('editForm').classList.add('hidden');
    $('editToggle').classList.remove('hidden');
  });
});

function showLobbyWait(s) {
  show('wait');
  $('waitAlignment').classList.add('hidden');
  updateEditPanel();
  if (s.sessionStatus === 'lobby' || s.sessionStatus === undefined) {
    $('waitTitle').textContent = "You're in!";
    $('waitMsg').textContent = 'Waiting for the host to start the game…';
  } else {
    $('waitTitle').textContent = 'Get ready';
    $('waitMsg').textContent = 'Waiting for the next question…';
  }
}

socket.on('question:start', (data) => {
  state.answered = false;
  renderQuestion(data.question, data.round, null, data.endsAt);
});

function renderQuestion(q, round, myAnswer, ends) {
  state.round = round;
  state.options = q.options;
  state.answered = myAnswer !== null && myAnswer !== undefined;
  endsAt = ends || q.endsAt || (Date.now() + (q.timeLimit || 10) * 1000);
  show('question');
  $('qText').textContent = q.text;
  $('qProgress').textContent = '';
  const grid = $('optionGrid');
  grid.innerHTML = '';
  q.options.forEach((opt, i) => {
    const b = document.createElement('button');
    b.className = 'option-btn';
    if (state.answered && myAnswer === i) b.classList.add('selected');
    b.innerHTML = `<span class="ix">${String.fromCharCode(65 + i)}</span><span>${escapeHtml(opt)}</span>`;
    b.addEventListener('click', () => pick(i));
    grid.appendChild(b);
  });
  $('answeredBadge').classList.toggle('hidden', !state.answered);
  if (state.answered) lockButtons(myAnswer);
  startCountdown();
}

function pick(i) {
  if (state.answered) return;
  socket.emit('player:answer', { optionIndex: i }, (res) => {
    if (res && res.error) { showLobbyWait({ sessionStatus: 'running' }); return; }
    state.answered = true;
    lockButtons(i);
    $('answeredBadge').classList.remove('hidden');
    if (navigator.vibrate) navigator.vibrate(30);
  });
}

function lockButtons(selectedIndex) {
  [...$('optionGrid').children].forEach((b, i) => {
    b.disabled = true;
    if (i === selectedIndex) b.classList.add('selected');
    else b.classList.add('dim');
  });
}

function startCountdown() {
  clearInterval(countdownTimer);
  const el = $('qCountdown');
  const tick = () => {
    const remaining = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    el.textContent = remaining;
    el.classList.toggle('urgent', remaining <= 3);
    if (remaining <= 0) clearInterval(countdownTimer);
  };
  tick();
  countdownTimer = setInterval(tick, 250);
}

socket.on('question:tick', (data) => {
  if (data.round !== state.round) return;
  // server is the source of truth for time
  endsAt = Date.now() + data.remaining * 1000;
});

socket.on('question:end', () => {
  clearInterval(countdownTimer);
});

socket.on('round:standings', (data) => {
  // show this player's own group alignment, without revealing the option
  const mine = state.group && data.standings.find((s) => s.groupId === state.group.id);
  show('wait');
  $('waitTitle').textContent = data.isLast ? 'Final question done!' : 'Round complete';
  $('waitMsg').textContent = data.isLast
    ? 'Tallying the results…'
    : 'Waiting for the next question…';
  if (mine) {
    const chip = $('waitAlignment');
    chip.classList.remove('hidden');
    chip.textContent = `${mine.answered > 0 ? mine.score : 0} of ${mine.size} agreed`;
    chip.style.color = state.group.color;
  }
});

socket.on('game:over', () => { show('over'); });

socket.on('game:paused', () => {
  if (!views.question.classList.contains('hidden')) {
    $('qProgress').textContent = '⏸ paused by host';
  }
});
socket.on('game:resumed', (d) => {
  $('qProgress').textContent = '';
  if (d.endsAt) { endsAt = d.endsAt; startCountdown(); }
});

socket.on('player:kicked', showKicked);
socket.on('player:rejected', () => {
  show('join');
  showJoinError('The host did not admit you to this game.');
});

function showKicked() {
  show('join');
  showJoinError('You were removed from the game.');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
