/* =========================================================================
 * オープンキャンパス投資ゲーム 2026 — サーバ
 *
 * 【2026年版の変更点】
 *  1. 銘柄を実在10銘柄 → 架空6銘柄に変更(分析ツールと同じ銘柄)
 *  2. 基本利回りをモンテカルロ検証済みの値に設定
 *  3. イベントカードを18種46枚のデッキ制に変更
 *     ・GMがボタンで1枚ずつ引く(引いたカードはデッキから減る)
 *     ・★カード効果は「そのラウンドだけ」有効。翌ラウンドには持ち越さない
 *       (旧版は効果が永久に累積していたため、設計したバランスが再現できなかった)
 *  4. 1銘柄への投資は資産の50%まで、というルールをサーバ側で検証
 *
 * 銘柄・カードの定義は public/gameConfig.js に集約。
 * サーバとブラウザが同じ定義を読むので、片方だけ直して壊れる事故が起きない。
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
let deck = [];          // 未使用カードの山札
let roundCards = [];    // このラウンドで引いたカード
let round = 1;
let history = [];       // 各ラウンドの記録(振り返り用)

/** 山札を作ってシャッフル(Fisher-Yates) */
function buildDeck() {
  const d = [];
  CONFIG.CARDS.forEach((card, i) => {
    for (let n = 0; n < card.count; n++) d.push(i);
  });
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

/** 今ラウンドの利回り = 基本利回り + 今ラウンドに引いたカードの効果合計 */
function currentReturns() {
  const r = {};
  CONFIG.STOCKS.forEach((s) => (r[s.key] = s.base));
  roundCards.forEach((c) => {
    for (const k in c.effect) {
      if (r[k] !== undefined) r[k] += c.effect[k];
    }
  });
  KEYS.forEach((k) => (r[k] = Number(r[k].toFixed(2))));
  return r;
}

/** 全員に現在の状態を配信 */
function broadcastState() {
  io.emit("gameState", {
    round,
    maxRounds: CONFIG.MAX_ROUNDS,
    yearsPerRound: CONFIG.YEARS_PER_ROUND,
    roundCards,
    returns: currentReturns(),
    deckLeft: deck.length,
    cardsPerRound: CONFIG.CARDS_PER_ROUND,
    history
  });
  io.emit("playerList", players);
}

function resetGame() {
  deck = buildDeck();
  roundCards = [];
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
    socket.emit("config", CONFIG);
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
    socket.emit("config", CONFIG);
    broadcastState();
  });

  /* --- 投資の受付(★50%ルールをここで検証) --- */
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

    // 3) ★1銘柄50%ルールの検証。超えていたら受け付けず、理由を返す
    const cap = Number((player.money * CONFIG.MAX_RATIO).toFixed(2));
    const over = KEYS.filter((k) => clean[k] - cap > EPS);
    if (over.length > 0) {
      const names = over.map((k) => CONFIG.STOCKS.find((s) => s.key === k).name);
      socket.emit("investmentRejected", {
        message:
          "1つの会社に投資できるのは資産の" +
          Math.round(CONFIG.MAX_RATIO * 100) + "%(" + cap.toFixed(2) + "万円)までです。\n" +
          "超えている会社: " + names.join("、"),
        cap: cap
      });
      return;
    }

    // 4) 受理
    player.investments = clean;
    player.hasInvested = true;
    socket.emit("investmentAccepted", clean);
    io.emit("playerList", players);
  });

  /* --- GM: カードを1枚引く --- */
  socket.on("drawCard", () => {
    if (roundCards.length >= CONFIG.CARDS_PER_ROUND) return; // 1ラウンド3枚まで
    if (deck.length === 0) return;
    const idx = deck.pop();
    const card = CONFIG.CARDS[idx];
    roundCards.push({ name: card.name, details: card.details, effect: card.effect });
    io.emit("cardDrawn", { name: card.name, details: card.details, effect: card.effect });
    broadcastState();
  });

  /* --- GM: ラウンド確定(資産を計算して次ラウンドへ) --- */
  socket.on("finalizeRound", () => {
    const returns = currentReturns();

    for (const player of players) {
      if (!player.investments) continue;
      let after = 0;
      for (const k of KEYS) {
        after += (player.investments[k] || 0) * (1 + (returns[k] || 0) / 100);
      }
      player.money = Number(after.toFixed(2));
      player.investments = null;
      player.hasInvested = false;
    }

    history.push({ round: round, cards: roundCards.map((c) => c.name), returns: returns });

    // ★カード効果はここで破棄。次ラウンドは基本利回りから始まる
    roundCards = [];
    if (round < CONFIG.MAX_ROUNDS) {
      round++;
    } else {
      io.emit("gameFinished", players.map((p) => ({ name: p.name, money: p.money })));
    }
    broadcastState();
  });

  /* --- GM: 全部やり直し --- */
  socket.on("resetGame", () => resetGame());
  socket.on("resetEvents", () => resetGame()); // 旧GM画面との互換

  socket.on("disconnect", () => {
    players = players.filter((p) => p.id !== socket.id);
    io.emit("playerList", players);
  });
});

server.listen(PORT, () => console.log(`Server is running on port ${PORT}`));
