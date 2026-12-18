/* =========================================================================
 * オープンキャンパス投資ゲーム 2026 — ゲーム設定(銘柄・利回り・カード・歴史イベント)
 *
 * このファイルだけを書き換えれば、銘柄もカードも変更できます。
 * サーバ(server.js)とブラウザ(gm.html / player.html)の両方から読み込まれ、
 * 「片方だけ直して壊れる」事故が起きないようにしてあります。
 *
 * ▼ 重要な前提ルール
 *   ・利回りはすべて【年利%】。1ラウンドで YEARS_PER_ROUND 年ぶんの複利で計算される
 *   ・1ラウンド = イベントカード3枚 / 全5ラウンド
 *   ・★3ラウンド目だけ、カードとは別に「歴史イベント」が必ず1つ発生する
 *     (参加者には1R目から「3R目に大事件が起こる」とだけ予告しておく)
 *   ・カード効果も歴史イベントもそのラウンド限り。翌ラウンドには持ち越さない
 *   ・1銘柄への投資は資産の50%まで(一点賭け禁止)
 *
 * ▼ 数値の根拠(モンテカルロ4万ゲームで検証済み・2026年8月改訂)
 *   基本利回りは「5銘柄の最終資産が180万前後で揃うように」逆算した値です。
 *   単純な期待値ではなく、複利で目減りする分(ボラティリティ・ドラッグ)まで
 *   織り込んで逆算しているため、振れ幅の大きい銘柄ほど基本利回りが低くなります。
 *
 *   検証結果(1銘柄に入れ続けた場合の最終資産・元本割れ率):
 *     あんてい181/0.0%  ロケット181/17.5%  かさ屋180/2.7%
 *     そらとび181/8.4%  ドライブ178/7.1%   キラキラ121/44.0%(罠)
 *   → 5銘柄は期待値ほぼ互角。違いは「振れ幅の大きさ」だけ。
 *
 *   戦略別: 守り(あんてい+かさ屋)優勝率36%・元本割れ0%
 *           景気追い(旅行+自動車)優勝率28%・元本割れ7%
 *           イケイケ(キラキラ+ロケット)優勝率6%・元本割れ22%
 *   歴史イベント別: 金融危機と感染症では守りが1位、バブルでは景気追いが1位
 *
 *   数値を変えると設計が崩れるので、変更時は必ず再検証すること。
 * ========================================================================= */

(function (root) {
  "use strict";

  /* 銘柄マスタ ------------------------------------------------------------
   * key    : 内部ID(変更するとカード効果の記述も直す必要あり)
   * name   : 表示名(★分析ツール側の銘柄名と必ず一致させること)
   * base   : 基本利回り(年利%)。平常時の利回りであって、期待値ではない点に注意
   */
  var STOCKS = [
    { key: "antei",    name: "あんてい食品",   sector: "食品",     base: 2.6,
      hint: "景気に関係なく毎日食べられる定番メーカー。値動きはとても穏やか" },
    { key: "rocket",   name: "ロケット電機",   sector: "電機",     base: 1.7,
      hint: "最先端半導体のベンチャー。平常時は地味だが、当たれば一気に跳ねる" },
    { key: "kirakira", name: "キラキラ商事",   sector: "商社",     base: 1.3,
      hint: "SNSで話題の商品を次々仕掛ける商社。浮き沈みが激しい" },
    { key: "kasaya",   name: "かさ屋HD",       sector: "生活用品", base: 3.2,
      hint: "傘・長ぐつの老舗。天気や景気が悪いほどよく売れる" },
    { key: "soratobi", name: "そらとび旅行",   sector: "旅行",     base: 3.1,
      hint: "海外ツアーが人気。景気が良いと大きく伸びる" },
    { key: "drive",    name: "ドライブ自動車", sector: "自動車",   base: 3.3,
      hint: "ファミリーカーが主力。買い替えは景気が良いとき" }
  ];

  /* イベントカード(通常ラウンド用) ----------------------------------------
   * count  : ★物理カードの印刷枚数(合計53枚)。
   *          プログラムからは使われないが、この枚数構成でバランスを検証しているため、
   *          紙のカードは必ずこの枚数どおりに作ること
   * effect : そのラウンドの年利への加算値(%)。書かれていない銘柄は0
   */
  var CARDS = [
    /* --- 景気の出来事 --- */
    { name: "好景気がやってきた",     details: "消費も設備投資も活発に", type: "macro", count: 5,
      effect: { antei: 1, rocket: 4, kirakira: 5, kasaya: -3, soratobi: 5, drive: 5 } },
    { name: "株ブームで市場が過熱",   details: "みんなが株を買い始めた", type: "macro", count: 3,
      effect: { rocket: 6, kirakira: 7, kasaya: -2, soratobi: 4, drive: 4 } },
    { name: "増税で消費が冷え込む",   details: "買い控えが広がる",       type: "macro", count: 4,
      effect: { rocket: -3, kirakira: -6, kasaya: 2, soratobi: -4, drive: -4 } },

    /* --- 業界の出来事 --- */
    { name: "海外旅行ブーム",         details: "円安も追い風に",         type: "sector", count: 3,
      effect: { soratobi: 7, drive: 2 } },
    { name: "ガソリン価格の高騰",     details: "移動コストが上がる",     type: "sector", count: 3,
      effect: { soratobi: -3, drive: -5 } },
    { name: "電気自動車ブーム",       details: "買い替え需要が加速",     type: "sector", count: 3,
      effect: { rocket: 3, drive: 6 } },
    { name: "記録的な長梅雨",         details: "雨の日が続いた",         type: "sector", count: 4,
      effect: { kasaya: 5, soratobi: -3, drive: -2 } },
    { name: "猛暑で快晴つづき",       details: "レジャー需要が高まる",   type: "sector", count: 4,
      effect: { antei: 2, kasaya: -4, soratobi: 3 } },
    { name: "大型台風が直撃",         details: "外出できず、備えが売れる", type: "sector", count: 3,
      effect: { antei: 1, kasaya: 5, soratobi: -4, drive: -3 } },

    /* --- 会社の出来事 --- */
    { name: "ロケット電機の新製品が世界的大ヒット", details: "次世代半導体が大成功", type: "company", count: 3,
      effect: { rocket: 12 } },
    { name: "ロケット電機、開発に大失敗",           details: "巨額の開発費が水の泡", type: "company", count: 3,
      effect: { rocket: -11 } },
    { name: "キラキラ商事に不祥事が発覚",           details: "取引先が次々と離れる", type: "company", count: 4,
      effect: { kirakira: -13 } },
    { name: "キラキラ商事がSNSで大ヒット",          details: "新商品が話題に",       type: "company", count: 3,
      effect: { kirakira: 8 } },
    { name: "あんてい食品、値上げしてもいいかんぃ",     details: "定番商品の強さ",       type: "company", count: 3,
      effect: { antei: 2 } },

    /* --- 何も起きない --- */
    { name: "おだやかな3年",         details: "大きな出来事はなかった", type: "neutral", count: 5,
      effect: {} }
  ];

  /* 歴史イベント(3ラウンド目に必ず1つ発生) --------------------------------
   * カードとは別枠。参加者には「3R目に大事件が起こる」とだけ予告しておく。
   * どれが来るかで勝つ戦略が変わるのが、このゲームの核心。
   */
  var EVENTS = [
    { name: "世界金融危機",       details: "世界中の株価が急落。安全な資産にお金が逃げた",
      effect: { antei: 0, rocket: -12, kirakira: -6, kasaya: 6, soratobi: -9, drive: -9 } },
    { name: "空前の好景気バブル", details: "誰もが強気に。お金がどんどん市場に流れ込む",
      effect: { antei: 1, rocket: 10, kirakira: 6, kasaya: -5, soratobi: 8, drive: 8 } },
    { name: "世界的な感染症流行", details: "人の移動が止まり、家で過ごす時間が増えた",
      effect: { antei: 2, rocket: -3, kirakira: -3, kasaya: 3, soratobi: -8, drive: -4 } }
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
    EVENT_ROUND: 3,         // ★歴史イベントが起きるラウンド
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
