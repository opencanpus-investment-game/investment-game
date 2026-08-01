/* =========================================================================
 * オープンキャンパス投資ゲーム 2026 — サーバ
 *
 * 【ゲームの流れ(1ラウンド)】
 *   ① 参加者が資産を配分して「投資を確定する」
 *   ② 参加者が紙のカードを3枚引き、GMが画面で同じカードを選ぶ
 *      (★3ラウンド目は、さらに歴史イベントを1つ発動させる)
 *   ③ GMが「ラウンドを確定する」→ 資産を計算して次のラウンドへ
 *
 * 【計算式】
 *   そのラウンドの年利 = 平常時の年利(base) + カード3枚の効果 + 歴史イベントの効果
 *   ラウンド確定時の資産 = 投資額 × (1 + 年利/100) ^ YEARS_PER_ROUND
 *   ★複利で計算します。効果はそのラウンド限りで、翌ラウンドには持ち越しません。
 *
 * 銘柄・カード・イベントの定義は public/gameConfig.js に集約しています。
 * ========================================================================= */

const express = require("express");
const http = require("http");
const socketIo = require("socket.io");
const path = require("path");

const CONFIG = require("./public/gameConfig.js");

const app = express();
const server = http.createServer(app);
const io = socketIo(server);
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, "public")));
app.get("/player", (req, res) => res.sendFile(path.join(__dirname, "public", "player.html")));
app.get("/gm", (req, res) => res.sendFile(path.join(__dirname, "public", "gm.html")));

const KEYS = CONFIG.STOCKS.map((s) => s.key);

/* ---------------- ゲーム状態 ---------------- */
let players = [];
let roundCards = [];      // このラウンドで公開したカード
let activeEvent = null;   // 発動中の歴史イベント(3R以外は null)
let round = 1;
let history = [];         // 各ラウンドの記録(振り返り用)

/** 今ラウンドの年利 = 平常時の年利 + カード効果 + 歴史イベント効果 */
function currentReturns() {
  const r = {};
  CONFIG.STOCKS.forEach((s) => (r[s.key] = s.base));

  const applied = roundCards.slice();
  if (activeEvent) applied.push(activeEvent);

  applied.forEach((c) => {
    for (const k in c.effect) {
      if (r[k] !== undefined) r[k] += c.effect[k];
    }
  });
  KEYS.forEach((k) => (r[k] = Number(r[k].toFixed(2))));
  return r;
}

/** 今が歴史イベントのラウンドか */
function isEventRound() {
  return round === CONFIG.EVENT_ROUND;
}

/** 全員に現在の状態を配信 */
function broadcastState() {
  io.emit("gameState", {
    round: round,
    maxRounds: CONFIG.MAX_ROUNDS,
    yearsPerRound: CONFIG.YEARS_PER_ROUND,
    cardsPerRound: CONFIG.CARDS_PER_ROUND,
    eventRound: CONFIG.EVENT_ROUND,
    isEventRound: isEventRound(),
    roundCards: roundCards,
    activeEvent: activeEvent,
    returns: currentReturns(),
    history: history
  });
  io.emit("playerList", players);
}

function resetGame() {
  roundCards = [];
  activeEvent = null;
  round = 1;
  history = [];
  players.forEach((p) => {
    p.money = CONFIG.START_MONEY;
    p.investments = null;
    p.hasInvested = false;
  });
  broadcastState();
}

resetGame();

/* ---------------- 通信 ---------------- */
io.on("connection", (socket) => {
  socket.on("joinAsGM", () => {
    socket.emit("gmJoined");
    broadcastState();
  });

  socket.on("joinAsPlayer", (name) => {
    players.push({
      id: socket.id,
      name: String(name || "名無し").slice(0, 20),
      money: CONFIG.START_MONEY,
      investments: null,
      hasInvested: false
    });
    broadcastState();
  });

  /* --- 参加者: 投資の受付(★50%ルールをここで検証) --- */
  socket.on("submitInvestment", (investments) => {
    const player = players.find((p) => p.id === socket.id);
    if (!player || player.hasInvested) return;

    // 1) サニタイズ: 数値でない/負の値は0にする
    const clean = {};
    let total = 0;
    for (const k of KEYS) {
      const v = Number(investments && investments[k]);
      const num = Number.isFinite(v) && v > 0 ? v : 0;
      clean[k] = num;
      total += num;
    }

    // 2) 合計が資産とズレていたら比例配分で補正(丸め誤差の吸収)
    const EPS = 0.01;
    if (Math.abs(total - player.money) > EPS && total > 0) {
      const scale = player.money / total;
      let sum = 0;
      let maxKey = KEYS[0];
      for (const k of KEYS) {
        clean[k] = Number((clean[k] * scale).toFixed(2));
        if (clean[k] > clean[maxKey]) maxKey = k;
        sum += clean[k];
      }
      clean[maxKey] = Number((clean[maxKey] + Number((player.money - sum).toFixed(2))).toFixed(2));
    }

    // 3) ★1銘柄50%ルール。超えていたら受け付けず、理由を返す
    const cap = Number((player.money * CONFIG.MAX_RATIO).toFixed(2));
    const over = KEYS.filter((k) => clean[k] - cap > EPS);
    if (over.length > 0) {
      const names = over.map((k) => CONFIG.STOCKS.find((s) => s.key === k).name);
      socket.emit("investmentRejected", {
        message:
          "1つの会社に投資できるのは資産の" +
          Math.round(CONFIG.MAX_RATIO * 100) + "%(" + cap.toFixed(2) + "万円)までです。\n" +
          "超えている会社: " + names.join("、")
      });
      return;
    }

    // 4) 受理
    player.investments = clean;
    player.hasInvested = true;
    socket.emit("investmentAccepted", clean);
    io.emit("playerList", players);
  });

  /* --- GM: 参加者が引いたカードを選んで公開する --- */
  socket.on("selectCard", (index) => {
    if (roundCards.length >= CONFIG.CARDS_PER_ROUND) return; // 1ラウンド3枚まで
    const card = CONFIG.CARDS[index];
    if (!card) return;
    roundCards.push({ name: card.name, details: card.details, effect: card.effect });
    broadcastState();
  });

  /* --- GM: 選び間違えたカードを1枚取り消す --- */
  socket.on("undoCard", () => {
    roundCards.pop();
    broadcastState();
  });

  /* --- GM: ★歴史イベントを発動する(3ラウンド目のみ) --- */
  socket.on("selectEvent", (index) => {
    if (!isEventRound()) return;      // 3R以外では発動できない
    const ev = CONFIG.EVENTS[index];
    if (!ev) return;
    activeEvent = { name: ev.name, details: ev.details, effect: ev.effect };
    broadcastState();
  });

  /* --- GM: 歴史イベントを取り消す --- */
  socket.on("undoEvent", () => {
    activeEvent = null;
    broadcastState();
  });

  /* --- GM: ラウンド確定(資産を計算して次ラウンドへ) --- */
  socket.on("finalizeRound", () => {
    const returns = currentReturns();

    for (const player of players) {
      if (!player.investments) continue;   // 未投資の人は資産そのまま
      let after = 0;
      for (const k of KEYS) {
        // ★複利: (1 + 年利) を YEARS_PER_ROUND 乗する
        after += (player.investments[k] || 0) *
                 Math.pow(1 + (returns[k] || 0) / 100, CONFIG.YEARS_PER_ROUND);
      }
      player.money = Number(after.toFixed(2));
      player.investments = null;
      player.hasInvested = false;
    }

    history.push({
      round: round,
      cards: roundCards.map((c) => c.name),
      event: activeEvent ? activeEvent.name : null,
      returns: returns
    });

    // ★効果はここで破棄。次ラウンドは平常時の年利から始まる
    roundCards = [];
    activeEvent = null;

    if (round < CONFIG.MAX_ROUNDS) {
      round++;
    } else {
      io.emit("gameFinished", players.map((p) => ({ name: p.name, money: p.money })));
    }
    broadcastState();
  });

  /* --- GM: 全部やり直し --- */
  socket.on("resetGame", () => resetGame());

  socket.on("disconnect", () => {
    players = players.filter((p) => p.id !== socket.id);
    io.emit("playerList", players);
  });
});

server.listen(PORT, () => console.log(`Server is running on port ${PORT}`));
