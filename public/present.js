'use strict';

const KEY = location.pathname.split('/').pop();
const $ = (id) => document.getElementById(id);
const socket = io({ auth: { role: 'present', key: KEY } });

const stages = ['lobbyView', 'questionView', 'standingsView', 'midReportView', 'finalView'];
function showStage(id) {
  stages.forEach((s) => $(s).classList.toggle('hidden', s !== id));
}

let groups = [];
let countdownTimer = null;
let endsAt = null;
let lastResults = null;

socket.on('connect', () => $('connBanner').classList.add('hidden'));
socket.on('disconnect', () => $('connBanner').classList.remove('hidden'));
socket.on('error:auth', () => {
  document.body.innerHTML =
    '<div style="padding:40px;font-size:1.4rem">Invalid control key. Use the Big-screen URL printed in the server console.</div>';
});

// ---- Lobby ----------------------------------------------------------------
socket.on('lobby:update', (s) => {
  groups = s.groups || [];
  if (s.status === 'lobby' || s.status === 'paused' || s.status === 'running') {
    if (s.status === 'lobby') showStage('lobbyView');
  }
  $('lobbyCode').textContent = s.code || '—';
  $('joinCount').textContent = (s.players || []).filter((p) => p.status === 'active').length;
  $('lobbyUrl').textContent = s.joinUrl || '';
  if (s.qrDataUrl) $('qrImg').src = s.qrDataUrl;
  const chips = $('groupChips');
  chips.innerHTML = '';
  for (const g of groups) {
    const counts = (s.players || []).filter((p) => p.groupId === g.id && p.status === 'active').length;
    const c = document.createElement('div');
    c.className = 'group-chip';
    c.style.background = g.color;
    c.textContent = `${g.name} · ${counts}`;
    chips.appendChild(c);
  }
});

// ---- Question -------------------------------------------------------------
socket.on('question:start', (data) => {
  showStage('questionView');
  endsAt = data.endsAt;
  $('presentProgress').textContent = `Question ${data.round + 1} of ${data.total}`;
  $('presentQText').textContent = data.question.text;
  const grid = $('presentOptions');
  grid.innerHTML = '';
  data.question.options.forEach((opt, i) => {
    const d = document.createElement('div');
    d.className = 'present-option';
    d.innerHTML = `<span class="ix">${String.fromCharCode(65 + i)}</span><span>${escapeHtml(opt)}</span>`;
    grid.appendChild(d);
  });
  $('answersIn').textContent = '0';
  $('answerBarFill').style.width = '0%';
  startCountdown();
});

socket.on('question:tick', (data) => {
  endsAt = Date.now() + data.remaining * 1000;
});

socket.on('question:progress', (data) => {
  $('answersIn').textContent = data.answered;
  $('answersTotal').textContent = data.totalActive;
  const pct = data.totalActive ? (data.answered / data.totalActive) * 100 : 0;
  $('answerBarFill').style.width = pct + '%';
});

socket.on('question:end', () => clearInterval(countdownTimer));

function startCountdown() {
  clearInterval(countdownTimer);
  const el = $('presentCountdown');
  const tick = () => {
    const remaining = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    el.textContent = remaining;
    el.classList.toggle('urgent', remaining <= 3);
    if (remaining <= 0) clearInterval(countdownTimer);
  };
  tick();
  countdownTimer = setInterval(tick, 250);
}

socket.on('game:paused', () => { $('presentProgress').textContent += '  ⏸ paused'; });
socket.on('game:resumed', (d) => { if (d.endsAt) { endsAt = d.endsAt; startCountdown(); } });

// ---- Standings (between rounds, no options revealed) ----------------------
socket.on('round:standings', (data) => {
  if (data.isLast) return; // game:over will follow
  showStage('standingsView');
  $('standingsRound').textContent = data.round + 1;
  const meters = $('alignMeters');
  meters.innerHTML = '';
  for (const s of data.standings) {
    const pct = s.size ? (s.score / s.size) * 100 : 0;
    const row = document.createElement('div');
    row.className = 'align-meter';
    row.innerHTML = `
      <div class="label" style="color:${s.color}">${escapeHtml(s.name)}</div>
      <div class="meter-track"><div class="meter-fill" style="background:${s.color}"></div></div>
      <div class="verdict">${s.answered > 0 ? s.score : 0} of ${s.size} agreed</div>`;
    meters.appendChild(row);
    requestAnimationFrame(() => {
      row.querySelector('.meter-fill').style.width = pct + '%';
    });
  }
  // scoreboard (cumulative — safe to show, reveals no choices)
  const board = $('standingsBoard');
  board.innerHTML = '';
  [...data.standings]
    .sort((a, b) => b.cumulative - a.cumulative)
    .forEach((s) => {
      const t = document.createElement('div');
      t.className = 'score-tile';
      t.style.borderLeftColor = s.color;
      t.textContent = `${s.name}: ${s.cumulative}`;
      board.appendChild(t);
    });
});

// ---- Mid-game halftime leaderboard ----------------------------------------
socket.on('report:mid', (data) => {
  clearInterval(countdownTimer);
  showStage('midReportView');
  $('midReportTitle').textContent = data.leaders && data.leaders.length
    ? (data.leaders.length > 1
        ? 'Halftime — tied at the top!'
        : `Halftime — ${data.leaders[0]} leads!`)
    : 'Halftime';
  $('midReportSub').textContent = `Standings after round ${data.round} of ${data.total}`;
  const board = $('midReportBoard');
  const max = Math.max(1, ...data.standings.map((s) => s.cumulative));
  board.innerHTML = '';
  data.standings.forEach((s, i) => {
    const row = document.createElement('div');
    row.className = 'mid-row';
    row.innerHTML = `
      <div class="mid-rank">${i + 1}</div>
      <div class="mid-name" style="color:${s.color}">${escapeHtml(s.name)}</div>
      <div class="mid-track"><div class="mid-fill" style="background:${s.color}"></div></div>
      <div class="mid-pts">${s.cumulative}</div>`;
    board.appendChild(row);
    const fill = row.querySelector('.mid-fill');
    requestAnimationFrame(() => { fill.style.width = (s.cumulative / max) * 100 + '%'; });
  });
});

// ---- Final ----------------------------------------------------------------
let chart = null;
socket.on('game:over', (results) => {
  lastResults = results;
  showStage('finalView');
  clearInterval(countdownTimer);
  renderWinner(results);
  renderStats(results);
  buildChart(results);
  replayRace(results);
});

function renderWinner(r) {
  const box = $('winnerBox');
  const multi = r.winnerNames.length > 1;
  box.innerHTML = `
    <div class="crown">${multi ? '🤝' : '👑'}</div>
    <div class="muted">${multi ? "It's a tie!" : 'Most aligned team'}</div>
    <div class="wname">${r.winnerNames.map(escapeHtml).join(' & ')}</div>
    <div class="muted">${r.topScore} points</div>`;
  $('finalTitle').textContent = multi ? 'Final results — a tie at the top!' : 'Final results';
}

function renderStats(r) {
  const box = $('statsBox');
  const pct = (v) => (v == null ? '—' : Math.round(v * 100) + '%');
  box.innerHTML = `
    <div class="stat-card">
      <div class="h">🟢 United everyone the most</div>
      <div class="v">${r.mostAligned ? escapeHtml(r.mostAligned.text) : '—'}</div>
      <div class="muted">${r.mostAligned ? 'avg ' + pct(r.mostAligned.value) + ' alignment' : ''}</div>
    </div>
    <div class="stat-card">
      <div class="h">🔴 Split everyone the most</div>
      <div class="v">${r.mostDivided ? escapeHtml(r.mostDivided.text) : '—'}</div>
      <div class="muted">${r.mostDivided ? 'avg ' + pct(r.mostDivided.value) + ' alignment' : ''}</div>
    </div>
    <div class="stat-card">
      <div class="h">🎯 Biggest agreement</div>
      <div class="v">${r.mostShared ? `${r.mostShared.count} chose “${escapeHtml(r.mostShared.optionText)}”` : '—'}</div>
      <div class="muted">${r.mostShared ? escapeHtml(r.mostShared.questionText) : ''}</div>
      <div class="muted">${r.mostShared && r.mostShared.playerNames.length ? escapeHtml(r.mostShared.playerNames.join(', ')) : ''}</div>
    </div>`;
}

function buildChart(r) {
  const ctx = $('raceChart');
  const labels = r.groups.map((g) => g.name);
  const colors = r.groups.map((g) => g.color);
  if (chart) chart.destroy();
  chart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [{
        label: 'Points',
        data: r.groups.map(() => 0),
        backgroundColor: colors,
        borderRadius: 8,
      }],
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 900, easing: 'easeOutCubic' },
      plugins: {
        legend: { display: false },
        title: { display: true, text: 'Round 0', color: '#f2f4ff', font: { size: 22 } },
      },
      scales: {
        x: { beginAtZero: true, ticks: { color: '#9aa3c7', font: { size: 16 } }, grid: { color: '#2a3358' } },
        y: { ticks: { color: '#f2f4ff', font: { size: 18, weight: 'bold' } }, grid: { display: false } },
      },
    },
  });
}

function replayRace(r) {
  const nRounds = r.questions.length;
  let round = 0;
  const step = () => {
    if (!chart || round >= nRounds) {
      if (chart) chart.options.plugins.title.text =
        `Final — ${r.questions.length} rounds`;
      chart && chart.update();
      return;
    }
    chart.data.datasets[0].data = r.groups.map((g) => r.perRoundCumulative[g.id][round]);
    chart.options.plugins.title.text = `After round ${round + 1} of ${nRounds}`;
    chart.update();
    round++;
    setTimeout(step, 1300);
  };
  step();
}

$('replayBtn').addEventListener('click', () => {
  if (lastResults) { buildChart(lastResults); replayRace(lastResults); }
});

// ---- Export ---------------------------------------------------------------
$('csvBtn').addEventListener('click', () => { if (lastResults) downloadCSV(lastResults); });
$('jsonBtn').addEventListener('click', () => { if (lastResults) downloadJSON(lastResults); });

function downloadJSON(r) {
  download(`aligned-${r.code}.json`, 'application/json', JSON.stringify(r, null, 2));
}

function downloadCSV(r) {
  const lines = [];
  lines.push('Aligned results,' + r.code);
  lines.push('');
  // standings
  lines.push('Final standings');
  lines.push('Group,Total points,Winner');
  for (const g of r.groups) {
    lines.push(`${csv(g.name)},${r.totals[g.id]},${r.winners.includes(g.id) ? 'YES' : ''}`);
  }
  lines.push('');
  // cumulative per round
  const header = ['Round', ...r.groups.map((g) => g.name)].map(csv).join(',');
  lines.push('Cumulative score per round');
  lines.push(header);
  for (let i = 0; i < r.questions.length; i++) {
    lines.push([`Q${i + 1}`, ...r.groups.map((g) => r.perRoundCumulative[g.id][i])].join(','));
  }
  lines.push('');
  // per-question alignment
  lines.push('Per-question average alignment');
  lines.push('Question,Avg alignment');
  r.alignment.forEach((a, i) => {
    lines.push(`${csv(r.questions[i])},${a.avgAlignment == null ? '' : a.avgAlignment.toFixed(3)}`);
  });
  lines.push('');
  lines.push(`Most aligned,${r.mostAligned ? csv(r.mostAligned.text) : ''}`);
  lines.push(`Most divided,${r.mostDivided ? csv(r.mostDivided.text) : ''}`);
  download(`aligned-${r.code}.csv`, 'text/csv', lines.join('\n'));
}

function csv(s) {
  s = String(s == null ? '' : s);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function download(filename, type, content) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
