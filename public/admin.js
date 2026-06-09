'use strict';

const KEY = location.pathname.split('/').pop();
const $ = (id) => document.getElementById(id);

// ---- REST helpers (question bank) ----------------------------------------
async function api(method, path, body) {
  const res = await fetch(`/api${path}` + (path.includes('?') ? '&' : '?') + 'key=' + encodeURIComponent(KEY), {
    method,
    headers: { 'Content-Type': 'application/json', 'x-admin-key': KEY },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let msg = 'Request failed';
    try { msg = (await res.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  return res.json();
}

// ---- socket ---------------------------------------------------------------
const socket = io({ auth: { role: 'admin', key: KEY } });
let lobby = null;

socket.on('error:auth', () => {
  document.body.innerHTML =
    '<div style="padding:40px;font-size:1.4rem">Invalid admin key. Use the Admin URL printed in the server console.</div>';
});

// ===========================================================================
// QUESTION BANK
// ===========================================================================
let questions = [];

async function loadQuestions() {
  questions = await api('GET', '/questions');
  renderQuestions();
}

function renderQuestions() {
  const ul = $('questionList');
  ul.innerHTML = '';
  if (!questions.length) {
    ul.innerHTML = '<li class="muted">No questions yet. Add one to begin.</li>';
    return;
  }
  questions.forEach((q, i) => {
    const li = document.createElement('li');
    li.className = 'q-item';
    li.innerHTML = `
      <div style="flex:1">
        <div class="qtext">${escapeHtml(q.text)}</div>
        <div class="qmeta">${q.options.length} options · ${q.timeLimit}s</div>
      </div>
      <div class="icons">
        <button class="icon-btn up" title="Move up" ${i === 0 ? 'disabled' : ''}>▲</button>
        <button class="icon-btn down" title="Move down" ${i === questions.length - 1 ? 'disabled' : ''}>▼</button>
        <button class="icon-btn edit" title="Edit">✎</button>
        <button class="icon-btn del" title="Delete">🗑</button>
      </div>`;
    li.querySelector('.up').onclick = () => reorder(i, i - 1);
    li.querySelector('.down').onclick = () => reorder(i, i + 1);
    li.querySelector('.edit').onclick = () => openModal(q);
    li.querySelector('.del').onclick = async () => {
      if (confirm('Delete this question?')) { await api('DELETE', '/questions/' + q.id); loadQuestions(); }
    };
    ul.appendChild(li);
  });
}

async function reorder(from, to) {
  if (to < 0 || to >= questions.length) return;
  const ids = questions.map((q) => q.id);
  const [m] = ids.splice(from, 1);
  ids.splice(to, 0, m);
  questions = await api('POST', '/questions/reorder', { ids });
  renderQuestions();
}

// ---- question modal ----
let editingId = null;
function openModal(q) {
  editingId = q ? q.id : null;
  $('modalTitle').textContent = q ? 'Edit question' : 'Add question';
  $('qText').value = q ? q.text : '';
  $('qTime').value = q ? q.timeLimit : ($('defaultTime').value || 10);
  const wrap = $('optionsWrap');
  wrap.innerHTML = '';
  const opts = q ? q.options.slice() : ['', '', '', '', '', '']; // default 6
  opts.forEach((o) => addOptionRow(o));
  $('modalErr').classList.add('hidden');
  $('modal').classList.remove('hidden');
}
function closeModal() { $('modal').classList.add('hidden'); }

function addOptionRow(value) {
  const wrap = $('optionsWrap');
  if (wrap.children.length >= 6) return;
  const row = document.createElement('div');
  row.className = 'opt-row';
  row.innerHTML = `<input placeholder="Option" value="${escapeAttr(value || '')}" maxlength="120" />
    <button class="rm" title="Remove">✕</button>`;
  row.querySelector('.rm').onclick = () => {
    if (wrap.children.length <= 2) return;
    row.remove();
  };
  wrap.appendChild(row);
}

$('addOptionBtn').onclick = () => addOptionRow('');
$('newQuestionBtn').onclick = () => openModal(null);
$('cancelModal').onclick = closeModal;
$('saveQuestion').onclick = async () => {
  const text = $('qText').value.trim();
  const options = [...$('optionsWrap').querySelectorAll('input')]
    .map((i) => i.value.trim()).filter((v) => v.length);
  const timeLimit = parseInt($('qTime').value, 10) || 10;
  const err = $('modalErr');
  if (!text) return showErr(err, 'Question text is required.');
  if (options.length < 2) return showErr(err, 'At least 2 options required.');
  try {
    if (editingId) await api('PUT', '/questions/' + editingId, { text, options, timeLimit });
    else await api('POST', '/questions', { text, options, timeLimit });
    closeModal();
    loadQuestions();
  } catch (e) { showErr(err, e.message); }
};
function showErr(el, msg) { el.textContent = msg; el.classList.remove('hidden'); }

// ===========================================================================
// SETUP / SESSION
// ===========================================================================
$('createBtn').onclick = () => {
  const data = {
    defaultTime: parseInt($('defaultTime').value, 10) || 10,
    autoAdvance: $('autoAdvance').checked,
  };
  socket.emit('admin:create', data, (res) => {
    if (res && res.error) { $('setupMsg').textContent = res.error; return; }
    $('setupMsg').textContent = 'Session created — set up your groups below.';
  });
};

// ---- group management ----
$('addGroupBtn').onclick = () => {
  const name = $('newGroupName').value.trim();
  socket.emit('admin:addGroup', { name }, (res) => {
    if (res && res.error) { flash(res.error); return; }
    $('newGroupName').value = '';
  });
};
$('newGroupName').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('addGroupBtn').click(); });

// ---- controls ----
function cmd(event, data) {
  socket.emit(event, data || {}, (res) => {
    if (res && res.error) { flash(res.error); }
    else if (res && res.warn === 'thin-groups') {
      if (confirm(res.message + '\n\nThin: ' + res.groups.join(', '))) {
        socket.emit('admin:start', { force: true }, () => {});
      }
    }
  });
}
$('startBtn').onclick = () => cmd('admin:start');
$('nextBtn').onclick = () => cmd('admin:next');
$('pauseBtn').onclick = () => cmd('admin:pause');
$('resumeBtn').onclick = () => cmd('admin:resume');
$('skipBtn').onclick = () => cmd('admin:skip');
$('reopenBtn').onclick = () => cmd('admin:reopen');
$('leaderboardBtn').onclick = () => cmd('admin:showLeaderboard');
$('continueBtn').onclick = () => { $('midReportCard').classList.add('hidden'); cmd('admin:next'); };
$('resetBtn').onclick = () => { if (confirm('End this session and clear it?')) cmd('admin:reset'); };

let liveFlash = '';
function flash(msg) { liveFlash = msg; updateLiveInfo(); setTimeout(() => { liveFlash = ''; updateLiveInfo(); }, 4000); }

// ===========================================================================
// LIVE STATE
// ===========================================================================
socket.on('lobby:update', (s) => { lobby = s; renderSession(); });
socket.on('control:hello', (h) => { /* connected */ });

let liveStatusText = '';
socket.on('question:start', (d) => { liveStatusText = `Question ${d.round + 1}/${d.total} — accepting answers`; updateLiveInfo(); toggleControls('running'); roundOpen = true; updateLeaderboardBtn(); $('midReportCard').classList.add('hidden'); });
socket.on('report:mid', (d) => {
  liveStatusText = `Halftime — leaderboard shown (after round ${d.round}/${d.total})`;
  updateLiveInfo();
  roundOpen = false;
  updateLeaderboardBtn();
  $('midReportCard').classList.remove('hidden');
  $('midReportSub').textContent = `Standings after round ${d.round} of ${d.total}. Game paused — click Continue when ready.`;
  const board = $('midReportBoard');
  board.innerHTML = '';
  d.standings.forEach((s, i) => {
    const row = document.createElement('div');
    row.className = 'mid-report-row';
    row.style.borderLeftColor = s.color;
    row.innerHTML = `<span class="mr-rank">${i + 1}</span>
      <span class="mr-name" style="color:${s.color}">${escapeHtml(s.name)}</span>
      <span class="mr-pts">${s.cumulative}</span>`;
    board.appendChild(row);
  });
});
socket.on('question:progress', (d) => { liveProgress = d; updateLiveInfo(); });
socket.on('question:end', () => { liveStatusText = 'Question closed'; updateLiveInfo(); roundOpen = false; updateLeaderboardBtn(); });
socket.on('round:standings', (d) => { liveStatusText = d.isLast ? 'Final round closed' : `Round ${d.round + 1} closed — standings on screen`; updateLiveInfo(); });
socket.on('game:over', () => { liveStatusText = 'Game over — results on screens & phones'; updateLiveInfo(); toggleControls('ended'); $('midReportCard').classList.add('hidden'); });
socket.on('game:paused', () => toggleControls('paused'));
socket.on('game:resumed', () => toggleControls('running'));
socket.on('join:pending', () => { /* lobby:update follows */ });

let liveProgress = null;
let roundOpen = false;
let currentStatus = null;
function updateLiveInfo() {
  let txt = liveStatusText;
  if (liveProgress) txt += ` · ${liveProgress.answered}/${liveProgress.totalActive} answered`;
  if (liveFlash) txt = '⚠ ' + liveFlash + (txt ? ' · ' + txt : '');
  $('liveInfo').textContent = txt;
}

function renderSession() {
  const has = !!lobby;
  $('noSession').classList.toggle('hidden', has);
  $('sessionPanel').classList.toggle('hidden', !has);
  if (!has) { $('statusPill').textContent = 'No session'; return; }

  $('statusPill').textContent = lobby.status;
  $('roomCode').textContent = lobby.code;
  $('joinUrl').textContent = lobby.joinUrl || '';
  $('playUrl').textContent = (lobby.joinUrl || '').replace(/\?.*/, '');
  if (lobby.qrDataUrl) $('qr').src = lobby.qrDataUrl;

  // groups management
  const active = (lobby.players || []).filter((p) => p.status === 'active');
  const isLobby = lobby.status === 'lobby';
  $('groupCount').textContent = lobby.groups.length;
  $('groupHint').textContent = isLobby
    ? (lobby.groups.length < 2
        ? 'Add at least two groups before you can start.'
        : 'Players choose their own group when they join.')
    : 'Groups are locked while the game is running.';
  const gl = $('groupList');
  gl.innerHTML = '';
  lobby.groups.forEach((g) => {
    const members = active.filter((p) => p.groupId === g.id).length;
    const li = document.createElement('li');
    li.className = 'group-mgmt-item';
    li.style.borderLeftColor = g.color;
    li.innerHTML = `
      <span class="gdot" style="background:${g.color}"></span>
      <input class="gname" value="${escapeAttr(g.name)}" maxlength="30" />
      <span class="gcount muted">${members}/20</span>
      <button class="icon-btn gdel" title="Delete group" ${isLobby ? '' : 'disabled'}>🗑</button>`;
    const nameInput = li.querySelector('.gname');
    const commit = () => {
      const name = nameInput.value.trim();
      if (name && name !== g.name)
        socket.emit('admin:renameGroup', { groupId: g.id, name }, (res) => {
          if (res && res.error) { flash(res.error); nameInput.value = g.name; }
        });
    };
    nameInput.addEventListener('blur', commit);
    nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameInput.blur(); });
    li.querySelector('.gdel').onclick = () => {
      if (members > 0) { flash('Move its players to another group first.'); return; }
      socket.emit('admin:deleteGroup', { groupId: g.id }, (res) => {
        if (res && res.error) flash(res.error);
      });
    };
    gl.appendChild(li);
  });
  $('addGroupBtn').disabled = !isLobby || lobby.groups.length >= 12;
  $('newGroupName').disabled = !isLobby;

  // pending
  const pend = lobby.pending || [];
  $('pendingCard').classList.toggle('hidden', pend.length === 0);
  $('pendingCount').textContent = pend.length;
  const pl = $('pendingList');
  pl.innerHTML = '';
  pend.forEach((p) => {
    const li = document.createElement('li');
    li.className = 'pending-item';
    const opts = lobby.groups
      .map((g) => `<option value="${g.id}" ${g.id === p.desiredGroupId ? 'selected' : ''}>${escapeHtml(g.name)}</option>`)
      .join('');
    li.innerHTML = `<span class="pname">${escapeHtml(p.name)}${p.desiredGroupId ? ' <span class="muted">(prefers a group)</span>' : ''}</span>
      <select>${opts}</select>
      <button class="approve">Admit</button>
      <button class="reject danger">Reject</button>`;
    li.querySelector('.approve').onclick = () =>
      socket.emit('admin:approve', { token: p.token, groupId: li.querySelector('select').value }, (res) => { if (res && res.error) flash(res.error); });
    li.querySelector('.reject').onclick = () =>
      socket.emit('admin:reject', { token: p.token }, () => {});
    pl.appendChild(li);
  });

  // players grouped
  $('playerCount').textContent = active.length;
  const cols = $('groupColumns');
  cols.innerHTML = '';
  for (const g of lobby.groups) {
    const members = active.filter((p) => p.groupId === g.id);
    const col = document.createElement('div');
    col.className = 'group-col';
    col.style.borderTopColor = g.color;
    col.innerHTML = `<h3 style="color:${g.color}">${escapeHtml(g.name)} <span class="muted">(${members.length})</span></h3>`;
    members.forEach((p) => {
      const row = document.createElement('div');
      row.className = 'player-row';
      const sel = lobby.groups.map((gg) => `<option value="${gg.id}" ${gg.id === g.id ? 'selected' : ''}>${escapeHtml(gg.name)}</option>`).join('');
      row.innerHTML = `<span class="dot ${p.connected ? '' : 'off'}"></span>
        <span class="pn">${escapeHtml(p.name)}</span>
        <select title="Move">${sel}</select>
        <button class="icon-btn kick" title="Kick">✕</button>`;
      row.querySelector('select').onchange = (e) =>
        socket.emit('admin:move', { token: p.token, groupId: e.target.value }, () => {});
      row.querySelector('.kick').onclick = () =>
        socket.emit('admin:kick', { token: p.token }, () => {});
      col.appendChild(row);
    });
    cols.appendChild(col);
  }

  if (lobby.status === 'lobby') toggleControls('lobby');
  else if (lobby.status === 'ended') toggleControls('ended');
}

function toggleControls(status) {
  const showResume = status === 'paused';
  $('pauseBtn').classList.toggle('hidden', showResume);
  $('resumeBtn').classList.toggle('hidden', !showResume);
  const enoughGroups = lobby && lobby.groups && lobby.groups.length >= 2;
  $('startBtn').disabled = status !== 'lobby' || !enoughGroups;
  currentStatus = status;
  updateLeaderboardBtn();
}

// "Show leaderboard" is only meaningful mid-game, between questions.
function updateLeaderboardBtn() {
  const inGame = currentStatus === 'running' || currentStatus === 'paused';
  $('leaderboardBtn').disabled = !inGame || roundOpen;
}

// ---- init ----
loadQuestions().catch((e) => { $('setupMsg').textContent = e.message; });

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(s) { return escapeHtml(s).replace(/`/g, '&#96;'); }
