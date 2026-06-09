'use strict';

const path = require('path');
const crypto = require('crypto');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');

const db = require('./lib/db');
const scoring = require('./lib/scoring');
const groupsLib = require('./lib/groups');
const names = require('./lib/names');
const net = require('./lib/net');

const PORT = parseInt(process.env.PORT, 10) || 3000;
const USE_NGROK =
  process.argv.includes('--tunnel') || process.env.USE_NGROK === '1';
const PUBLIC_DIR = path.join(__dirname, 'public');

// Unguessable key gating the admin & present control surfaces.
const ADMIN_KEY = crypto.randomBytes(9).toString('base64url');

// Runtime base URL (set during startup once LAN/ngrok is resolved).
let BASE_URL = `http://localhost:${PORT}`;

// ---------------------------------------------------------------------------
// In-memory game state (single active session). Hot path never touches SQLite.
// ---------------------------------------------------------------------------
let session = null;
let timerHandle = null;
let interRoundHandle = null;

function freshSession(code, config) {
  return {
    code,
    config, // { defaultTime, autoAdvance }
    status: 'lobby', // lobby | running | paused | ended
    questions: db.listQuestions(),
    groups: [], // admin-defined; seeded with two defaults at create time
    groupSeq: 0, // monotonic id source so ids stay stable across deletes/resume
    players: new Map(), // token -> player
    pending: new Map(), // token -> { token, name }
    answers: {}, // roundIndex -> { token -> optionIndex }
    roundScores: [], // roundIndex -> { groupId -> rawScore }
    currentRound: -1,
    roundOpen: false,
    interlude: false,
    qrDataUrl: null,
    joinUrl: null,
  };
}

// ---- serialization for snapshot / resume ----------------------------------
function serializeSession(s) {
  if (!s) return null;
  const players = [];
  for (const p of s.players.values()) {
    players.push({
      token: p.token,
      name: p.name,
      groupId: p.groupId,
      status: p.status,
    });
  }
  const pending = [...s.pending.values()].map((p) => ({
    token: p.token,
    name: p.name,
    desiredGroupId: p.desiredGroupId || null,
  }));
  const answers = {};
  for (const [round, map] of Object.entries(s.answers)) {
    answers[round] = Object.fromEntries(map);
  }
  return {
    code: s.code,
    config: s.config,
    status: s.status,
    questions: s.questions,
    groups: s.groups,
    groupSeq: s.groupSeq,
    players,
    pending,
    answers,
    roundScores: s.roundScores,
    currentRound: s.currentRound,
    joinUrl: s.joinUrl,
    qrDataUrl: s.qrDataUrl,
    interlude: !!s.interlude,
    results: s.results || null,
    personalResults: s.personalResults || null,
  };
}

function deserializeSession(snap) {
  const s = {
    code: snap.code,
    config: snap.config,
    // resume mid-game in a paused state at the last completed round
    status:
      snap.status === 'running' || snap.status === 'paused'
        ? 'paused'
        : snap.status,
    questions: snap.questions,
    groups: snap.groups || [],
    groupSeq:
      typeof snap.groupSeq === 'number'
        ? snap.groupSeq
        : (snap.groups || []).length,
    players: new Map(),
    pending: new Map(),
    answers: {},
    roundScores: snap.roundScores || [],
    currentRound: snap.currentRound,
    roundOpen: false,
    qrDataUrl: snap.qrDataUrl || null,
    joinUrl: snap.joinUrl || null,
    interlude: !!snap.interlude,
    results: snap.results || null,
    personalResults: snap.personalResults || null,
  };
  for (const p of snap.players || []) {
    s.players.set(p.token, {
      token: p.token,
      name: p.name,
      groupId: p.groupId,
      status: p.status,
      connected: false,
      socketId: null,
    });
  }
  for (const p of snap.pending || []) {
    s.pending.set(p.token, {
      token: p.token,
      name: p.name,
      desiredGroupId: p.desiredGroupId || null,
      socketId: null,
    });
  }
  for (const [round, obj] of Object.entries(snap.answers || {})) {
    s.answers[round] = new Map(Object.entries(obj).map(([k, v]) => [k, v]));
  }
  return s;
}

function snapshot() {
  if (session) db.saveSnapshot(serializeSession(session));
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function activePlayers() {
  return [...session.players.values()].filter((p) => p.status === 'active');
}

function groupSizes() {
  const sizes = new Map(session.groups.map((g) => [g.id, 0]));
  for (const p of activePlayers()) {
    if (p.groupId) sizes.set(p.groupId, (sizes.get(p.groupId) || 0) + 1);
  }
  return sizes;
}

function groupById(id) {
  return session.groups.find((g) => g.id === id) || null;
}

function createGroup(name) {
  const used = session.groups.map((g) => g.color);
  const g = {
    id: 'g' + session.groupSeq++,
    name: String(name || `Group ${session.groups.length + 1}`).slice(0, 30),
    color: groupsLib.nextColor(used),
    position: session.groups.length,
  };
  session.groups.push(g);
  return g;
}

function groupFull(id, excludeToken) {
  let n = 0;
  for (const p of activePlayers()) {
    if (p.groupId === id && p.token !== excludeToken) n++;
  }
  return n >= groupsLib.MAX_GROUP_SIZE;
}

function publicPlayer(p) {
  const g = groupById(p.groupId);
  return {
    token: p.token,
    name: p.name,
    groupId: p.groupId,
    groupName: g ? g.name : null,
    groupColor: g ? g.color : null,
    status: p.status,
    connected: !!p.connected,
  };
}

function lobbyPayload() {
  const players = [...session.players.values()].map(publicPlayer);
  const pending = [...session.pending.values()].map((p) => ({
    token: p.token,
    name: p.name,
    desiredGroupId: p.desiredGroupId || null,
  }));
  return {
    code: session.code,
    status: session.status,
    joinUrl: session.joinUrl,
    qrDataUrl: session.qrDataUrl,
    groups: session.groups,
    players,
    pending,
    config: session.config,
    questionCount: session.questions.length,
  };
}

function currentQuestion() {
  if (session.currentRound < 0) return null;
  return session.questions[session.currentRound] || null;
}

function answeredCount() {
  const map = session.answers[session.currentRound];
  return map ? map.size : 0;
}

function perGroupAnswered() {
  const map = session.answers[session.currentRound] || new Map();
  const out = {};
  for (const g of session.groups) out[g.id] = { answered: 0, size: 0 };
  for (const p of activePlayers()) {
    if (!p.groupId) continue;
    out[p.groupId].size++;
    if (map.has(p.token)) out[p.groupId].answered++;
  }
  return out;
}

function cumulativeForGroup(groupId, uptoRound) {
  let sum = 0;
  for (let r = 0; r <= uptoRound; r++) {
    const rs = session.roundScores[r];
    if (rs && typeof rs[groupId] === 'number') sum += rs[groupId];
  }
  return sum;
}

// Ranked cumulative standings + current leader(s), for the mid-game leaderboard.
function midReportPayload() {
  const standings = session.groups
    .map((g) => ({
      groupId: g.id,
      name: g.name,
      color: g.color,
      cumulative: cumulativeForGroup(g.id, session.currentRound),
    }))
    .sort((a, b) => b.cumulative - a.cumulative);
  const top = standings.length ? standings[0].cumulative : 0;
  const leaders = standings.filter((s) => s.cumulative === top && top > 0).map((s) => s.name);
  return {
    round: session.currentRound + 1, // 1-based, completed
    total: session.questions.length,
    standings,
    leaders,
  };
}

// ---------------------------------------------------------------------------
// Socket.IO emit helpers
// ---------------------------------------------------------------------------
let io = null;
const ROOM_ALL = 'all';
const ROOM_ADMIN = 'admins';
const ROOM_PRESENT = 'presents';

function groupsAvailablePayload() {
  const sizes = groupSizes();
  return {
    code: session.code,
    status: session.status,
    groups: session.groups.map((g) => {
      const count = sizes.get(g.id) || 0;
      return {
        id: g.id,
        name: g.name,
        color: g.color,
        count,
        capacity: groupsLib.MAX_GROUP_SIZE,
        full: count >= groupsLib.MAX_GROUP_SIZE,
      };
    }),
  };
}

function emitGroupsAvailable() {
  if (!session) return;
  io.to(ROOM_ALL).emit('groups:available', groupsAvailablePayload());
}

function emitLobby() {
  if (!session) return;
  const payload = lobbyPayload();
  io.to(ROOM_ADMIN).to(ROOM_PRESENT).emit('lobby:update', payload);
  // players need the live group list (counts/full) for the join + lobby-edit UIs
  emitGroupsAvailable();
}

function emitProgress() {
  io.to(ROOM_ADMIN)
    .to(ROOM_PRESENT)
    .emit('question:progress', {
      round: session.currentRound,
      answered: answeredCount(),
      totalActive: activePlayers().length,
      perGroup: perGroupAnswered(),
    });
}

function socketsForPlayer(p) {
  return p.socketId ? io.sockets.sockets.get(p.socketId) : null;
}

function sendPlayerState(p) {
  const sock = socketsForPlayer(p);
  if (!sock) return;
  const g = groupById(p.groupId);
  const q = currentQuestion();
  sock.emit('player:state', {
    token: p.token,
    name: p.name,
    status: p.status,
    group: g ? { id: g.id, name: g.name, color: g.color } : null,
    sessionStatus: session.status,
    code: session.code,
    round: session.currentRound,
    roundOpen: session.roundOpen,
    question:
      session.roundOpen && q
        ? {
            text: q.text,
            options: q.options,
            timeLimit: q.timeLimit,
            endsAt: session.endsAt || null,
          }
        : null,
    myAnswer:
      session.answers[session.currentRound] &&
      session.answers[session.currentRound].has(p.token)
        ? session.answers[session.currentRound].get(p.token)
        : null,
  });
}

// ---------------------------------------------------------------------------
// Game loop
// ---------------------------------------------------------------------------
function clearTimers() {
  if (timerHandle) clearInterval(timerHandle);
  if (interRoundHandle) clearTimeout(interRoundHandle);
  timerHandle = null;
  interRoundHandle = null;
}

function openQuestion(idx) {
  clearTimers();
  session.currentRound = idx;
  session.roundOpen = true;
  session.status = 'running';
  session.interlude = false; // leaving any mid-game leaderboard pause
  if (!session.answers[idx]) session.answers[idx] = new Map();
  const q = session.questions[idx];
  session.endsAt = Date.now() + q.timeLimit * 1000;

  io.to(ROOM_ALL).emit('question:start', {
    round: idx,
    total: session.questions.length,
    question: { text: q.text, options: q.options, timeLimit: q.timeLimit },
    endsAt: session.endsAt,
  });
  emitProgress();
  startTimer();
}

function startTimer() {
  clearInterval(timerHandle);
  timerHandle = setInterval(() => {
    const remaining = Math.max(0, Math.ceil((session.endsAt - Date.now()) / 1000));
    io.to(ROOM_ALL).emit('question:tick', { round: session.currentRound, remaining });
    if (remaining <= 0) closeQuestion('timeout');
  }, 500);
}

function maybeCloseEarly() {
  if (!session.roundOpen) return;
  const active = activePlayers();
  if (active.length > 0 && answeredCount() >= active.length) {
    closeQuestion('all-answered');
  }
}

function computeRoundScores(round) {
  const map = session.answers[round] || new Map();
  const scoresByGroup = {};
  const standings = [];
  for (const g of session.groups) {
    const ans = [];
    for (const p of activePlayers()) {
      if (p.groupId !== g.id) continue;
      ans.push(map.has(p.token) ? map.get(p.token) : null);
    }
    const score = scoring.scoreQuestionForGroup(ans);
    const answered = ans.filter((a) => a !== null && a !== undefined).length;
    scoresByGroup[g.id] = score;
    standings.push({
      groupId: g.id,
      name: g.name,
      color: g.color,
      score, // largest cluster
      answered,
      size: ans.length,
    });
  }
  return { scoresByGroup, standings };
}

function closeQuestion(reason) {
  if (!session.roundOpen) return;
  clearTimers();
  session.roundOpen = false;
  const round = session.currentRound;
  const { scoresByGroup, standings } = computeRoundScores(round);
  session.roundScores[round] = scoresByGroup;

  // standings carry per-question alignment + cumulative, but NOT chosen options
  const enriched = standings.map((s) => ({
    ...s,
    cumulative: cumulativeForGroup(s.groupId, round),
  }));

  // persist (round_scores table + full snapshot for crash resume)
  db.saveRoundScores(
    session.code,
    round,
    enriched.map((s) => ({
      groupName: s.name,
      score: s.score,
      cumulative: s.cumulative,
    }))
  );
  snapshot();

  io.to(ROOM_ALL).emit('question:end', { round, reason });
  io.to(ROOM_ALL).emit('round:standings', {
    round,
    isLast: round >= session.questions.length - 1,
    standings: enriched,
  });
  emitLobby();

  const total = session.questions.length;
  if (round >= total - 1) {
    endGame();
    return;
  }
  // Halftime: pause on a shared leaderboard so everyone sees the standings.
  const mid = Math.floor(total / 2);
  if (round + 1 === mid && mid >= 1 && mid < total) {
    showLeaderboardInterlude();
    return;
  }
  if (session.config.autoAdvance) {
    interRoundHandle = setTimeout(() => nextQuestion(), 6000);
  }
}

function nextQuestion() {
  clearTimers();
  if (session.currentRound >= session.questions.length - 1) {
    endGame();
    return;
  }
  openQuestion(session.currentRound + 1);
}

// Pause the game on a shared leaderboard until the admin continues.
function showLeaderboardInterlude() {
  if (interRoundHandle) {
    clearTimeout(interRoundHandle);
    interRoundHandle = null;
  }
  session.interlude = true;
  session.status = 'paused';
  io.to(ROOM_ALL).emit('report:mid', midReportPayload());
  emitLobby();
  snapshot();
}

function buildResults() {
  const perRoundRaw = {};
  const perRoundCumulative = {};
  for (const g of session.groups) {
    perRoundRaw[g.id] = [];
    perRoundCumulative[g.id] = [];
    let run = 0;
    for (let r = 0; r < session.questions.length; r++) {
      const raw = (session.roundScores[r] && session.roundScores[r][g.id]) || 0;
      run += raw;
      perRoundRaw[g.id].push(raw);
      perRoundCumulative[g.id].push(run);
    }
  }
  const totals = {};
  for (const g of session.groups) {
    const arr = perRoundCumulative[g.id];
    totals[g.id] = arr.length ? arr[arr.length - 1] : 0;
  }
  const { winners, topScore } = scoring.winners(totals);

  // alignment stats across all groups per question
  const perQuestionPerGroup = session.questions.map((q, r) => {
    const map = session.answers[r] || new Map();
    const obj = {};
    for (const g of session.groups) {
      obj[g.id] = activePlayers()
        .filter((p) => p.groupId === g.id)
        .map((p) => (map.has(p.token) ? map.get(p.token) : null));
    }
    return obj;
  });
  const stats = scoring.alignmentStats(perQuestionPerGroup);

  // biggest single agreement across the whole game (question + option + who)
  const active = activePlayers();
  const activeTokens = new Set(active.map((p) => p.token));
  const perRoundChoices = session.questions.map((q, r) => {
    const map = session.answers[r] || new Map();
    const choices = [];
    for (const [token, option] of map) {
      if (activeTokens.has(token)) choices.push({ token, option });
    }
    return choices;
  });
  const shared = scoring.mostSharedAnswer(perRoundChoices);
  const nameOf = (tok) => {
    const p = session.players.get(tok);
    return p ? p.name : null;
  };
  const mostShared = shared
    ? {
        questionIndex: shared.questionIndex,
        questionText: session.questions[shared.questionIndex].text,
        optionText: session.questions[shared.questionIndex].options[shared.option],
        count: shared.tokens.length,
        playerNames: shared.tokens.map(nameOf).filter(Boolean),
      }
    : null;

  return {
    code: session.code,
    groups: session.groups.map((g) => ({ id: g.id, name: g.name, color: g.color })),
    questions: session.questions.map((q) => q.text),
    perRoundRaw,
    perRoundCumulative,
    totals,
    winners,
    topScore,
    winnerNames: session.groups
      .filter((g) => winners.includes(g.id))
      .map((g) => g.name),
    mostShared,
    alignment: stats.perQuestion,
    mostAligned:
      stats.mostAligned !== null
        ? { index: stats.mostAligned, text: session.questions[stats.mostAligned].text, value: stats.perQuestion[stats.mostAligned].avgAlignment }
        : null,
    mostDivided:
      stats.mostDivided !== null
        ? { index: stats.mostDivided, text: session.questions[stats.mostDivided].text, value: stats.perQuestion[stats.mostDivided].avgAlignment }
        : null,
  };
}

// Per-player "who aligned with you most" — personal, sent to each phone only.
function buildPersonalResults() {
  const players = activePlayers().map((p) => ({ token: p.token, groupId: p.groupId }));
  const rounds = session.questions.map((q, r) => session.answers[r] || new Map());
  const matches = scoring.closestMatches(rounds, players);
  const nameOf = (tok) => {
    const p = session.players.get(tok);
    return p ? p.name : null;
  };
  const out = {};
  for (const p of players) {
    const m = matches[p.token] || { overall: null, inGroup: null };
    const shape = (x) =>
      x ? { name: nameOf(x.token), same: x.same, comparable: x.comparable } : null;
    out[p.token] = {
      totalQuestions: session.questions.length,
      overall: shape(m.overall),
      inGroup: shape(m.inGroup),
    };
  }
  return out;
}

function endGame() {
  clearTimers();
  session.status = 'ended';
  session.roundOpen = false;
  session.interlude = false;
  session.results = buildResults();
  session.personalResults = buildPersonalResults();
  snapshot();
  io.to(ROOM_ALL).emit('game:over', session.results);
  for (const p of activePlayers()) {
    const sk = socketsForPlayer(p);
    if (sk) sk.emit('player:results', session.personalResults[p.token]);
  }
  emitLobby();
}

// ---------------------------------------------------------------------------
// Express app
// ---------------------------------------------------------------------------
const app = express();
app.use(express.json());

// Block direct access to control HTML; they are only reachable via keyed routes.
app.use((req, res, next) => {
  if (/^\/(admin|present)\.html$/.test(req.path)) return res.status(404).end();
  next();
});
app.use(express.static(PUBLIC_DIR, { index: false }));

function requireKey(req, res, next) {
  const key = req.query.key || req.get('x-admin-key');
  if (key !== ADMIN_KEY) return res.status(403).json({ error: 'forbidden' });
  next();
}

app.get('/', (req, res) => res.redirect('/play'));
app.get('/play', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'play.html')));

app.get('/admin/:key', (req, res) => {
  if (req.params.key !== ADMIN_KEY) return res.status(404).send('Not found');
  res.sendFile(path.join(PUBLIC_DIR, 'admin.html'));
});
app.get('/present/:key', (req, res) => {
  if (req.params.key !== ADMIN_KEY) return res.status(404).send('Not found');
  res.sendFile(path.join(PUBLIC_DIR, 'present.html'));
});

// ---- Question bank REST API (admin only) ----------------------------------
function validateQuestion(body) {
  const text = String(body.text || '').trim();
  const options = Array.isArray(body.options)
    ? body.options.map((o) => String(o || '').trim()).filter((o) => o.length)
    : [];
  if (!text) return { error: 'Question text is required' };
  if (options.length < 2 || options.length > 6)
    return { error: 'Provide between 2 and 6 non-empty options' };
  let timeLimit = parseInt(body.timeLimit, 10);
  if (!Number.isFinite(timeLimit) || timeLimit < 3) timeLimit = 10;
  if (timeLimit > 300) timeLimit = 300;
  return { text, options, timeLimit };
}

app.get('/api/questions', requireKey, (req, res) => {
  res.json(db.listQuestions());
});
app.post('/api/questions', requireKey, (req, res) => {
  const v = validateQuestion(req.body);
  if (v.error) return res.status(400).json({ error: v.error });
  res.json(db.createQuestion(v));
});
app.put('/api/questions/:id', requireKey, (req, res) => {
  const v = validateQuestion(req.body);
  if (v.error) return res.status(400).json({ error: v.error });
  res.json(db.updateQuestion(parseInt(req.params.id, 10), v));
});
app.delete('/api/questions/:id', requireKey, (req, res) => {
  db.deleteQuestion(parseInt(req.params.id, 10));
  res.json({ ok: true });
});
app.post('/api/questions/reorder', requireKey, (req, res) => {
  const ids = Array.isArray(req.body.ids) ? req.body.ids.map(Number) : [];
  res.json(db.reorderQuestions(ids));
});

// ---------------------------------------------------------------------------
// Socket.IO
// ---------------------------------------------------------------------------
const server = http.createServer(app);
io = new Server(server);

function isAdminSocket(socket) {
  return socket.data.role === 'admin' || socket.data.role === 'present';
}

io.on('connection', (socket) => {
  const { role, key, token } = socket.handshake.auth || {};
  socket.data.role = role;

  if (role === 'admin' || role === 'present') {
    if (key !== ADMIN_KEY) {
      socket.emit('error:auth', { message: 'Invalid control key' });
      socket.disconnect(true);
      return;
    }
    socket.join(role === 'admin' ? ROOM_ADMIN : ROOM_PRESENT);
    socket.join(ROOM_ALL);
    socket.emit('control:hello', {
      role,
      hasSession: !!session,
      adminKey: ADMIN_KEY,
    });
    if (session) {
      socket.emit('lobby:update', lobbyPayload());
      if (session.status === 'ended' && session.results) {
        socket.emit('game:over', session.results);
      } else if (session.interlude) {
        socket.emit('report:mid', midReportPayload());
      } else if (session.roundOpen) {
        const q = currentQuestion();
        socket.emit('question:start', {
          round: session.currentRound,
          total: session.questions.length,
          question: { text: q.text, options: q.options, timeLimit: q.timeLimit },
          endsAt: session.endsAt,
        });
        emitProgress();
      }
    }
    registerAdminHandlers(socket);
    return;
  }

  // ---- player ----
  socket.data.role = 'player';
  socket.join(ROOM_ALL);

  // send the current group list so the join dropdown can populate immediately
  if (session) socket.emit('groups:available', groupsAvailablePayload());

  // auto-reconnect if token already known
  if (token && session && session.players.has(token)) {
    const p = session.players.get(token);
    p.connected = true;
    p.socketId = socket.id;
    socket.data.token = token;
    sendPlayerState(p);
    emitLobby();
  } else if (token && session && session.pending.has(token)) {
    const pend = session.pending.get(token);
    pend.socketId = socket.id;
    socket.data.token = token;
    socket.emit('player:state', {
      token,
      name: pend.name,
      status: 'pending',
      sessionStatus: session.status,
      code: session.code,
      group: null,
      question: null,
    });
  }

  // a known player reconnecting after the game ended (or mid-interlude) gets
  // the results / leaderboard so a reload doesn't land on a blank screen
  if (socket.data.token && session) {
    if (session.status === 'ended' && session.results) {
      socket.emit('game:over', session.results);
      const pr = session.personalResults && session.personalResults[socket.data.token];
      if (pr) socket.emit('player:results', pr);
    } else if (session.interlude) {
      socket.emit('report:mid', midReportPayload());
    }
  }

  socket.on('player:join', (data, ack) => {
    ack = typeof ack === 'function' ? ack : () => {};
    if (!session) return ack({ error: 'No active game yet. Ask the host.' });
    const code = String(data.code || '').trim().toUpperCase();
    if (code !== session.code) return ack({ error: 'Wrong room code.' });

    const tok = String(data.token || '').trim() || crypto.randomUUID();

    // reconnection
    if (session.players.has(tok)) {
      const p = session.players.get(tok);
      p.connected = true;
      p.socketId = socket.id;
      socket.data.token = tok;
      ack({ ok: true, token: tok, reconnected: true });
      sendPlayerState(p);
      emitLobby();
      return;
    }

    const existingNames = [
      ...[...session.players.values()].map((p) => p.name),
      ...[...session.pending.values()].map((p) => p.name),
    ];
    const name = names.dedupeName(names.sanitizeName(data.name), existingNames);
    socket.data.token = tok;
    const groupId = String(data.groupId || '');

    if (session.status === 'lobby') {
      if (!groupById(groupId)) return ack({ error: 'Pick a group to join.' });
      if (groupFull(groupId)) return ack({ error: 'That group is full.' });
      const p = {
        token: tok,
        name,
        groupId,
        status: 'active',
        connected: true,
        socketId: socket.id,
      };
      session.players.set(tok, p);
      ack({ ok: true, token: tok });
      sendPlayerState(p);
      emitLobby();
    } else {
      // game already running -> admin must admit (player may suggest a group)
      session.pending.set(tok, {
        token: tok,
        name,
        desiredGroupId: groupById(groupId) ? groupId : null,
        socketId: socket.id,
      });
      ack({ ok: true, token: tok, pending: true });
      socket.emit('player:state', {
        token: tok,
        name,
        status: 'pending',
        sessionStatus: session.status,
        code: session.code,
        group: null,
        question: null,
      });
      io.to(ROOM_ADMIN).to(ROOM_PRESENT).emit('join:pending', {
        token: tok,
        name,
        desiredGroupId: groupById(groupId) ? groupId : null,
      });
      emitLobby();
    }
  });

  // change nickname and/or group while waiting in the lobby (pre-game only)
  socket.on('player:update', (data, ack) => {
    ack = typeof ack === 'function' ? ack : () => {};
    if (!session) return ack({ error: 'No active game.' });
    if (session.status !== 'lobby')
      return ack({ error: 'You can only change this before the game starts.' });
    const tok = socket.data.token;
    const p = tok && session.players.get(tok);
    if (!p || p.status !== 'active') return ack({ error: 'You are not in the game.' });

    if (data.name !== undefined) {
      const others = [
        ...[...session.players.values()].filter((x) => x.token !== tok).map((x) => x.name),
        ...[...session.pending.values()].map((x) => x.name),
      ];
      p.name = names.dedupeName(names.sanitizeName(data.name), others);
    }
    if (data.groupId !== undefined) {
      const g = groupById(String(data.groupId));
      if (!g) return ack({ error: 'Unknown group.' });
      if (g.id !== p.groupId && groupFull(g.id, tok))
        return ack({ error: 'That group is full.' });
      p.groupId = g.id;
    }
    sendPlayerState(p);
    snapshot();
    emitLobby();
    ack({ ok: true, name: p.name, groupId: p.groupId });
  });

  socket.on('player:answer', (data, ack) => {
    ack = typeof ack === 'function' ? ack : () => {};
    const tok = socket.data.token;
    if (!session || !session.roundOpen) return ack({ error: 'Not accepting answers.' });
    const p = tok && session.players.get(tok);
    if (!p || p.status !== 'active' || !p.groupId)
      return ack({ error: 'You are not in the game.' });
    const q = currentQuestion();
    const idx = parseInt(data.optionIndex, 10);
    if (!q || !(idx >= 0 && idx < q.options.length))
      return ack({ error: 'Invalid option.' });
    const map = session.answers[session.currentRound];
    map.set(tok, idx); // one tap locks; re-tap overwrites only while open
    ack({ ok: true, optionIndex: idx });
    emitProgress();
    maybeCloseEarly();
  });

  socket.on('disconnect', () => {
    const tok = socket.data.token;
    if (session && tok && session.players.has(tok)) {
      const p = session.players.get(tok);
      if (p.socketId === socket.id) {
        p.connected = false;
        p.socketId = null;
        emitLobby();
      }
    }
  });
});

// ---- admin command handlers ----
function registerAdminHandlers(socket) {
  const guard = (fn) => (data, ack) => {
    ack = typeof ack === 'function' ? ack : () => {};
    if (!isAdminSocket(socket)) return ack({ error: 'forbidden' });
    try {
      fn(data || {}, ack);
    } catch (err) {
      console.error('admin handler error:', err);
      ack({ error: err.message });
    }
  };

  socket.on(
    'admin:create',
    guard((data, ack) => {
      const questions = db.listQuestions();
      if (questions.length === 0)
        return ack({ error: 'Add at least one question first.' });
      const config = {
        defaultTime: data.defaultTime || 10,
        autoAdvance: data.autoAdvance !== false,
      };
      clearTimers();
      session = freshSession(net.makeRoomCode(), config);
      // seed two editable default groups so the lobby is immediately joinable
      createGroup(groupsLib.PALETTE[0].name);
      createGroup(groupsLib.PALETTE[1].name);
      session.joinUrl = `${BASE_URL}/play?code=${session.code}`;
      QRCode.toDataURL(session.joinUrl, { width: 360, margin: 1 })
        .then((url) => {
          session.qrDataUrl = url;
          snapshot();
          ack({ ok: true, ...lobbyPayload() });
          emitLobby();
        })
        .catch((e) => ack({ error: e.message }));
    })
  );

  socket.on(
    'admin:start',
    guard((data, ack) => {
      if (!session) return ack({ error: 'No session.' });
      if (session.groups.length < 2)
        return ack({ error: 'Create at least two groups before starting.' });
      const sizes = groupSizes();
      const thin = session.groups.filter((g) => (sizes.get(g.id) || 0) < 2);
      if (thin.length && !data.force) {
        return ack({
          warn: 'thin-groups',
          message:
            'Some groups have fewer than 2 players. Alignment needs at least 2. Start anyway?',
          groups: thin.map((g) => g.name),
        });
      }
      if (!session.questions.length) return ack({ error: 'No questions.' });
      openQuestion(0);
      ack({ ok: true });
    })
  );

  socket.on('admin:next', guard((data, ack) => {
    if (!session) return ack({ error: 'No session.' });
    if (session.roundOpen) closeQuestion('manual');
    else nextQuestion();
    ack({ ok: true });
  }));

  // show the shared leaderboard interlude on demand (between rounds)
  socket.on('admin:showLeaderboard', guard((data, ack) => {
    if (!session) return ack({ error: 'No session.' });
    if (session.status === 'lobby' || session.status === 'ended')
      return ack({ error: 'Only available during a game.' });
    if (session.roundOpen)
      return ack({ error: 'Wait for the current question to finish.' });
    showLeaderboardInterlude();
    ack({ ok: true });
  }));

  socket.on('admin:pause', guard((data, ack) => {
    if (!session || session.status !== 'running') return ack({ error: 'Nothing to pause.' });
    session.status = 'paused';
    if (session.roundOpen) {
      session.pausedRemaining = Math.max(0, session.endsAt - Date.now());
      clearInterval(timerHandle);
      timerHandle = null;
    }
    if (interRoundHandle) { clearTimeout(interRoundHandle); interRoundHandle = null; }
    io.to(ROOM_ALL).emit('game:paused', {});
    emitLobby();
    ack({ ok: true });
  }));

  socket.on('admin:resume', guard((data, ack) => {
    if (!session || session.status !== 'paused') return ack({ error: 'Not paused.' });
    session.status = 'running';
    if (session.roundOpen) {
      session.endsAt = Date.now() + (session.pausedRemaining || 0);
      startTimer();
    }
    io.to(ROOM_ALL).emit('game:resumed', { endsAt: session.endsAt });
    emitLobby();
    ack({ ok: true });
  }));

  socket.on('admin:skip', guard((data, ack) => {
    if (!session) return ack({ error: 'No session.' });
    if (session.roundOpen) closeQuestion('skipped');
    else nextQuestion();
    ack({ ok: true });
  }));

  socket.on('admin:reopen', guard((data, ack) => {
    if (!session) return ack({ error: 'No session.' });
    const round = session.currentRound;
    if (round < 0) return ack({ error: 'No question to reopen.' });
    if (session.roundOpen) return ack({ error: 'Question already open.' });
    // discard the closed round's score; it will be recomputed on next close
    session.roundScores[round] = undefined;
    const q = session.questions[round];
    const extra = parseInt(data.seconds, 10) || q.timeLimit;
    session.roundOpen = true;
    session.status = 'running';
    session.endsAt = Date.now() + extra * 1000;
    io.to(ROOM_ALL).emit('question:start', {
      round,
      total: session.questions.length,
      question: { text: q.text, options: q.options, timeLimit: extra },
      endsAt: session.endsAt,
      reopened: true,
    });
    for (const p of activePlayers()) sendPlayerState(p);
    emitProgress();
    startTimer();
    ack({ ok: true });
  }));

  socket.on('admin:kick', guard((data, ack) => {
    if (!session) return ack({ error: 'No session.' });
    const tok = data.token;
    if (session.pending.has(tok)) {
      const pend = session.pending.get(tok);
      session.pending.delete(tok);
      const sk = pend.socketId && io.sockets.sockets.get(pend.socketId);
      if (sk) sk.emit('player:kicked', {});
    } else if (session.players.has(tok)) {
      const p = session.players.get(tok);
      p.status = 'kicked';
      const sk = socketsForPlayer(p);
      if (sk) { sk.emit('player:kicked', {}); }
      session.players.delete(tok);
    }
    snapshot();
    emitLobby();
    ack({ ok: true });
  }));

  socket.on('admin:move', guard((data, ack) => {
    if (!session) return ack({ error: 'No session.' });
    const p = session.players.get(data.token);
    if (!p) return ack({ error: 'Player not found.' });
    if (!groupById(data.groupId)) return ack({ error: 'Unknown group.' });
    if (data.groupId !== p.groupId && groupFull(data.groupId, p.token))
      return ack({ error: 'That group is full.' });
    p.groupId = data.groupId;
    sendPlayerState(p);
    snapshot();
    emitLobby();
    ack({ ok: true });
  }));

  socket.on('admin:addGroup', guard((data, ack) => {
    if (!session) return ack({ error: 'No session.' });
    if (session.status !== 'lobby')
      return ack({ error: 'Add groups before the game starts.' });
    if (session.groups.length >= groupsLib.MAX_GROUPS)
      return ack({ error: `Maximum ${groupsLib.MAX_GROUPS} groups.` });
    const g = createGroup(data.name);
    snapshot();
    emitLobby();
    ack({ ok: true, group: g });
  }));

  socket.on('admin:renameGroup', guard((data, ack) => {
    if (!session) return ack({ error: 'No session.' });
    const g = groupById(data.groupId);
    if (!g) return ack({ error: 'Unknown group.' });
    const name = String(data.name || '').trim().slice(0, 30);
    if (!name) return ack({ error: 'Group name is required.' });
    g.name = name;
    snapshot();
    emitLobby();
    // refresh banners for members of the renamed group
    for (const p of activePlayers()) if (p.groupId === g.id) sendPlayerState(p);
    ack({ ok: true });
  }));

  socket.on('admin:deleteGroup', guard((data, ack) => {
    if (!session) return ack({ error: 'No session.' });
    if (session.status !== 'lobby')
      return ack({ error: 'Delete groups before the game starts.' });
    const g = groupById(data.groupId);
    if (!g) return ack({ error: 'Unknown group.' });
    const members = activePlayers().filter((p) => p.groupId === g.id).length;
    if (members > 0)
      return ack({ error: 'Move its players to another group first.' });
    session.groups = session.groups.filter((x) => x.id !== g.id);
    session.groups.forEach((x, i) => (x.position = i));
    snapshot();
    emitLobby();
    ack({ ok: true });
  }));

  socket.on('admin:approve', guard((data, ack) => {
    if (!session) return ack({ error: 'No session.' });
    const pend = session.pending.get(data.token);
    if (!pend) return ack({ error: 'No such pending player.' });
    const groupId = groupById(data.groupId)
      ? data.groupId
      : groupById(pend.desiredGroupId)
        ? pend.desiredGroupId
        : groupsLib.smallestGroup(session.groups, groupSizes());
    if (!groupById(groupId)) return ack({ error: 'No group to admit into.' });
    if (groupFull(groupId)) return ack({ error: 'That group is full.' });
    session.pending.delete(data.token);
    const p = {
      token: pend.token,
      name: pend.name,
      groupId,
      status: 'active',
      connected: !!pend.socketId,
      socketId: pend.socketId || null,
    };
    session.players.set(p.token, p);
    sendPlayerState(p);
    snapshot();
    emitLobby();
    ack({ ok: true });
  }));

  socket.on('admin:reject', guard((data, ack) => {
    if (!session) return ack({ error: 'No session.' });
    const pend = session.pending.get(data.token);
    if (pend) {
      const sk = pend.socketId && io.sockets.sockets.get(pend.socketId);
      if (sk) sk.emit('player:rejected', {});
      session.pending.delete(data.token);
    }
    emitLobby();
    ack({ ok: true });
  }));

  socket.on('admin:reset', guard((data, ack) => {
    clearTimers();
    session = null;
    db.clearSnapshot();
    ack({ ok: true });
  }));
}

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------
async function resumeIfAny() {
  const snap = db.loadSnapshot();
  if (!snap) return;
  session = deserializeSession(snap);
  // refresh join URL / QR against current BASE_URL
  session.joinUrl = `${BASE_URL}/play?code=${session.code}`;
  try {
    session.qrDataUrl = await QRCode.toDataURL(session.joinUrl, { width: 360, margin: 1 });
  } catch { /* ignore */ }
  console.log(
    `\n[resume] Restored session ${session.code} (status: ${session.status}, last completed round: ${session.currentRound + 1}/${session.questions.length}).`
  );
  if (session.status === 'paused') {
    console.log('[resume] Game is paused at the last completed round — open admin and click Next to continue.');
  }
}

async function start() {
  let resolved;
  try {
    resolved = await net.resolveBaseUrl({ port: PORT, useNgrok: USE_NGROK });
  } catch (e) {
    resolved = { baseUrl: `http://${net.getLanIp()}:${PORT}`, mode: 'lan' };
  }
  BASE_URL = resolved.baseUrl;

  await resumeIfAny();

  server.listen(PORT, '0.0.0.0', () => {
    const adminUrl = `${BASE_URL}/admin/${ADMIN_KEY}`;
    const presentUrl = `${BASE_URL}/present/${ADMIN_KEY}`;
    const line = '─'.repeat(64);
    console.log('\n' + line);
    console.log('  ALIGNED — team alignment game');
    console.log(line);
    console.log(`  Mode:        ${resolved.mode}`);
    console.log(`  Base URL:    ${BASE_URL}`);
    console.log(`  Players →    ${BASE_URL}/play`);
    console.log(`  Admin →      ${adminUrl}`);
    console.log(`  Big screen → ${presentUrl}`);
    if (session) console.log(`  Room code:   ${session.code}  (resumed session)`);
    console.log(line);
    console.log('  Open the Admin URL on your laptop to build questions and start.');
    console.log('  Keep the Admin/Big-screen URLs private — anyone with them can control the game.');
    if (resolved.mode === 'lan') {
      console.log('  LAN mode: players must be on the SAME Wi-Fi. If they cannot connect,');
      console.log('  allow incoming connections on the port in your firewall, and check that');
      console.log('  the network does not have client isolation (use --tunnel to bypass).');
    }
    console.log(line + '\n');
  });
}

start();

process.on('SIGINT', () => {
  console.log('\nShutting down…');
  try { snapshot(); } catch {}
  process.exit(0);
});
