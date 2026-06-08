'use strict';

const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'game.db');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS questions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    text        TEXT NOT NULL,
    options     TEXT NOT NULL,            -- JSON array of strings (2-6)
    time_limit  INTEGER NOT NULL DEFAULT 10,
    position    INTEGER NOT NULL DEFAULT 0
  );

  -- Full in-memory game state, snapshotted at each round end for crash resume.
  -- A single row (id = 'active') holds the current/last session; the game-over
  -- snapshot doubles as the persisted final results.
  CREATE TABLE IF NOT EXISTS session_state (
    id         TEXT PRIMARY KEY,
    snapshot   TEXT NOT NULL,             -- JSON
    updated_at INTEGER NOT NULL
  );

  -- Cumulative score per group per round (kept for completeness / external use).
  CREATE TABLE IF NOT EXISTS round_scores (
    session_code TEXT NOT NULL,
    round        INTEGER NOT NULL,
    group_name   TEXT NOT NULL,
    score        INTEGER NOT NULL,
    cumulative   INTEGER NOT NULL,
    PRIMARY KEY (session_code, round, group_name)
  );
`);

// ---- Question bank ---------------------------------------------------------

const stmts = {
  listQuestions: db.prepare(
    'SELECT * FROM questions ORDER BY position ASC, id ASC'
  ),
  getQuestion: db.prepare('SELECT * FROM questions WHERE id = ?'),
  insertQuestion: db.prepare(
    `INSERT INTO questions (text, options, time_limit, position)
     VALUES (@text, @options, @time_limit, @position)`
  ),
  updateQuestion: db.prepare(
    `UPDATE questions SET text=@text, options=@options, time_limit=@time_limit
     WHERE id=@id`
  ),
  deleteQuestion: db.prepare('DELETE FROM questions WHERE id = ?'),
  maxPosition: db.prepare(
    'SELECT COALESCE(MAX(position), -1) AS m FROM questions'
  ),
  setPosition: db.prepare('UPDATE questions SET position = ? WHERE id = ?'),
  saveSnapshot: db.prepare(
    `INSERT INTO session_state (id, snapshot, updated_at) VALUES (@id, @snapshot, @updated_at)
     ON CONFLICT(id) DO UPDATE SET snapshot=@snapshot, updated_at=@updated_at`
  ),
  loadSnapshot: db.prepare('SELECT snapshot FROM session_state WHERE id = ?'),
  deleteSnapshot: db.prepare('DELETE FROM session_state WHERE id = ?'),
  saveRoundScore: db.prepare(
    `INSERT INTO round_scores (session_code, round, group_name, score, cumulative)
     VALUES (@session_code, @round, @group_name, @score, @cumulative)
     ON CONFLICT(session_code, round, group_name)
     DO UPDATE SET score=@score, cumulative=@cumulative`
  ),
};

function rowToQuestion(row) {
  if (!row) return null;
  return {
    id: row.id,
    text: row.text,
    options: JSON.parse(row.options),
    timeLimit: row.time_limit,
    position: row.position,
  };
}

function listQuestions() {
  return stmts.listQuestions.all().map(rowToQuestion);
}

function getQuestion(id) {
  return rowToQuestion(stmts.getQuestion.get(id));
}

function createQuestion({ text, options, timeLimit }) {
  const position = stmts.maxPosition.get().m + 1;
  const info = stmts.insertQuestion.run({
    text,
    options: JSON.stringify(options),
    time_limit: timeLimit || 10,
    position,
  });
  return getQuestion(info.lastInsertRowid);
}

function updateQuestion(id, { text, options, timeLimit }) {
  stmts.updateQuestion.run({
    id,
    text,
    options: JSON.stringify(options),
    time_limit: timeLimit || 10,
  });
  return getQuestion(id);
}

function deleteQuestion(id) {
  stmts.deleteQuestion.run(id);
}

const reorderTxn = db.transaction((idsInOrder) => {
  idsInOrder.forEach((id, i) => stmts.setPosition.run(i, id));
});

function reorderQuestions(idsInOrder) {
  reorderTxn(idsInOrder);
  return listQuestions();
}

// ---- Snapshot / resume -----------------------------------------------------

function saveSnapshot(snapshot) {
  stmts.saveSnapshot.run({
    id: 'active',
    snapshot: JSON.stringify(snapshot),
    updated_at: Date.now(),
  });
}

function loadSnapshot() {
  const row = stmts.loadSnapshot.get('active');
  if (!row) return null;
  try {
    return JSON.parse(row.snapshot);
  } catch {
    return null;
  }
}

function clearSnapshot() {
  stmts.deleteSnapshot.run('active');
}

const saveRoundScoresTxn = db.transaction((sessionCode, round, rows) => {
  for (const r of rows) {
    stmts.saveRoundScore.run({
      session_code: sessionCode,
      round,
      group_name: r.groupName,
      score: r.score,
      cumulative: r.cumulative,
    });
  }
});

function saveRoundScores(sessionCode, round, rows) {
  saveRoundScoresTxn(sessionCode, round, rows);
}

module.exports = {
  db,
  DB_PATH,
  listQuestions,
  getQuestion,
  createQuestion,
  updateQuestion,
  deleteQuestion,
  reorderQuestions,
  saveSnapshot,
  loadSnapshot,
  clearSnapshot,
  saveRoundScores,
};
