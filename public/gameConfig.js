/* =========================================================================
 * オープンキャンパス投資ゲーム 2026 — ゲーム設定(銘柄・基本利回り・カード)
 *
 * このファイルだけを書き換えれば、銘柄もカードも変更できます。
 * サーバ(server.js)とブラウザ(gm.html / player.html)の両方から読み込まれ、
 * 「片方だけ直して壊れる」事故が起きないようにしてあります。
 *
 * ▼ 数値の根拠
 *   docs/design_cards_and_balance.py によるモンテカルロ検証(2万ゲーム)済み。
 *   基本利回りは「目標期待利回り − カード効果の期待値×3枚」で逆算した値です。
 *   数値を変えると設計したパワーバランスが崩れるので、変更時は必ず再検証すること。
 *
 * ▼ 重要な前提ルール
 *   ・1ラウンド = カード3枚 / 全5ラウンド(合計15枚をデッキから引く)
 *   ・カード効果はそのラウンドだけ有効(翌ラウンドには持ち越さない)
 *   ・1銘柄への投資は資産の50%まで(一点賭け禁止)
 * ========================================================================= */

(function (root) {
  "use strict";

  /* 銘柄マスタ ------------------------------------------------------------
   * key      : 内部で使うID(変更するとカード効果の記述も直す必要あり)
   * name     : 画面表示名(★分析ツール側の銘柄名と必ず一致させること)
   * sector   : 業種
   * base     : 基本利回り(%/ラウンド)
   * hint     : 参加者向けの一言説明
   */
  var STOCKS = [
    { key: "antei",    name: "あんてい食品",   sector: "食品",     base: 2.6, hint: "景気に関係なく毎日食べられる定番メーカー" },
    { key: "rocket",   name: "ロケット電機",   sector: "電機",     base: 5.3, hint: "最先端半導体のベンチャー。当たれば大きい" },
    { key: "kirakira", name: "キラキラ商事",   sector: "商社",     base: 2.5, hint: "SNSで話題の商品を次々仕掛ける商社" },
    { key: "kasaya",   name: "かさ屋HD",       sector: "生活用品", base: 3.2, hint: "傘・レインコートの老舗。悪天候や不況に強い" },
    { key: "soratobi", name: "そらとび旅行",   sector: "旅行",     base: 6.2, hint: "海外ツアーが人気。景気が良いとよく売れる" },
    { key: "drive",    name: "ドライブ自動車", sector: "自動車",   base: 6.0, hint: "ファミリーカーが主力。買い替えは好況時" }
  ];

  /* イベントカード ---------------------------------------------------------
   * count  : デッキに入れる枚数(合計46枚)
   * effect : そのラウンドの利回りへの加算値(%)。書かれていない銘柄は0
   */
  var CARDS = [
    { name: "好景気がやってきた",     details: "消費も設備投資も活発に", count: 4,
      effect: { antei: 1, rocket: 6, kirakira: 2, kasaya: -4, soratobi: 8, drive: 8 } },
    { name: "株ブームで市場が過熱",   details: "みんなが株を買い始めた", count: 3,
      effect: { antei: 1, rocket: 9, kirakira: 3, kasaya: -3, soratobi: 5, drive: 5 } },
    { name: "大不況が発生",           details: "財布のひもが固くなる",   count: 3,
      effect: { antei: 0, rocket: -11, kirakira: -3, kasaya: 4, soratobi: -13, drive: -13 } },
    { name: "世界的な金融危機",       details: "世界中の株価が急落",     count: 2,
      effect: { antei: 0, rocket: -15, kirakira: -5, kasaya: 5, soratobi: -11, drive: -11 } },
    { name: "増税で消費が冷え込む",   details: "買い控えが広がる",       count: 3,
      effect: { antei: 0, rocket: -3, kirakira: -2, kasaya: 2, soratobi: -4, drive: -4 } },
    { name: "海外旅行ブーム",         details: "円安も追い風に",         count: 2,
      effect: { soratobi: 9, drive: 2 } },
    { name: "感染症の流行",           details: "外出をひかえる動き",     count: 2,
      effect: { antei: 2, kasaya: 2, soratobi: -10, drive: -3 } },
    { name: "ガソリン価格の高騰",     details: "移動コストが上がる",     count: 2,
      effect: { soratobi: -3, drive: -6 } },
    { name: "電気自動車ブーム",       details: "買い替え需要が加速",     count: 2,
      effect: { rocket: 5, drive: 9 } },
    { name: "記録的な長梅雨",         details: "雨の日が続いた",         count: 3,
      effect: { kasaya: 5, soratobi: -4, drive: -2 } },
    { name: "猛暑で快晴つづき",       details: "レジャー需要が高まる",   count: 3,
      effect: { antei: 2, kasaya: -5, soratobi: 5 } },
    { name: "ロケット電機の新製品が世界的大ヒット", details: "次世代半導体が大成功", count: 2,
      effect: { rocket: 14 } },
    { name: "ロケット電機、開発に大失敗",           details: "巨額の開発費が水の泡", count: 2,
      effect: { rocket: -13 } },
    { name: "キラキラ商事に不祥事が発覚",           details: "取引先が次々と離れる", count: 3,
      effect: { kirakira: -14 } },
    { name: "キラキラ商事がSNSで大バズり",          details: "新商品が話題に",       count: 2,
      effect: { kirakira: 8 } },
    { name: "あんてい食品、値上げしても大人気",     details: "定番商品の強さ",       count: 2,
      effect: { antei: 2 } },
    { name: "健康食品ブーム",         details: "健康志向が高まる",       count: 2,
      effect: { antei: 2, kirakira: 2 } },
    { name: "おだやかな10年",         details: "大きな出来事はなかった", count: 4,
      effect: {} }
  ];

  var CONFIG = {
    STOCKS: STOCKS,
    CARDS: CARDS,
    MAX_ROUNDS: 5,          // 全ラウンド数
    CARDS_PER_ROUND: 3,     // 1ラウンドに引く枚数
    START_MONEY: 100,       // 初期資産(万円)
    MAX_RATIO: 0.5,         // ★1銘柄への投資上限(資産に対する比率)
    YEARS_PER_ROUND: 10     // 表示用: 1ラウンド=何年か(数値バランスには影響しない)
  };

  /* Node.js からも <script> からも読めるようにする */
  if (typeof module === "object" && module.exports) {
    module.exports = CONFIG;
  } else {
    root.GAME_CONFIG = CONFIG;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
