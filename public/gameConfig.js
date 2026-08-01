/* =========================================================================
 * オープンキャンパス投資ゲーム 2026 — ゲーム設定(銘柄・基本利回り・カード)
 *
 * このファイルだけを書き換えれば、銘柄もカードも変更できます。
 * サーバ(server.js)とブラウザ(gm.html / player.html)の両方から読み込まれ、
 * 「片方だけ直して壊れる」事故が起きないようにしてあります。
 *
 * ▼ ゲームの構造
 *   ・全5ラウンド。1ラウンド = 3年ぶんの複利(YEARS_PER_ROUND)
 *   ・毎ラウンド、参加者が紙のカードを3枚引き、GMが画面で同じカードを選ぶ
 *   ・★3ラウンド目だけ、カードとは別に「歴史イベント」が必ず起こる
 *     (1ラウンド目から参加者に予告しておき、備えさせるのが狙い)
 *   ・カード・イベントの効果はそのラウンドだけ有効(翌ラウンドには持ち越さない)
 *   ・1銘柄への投資は資産の50%まで(一点賭け禁止)
 *
 * ▼ 数値の根拠(2万ゲームのモンテカルロ検証済み)
 *   base は「目標の期待年利 − カード効果の期待値×3枚」で逆算した平常時の年利です。
 *   ★base は「その会社の実力」ではなく調整値なので、単体で比べても意味がありません。
 *     カード効果まで含めると、罠(キラキラ)以外の期待年利はほぼ4%で横並びになります。
 *   数値・枚数を変えると設計したパワーバランスが崩れます。必ず再検証してください。
 * ========================================================================= */

(function (root) {
  "use strict";

  /* 銘柄マスタ ------------------------------------------------------------
   * key    : 内部ID(変更するとカード効果の記述も直す必要あり)
   * name   : 表示名(★分析ツール側の銘柄名と必ず一致させること)
   * base   : 平常時の年利(%)。カードもイベントも無いラウンドの利回り
   */
  var STOCKS = [
    { key: "antei",    name: "あんてい食品",   sector: "食品",     base: 2.7, hint: "景気に関係なく毎日食べられる定番メーカー" },
    { key: "rocket",   name: "ロケット電機",   sector: "電機",     base: 1.1, hint: "最先端半導体のベンチャー。当たれば大きい" },
    { key: "kirakira", name: "キラキラ商事",   sector: "商社",     base: 2.0, hint: "SNSで話題の商品を次々仕掛ける商社" },
    { key: "kasaya",   name: "かさ屋HD",       sector: "生活用品", base: 4.1, hint: "傘・長ぐつの老舗。悪天候や不況に強い" },
    { key: "soratobi", name: "そらとび旅行",   sector: "旅行",     base: 1.5, hint: "海外ツアーが人気。好況でよく売れる" },
    { key: "drive",    name: "ドライブ自動車", sector: "自動車",   base: 2.2, hint: "ファミリーカーが主力。買い替えは好況時" }
  ];

  /* イベントカード(通常ラウンド用) ------------------------------------------
   * count  : ★物理カードの印刷枚数(合計50枚)。プログラムからは使いませんが、
   *          この枚数構成でバランスを検証しているので、紙は必ずこの枚数で作ること
   * effect : そのラウンドの年利への加算値(%)。書かれていない銘柄は0
   *
   * ※ 暴落系(大不況・金融危機)は「歴史イベント」に移しました。
   *    通常カードだけだと高利回り銘柄への集中が有利になりすぎるためです。
   */
  var CARDS = [
    { name: "好景気がやってきた",     details: "消費も設備投資も活発に", type: "macro", count: 5,
      effect: { antei: 1, rocket: 5, kirakira: 2, kasaya: -3, soratobi: 6, drive: 6 } },
    { name: "株ブームで市場が過熱",   details: "みんなが株を買い始めた", type: "macro", count: 3,
      effect: { rocket: 8, kirakira: 3, kasaya: -2, soratobi: 4, drive: 4 } },
    { name: "増税で消費が冷え込む",   details: "買い控えが広がる",       type: "macro", count: 4,
      effect: { rocket: -3, kirakira: -2, kasaya: 2, soratobi: -4, drive: -4 } },

    { name: "海外旅行ブーム",         details: "円安も追い風に",         type: "sector", count: 3,
      effect: { soratobi: 7, drive: 2 } },
    { name: "ガソリン価格の高騰",     details: "移動コストが上がる",     type: "sector", count: 3,
      effect: { soratobi: -3, drive: -5 } },
    { name: "電気自動車ブーム",       details: "買い替え需要が加速",     type: "sector", count: 3,
      effect: { rocket: 4, drive: 7 } },
    { name: "記録的な長梅雨",         details: "雨の日が続いた",         type: "sector", count: 4,
      effect: { kasaya: 5, soratobi: -3, drive: -2 } },
    { name: "猛暑で快晴つづき",       details: "レジャー需要が高まる",   type: "sector", count: 4,
      effect: { antei: 2, kasaya: -4, soratobi: 4 } },

    { name: "ロケット電機の新製品が世界的大ヒット", details: "次世代半導体が大成功", type: "company", count: 3,
      effect: { rocket: 12 } },
    { name: "ロケット電機、開発に大失敗",           details: "巨額の開発費が水の泡", type: "company", count: 3,
      effect: { rocket: -11 } },
    { name: "キラキラ商事に不祥事が発覚",           details: "取引先が次々と離れる", type: "company", count: 4,
      effect: { kirakira: -12 } },
    { name: "キラキラ商事がSNSで大バズり",          details: "新商品が話題に",       type: "company", count: 3,
      effect: { kirakira: 7 } },
    { name: "あんてい食品、値上げしても大人気",     details: "定番商品の強さ",       type: "company", count: 3,
      effect: { antei: 2 } },

    { name: "おだやかな3年",         details: "大きな出来事はなかった", type: "neutral", count: 5,
      effect: {} }
  ];

  /* 歴史イベント(3ラウンド目に必ず1つ発動) ---------------------------------
   * 通常カードとは別枠。GMが3種類から1つを選んで発動させます。
   * 「いつか必ず大事件が来る」と予告することで、備えを考えさせるのが狙いです。
   */
  var EVENTS = [
    { name: "世界金融危機",       details: "世界中の株価が急落。安全な資産に資金が逃げた",
      effect: { rocket: -12, kirakira: -4, kasaya: 6, soratobi: -10, drive: -10 } },
    { name: "空前の好景気バブル", details: "誰もが強気になり、消費も投資も過熱した",
      effect: { antei: 1, rocket: 10, kirakira: 3, kasaya: -5, soratobi: 8, drive: 8 } },
    { name: "世界的な感染症流行", details: "人の移動が止まり、巣ごもり需要が高まった",
      effect: { antei: 2, rocket: -3, kirakira: -2, kasaya: 3, soratobi: -12, drive: -4 } }
  ];

  var TYPE_LABEL = {
    macro: "景気の出来事", sector: "業界の出来事",
    company: "会社の出来事", neutral: "その他"
  };

  var CONFIG = {
    STOCKS: STOCKS,
    CARDS: CARDS,
    EVENTS: EVENTS,
    TYPE_LABEL: TYPE_LABEL,
    MAX_ROUNDS: 5,          // 全ラウンド数
    CARDS_PER_ROUND: 3,     // 1ラウンドに引くカード枚数
    EVENT_ROUND: 3,         // ★歴史イベントが起こるラウンド
    START_MONEY: 100,       // 初期資産(万円)
    MAX_RATIO: 0.5,         // ★1銘柄への投資上限(資産に対する比率)
    YEARS_PER_ROUND: 3      // ★1ラウンド=何年か。複利の指数なのでバランスに直結する
  };

  if (typeof module === "object" && module.exports) {
    module.exports = CONFIG;          // Node.js から
  } else {
    root.GAME_CONFIG = CONFIG;        // ブラウザから
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
