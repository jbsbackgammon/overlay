/* The OBS canvas retains its fixed full-resolution dimensions. */
const STAGE_WIDTH = 1920;
const STAGE_HEIGHT = 1080;

const defaultJapanBoardColors = Object.freeze({ topColor: "#2E3F48", bottomColor: "#ECECEC" });

const defaults = {
  edition: "JBS 第　回",
  // Tracks editions sourced from common; empty means the edition is manually managed.
  editionSource: "",
  title: "日本選手権",
  game: "バックギャモン",
  round: "決勝",
  editionEn: "",
  titleEn: "",
  roundEn: "FINAL",
  topName: "",
  bottomName: "",
  topNameEn: "",
  bottomNameEn: "",
  topPhoto: "",
  bottomPhoto: "",
  english: false,
  boardPreset: "japan",
  frameColor: "#383838",
  panelMode: "gradient",
  panelColor: "#FFFFFF",
  accentColor: "#cf2933",
  // Kept separately from the board/panel/player colors: common's secondary theme shade.
  themeSubColor: "",
  topColor: defaultJapanBoardColors.topColor,
  bottomColor: defaultJapanBoardColors.bottomColor,
  personal: false,
  playerPhoto: false,
  guide: false,
  // Keep the historical snapshot defaults stable for existing compact OBS URLs.
  guideVerticalGap: 0,
  guideStart12: 500,
  guideStart6: 910,
  guideGoalStart: 1255,
  guidePointGap: 62,
  video: true,
  sponsors: true,
  sponsors2: false,
  rules: true,
  right1Mode: "title",
  right2Mode: "none",
  right3Mode: "sponsors",
  right4Mode: "rules45",
  right5Mode: "none",
  right1Thumbnail: "",
  right2Thumbnail: "",
  interval: 60000
};

// Keep only known fields; validate imported/URL/restored state before rendering.
const guideBounds = { guideVerticalGap:[-20,400], guideStart12:[0,1920], guideStart6:[0,1920], guideGoalStart:[0,1920], guidePointGap:[20,160], interval:[1000,3600000] };
function validMediaPath(path, folder) {
  if (typeof path !== 'string' || !path.startsWith('assets/' + folder + '/') || !/\.(?:png|jpe?g|webp|gif)$/i.test(path)) return false;
  try { return !/[\x00-\x1f\\?#]/.test(decodeURIComponent(path)) && !decodeURIComponent(path).includes('..'); } catch { return false; }
}
function safePhoto(value) {
  return value === '' || (typeof value === 'string' && value.length <= 1500000 &&
    (/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/i.test(value) ||
     /^https:\/\/jbsbackgammon\.github\.io\/member\/images\/[^?#]+(?:\?v=\d+)?$/i.test(value)));
}
function sanitizeState(value, strict = false) {
  const clean = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    if (strict) throw new Error('Invalid settings');
    return clean;
  }
  for (const [key, item] of Object.entries(value)) {
    if (!Object.hasOwn(defaults,key)) continue;
    const expected = defaults[key];
    let v = item;
    let valid = typeof v === typeof expected;
    if (Object.hasOwn(guideBounds,key)) {
      const [min,max] = guideBounds[key];
      v = typeof item === 'number' || (typeof item === 'string' && item.trim()) ? Number(item) : NaN;
      valid = Number.isFinite(v) && v >= min && v <= max;
    } else if (key.endsWith('Color')) {
      valid = typeof v === 'string' && (/^#[0-9a-f]{6}$/i.test(v) || (key === 'themeSubColor' && v === ''));
    } else if (key === 'topPhoto' || key === 'bottomPhoto') {
      valid = safePhoto(v);
    } else if (/^right[1-5]Mode$/.test(key)) {
      valid = typeof v === 'string' && (['none','reference','title','thumbnail','sponsors','sponsors2','sponsors2bottom','rules','rules34','rules45'].includes(v)
        || (v.startsWith('thumbnail:') && validMediaPath(v.slice(10),'thumbnail'))
        || (v.startsWith('sponsor:') && validMediaPath(v.slice(8),'ads')));
    } else if (key === 'panelMode') {
      valid = ['gradient','silver','bronze','solid'].includes(v);
    } else if (typeof expected === 'string') {
      valid = typeof v === 'string' && v.length <= 4096;
    }
    if (valid) clean[key] = v;
    else if (strict) throw new Error('Invalid field: ' + key);
  }
  if (strict && !Object.keys(clean).length) throw new Error('No valid settings');
  return clean;
}
function readLocal(key) {
  try { return localStorage.getItem(key); }
  catch (error) { console.warn('Browser storage unavailable', error); return null; }
}
async function fetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return await response.json();
  } finally { clearTimeout(timer); }
}
const photoEpoch = { top: 0, bottom: 0 };
function invalidatePhotos() { photoEpoch.top++; photoEpoch.bottom++; }

// Metallic panel presets. Keep "gradient" as the gold value for saved-setting compatibility.
const PANEL_GRADIENTS = Object.freeze({
  gradient: "linear-gradient(118deg, var(--gold-soft), var(--gold))",
  silver: "linear-gradient(118deg, #EDF1F5, #A5ADB7)",
  bronze: "linear-gradient(118deg, #E9C7A0, #B57A4F)"
});

const defaultPlayerPhoto = "assets/dummy.png";
const memberPhotoByName = new Map();
const pendingTypedMembers = { top: null, bottom: null };
const mediaLibrary = { thumbnails: [], ads: [] };
let thumbnailIndex = 0;
let thumbnailTimer = null;
const IMAGE_MODE_PREFIX = { thumbnail: "thumbnail:", sponsor: "sponsor:" };

function mediaMode(mode, kind) {
  if (kind === "thumbnail") return mode === "thumbnail" || String(mode).startsWith(IMAGE_MODE_PREFIX.thumbnail);
  return mode === "sponsors" || mode === "sponsors2" || mode === "sponsors2bottom"
    || String(mode).startsWith(IMAGE_MODE_PREFIX.sponsor);
}

function fixedMediaPath(mode, kind) {
  const prefix = IMAGE_MODE_PREFIX[kind];
  const path = typeof mode === "string" && mode.startsWith(prefix) ? mode.slice(prefix.length) : "";
  return validMediaPath(path, kind === "thumbnail" ? "thumbnail" : "ads") ? path : "";
}

// Editor defaults depend on whether the full-size player video is selected.
function initialGuideDefaults(personal) {
  return personal
    ? { guideStart12: 487, guideStart6: 930, guideGoalStart: 1300, guidePointGap: 68, guideVerticalGap: 0 }
    : { guideStart12: 425, guideStart6: 880, guideGoalStart: 1262, guidePointGap: 70, guideVerticalGap: 0 };
}

function normalizeLegacyMediaModes(target) {
  const clean = sanitizeState(target);
  target = { ...defaults, ...initialGuideDefaults(clean.personal), ...clean };
  // Legacy right4 was one 330px area. Preserve the occupied 160px rows.
  if (target.right4Mode === "rules") target.right4Mode = "rules45";
  if (target.right4Mode === "sponsors2") {
    target.right4Mode = "sponsors";
    target.right5Mode = "sponsors";
  }
  if (target.right4Mode === "sponsors2bottom") {
    target.right4Mode = "none";
    target.right5Mode = "sponsors";
  }
  for (const slot of ["right1", "right2"]) {
    const old = target[`${slot}Thumbnail`];
    if (target[`${slot}Mode`] !== "thumbnail" || typeof old !== "string" || !old) continue;
    // The former second dropdown selected a single thumbnail URL; preserve it.
    try {
      const url = new URL(old, document.baseURI);
      const decoded = decodeURI(url.pathname);
      const segment = decoded.indexOf("assets/thumbnail/");
      if (segment >= 0 && validMediaPath(decoded.slice(segment), 'thumbnail')) target[`${slot}Mode`] = `thumbnail:${decoded.slice(segment)}`;
    } catch (_) { /* unsupported (e.g. a temporary blob URL): use slideshow */ }
  }
  // The former empty preset is no longer offered. Keep any customized
  // player colors when restoring older saved settings.
  if (!boardPresets[target.boardPreset]) target.boardPreset = defaults.boardPreset;
  if (typeof target.round === 'string') target.round = splitDisplayRound(target.round).fullName;
  return target;
}

function updateMediaOptions() {
  const groups = [
    ["right1Mode", mediaLibrary.thumbnails, IMAGE_MODE_PREFIX.thumbnail],
    ["right2Mode", mediaLibrary.thumbnails, IMAGE_MODE_PREFIX.thumbnail],
    ["right3Mode", mediaLibrary.ads, IMAGE_MODE_PREFIX.sponsor],
    ["right4Mode", mediaLibrary.ads, IMAGE_MODE_PREFIX.sponsor],
    ["right5Mode", mediaLibrary.ads, IMAGE_MODE_PREFIX.sponsor]
  ];
  for (const [id, entries, prefix] of groups) {
    const select = document.getElementById(id);
    if (!select) continue;
    const selected = state[id];
    // Remove only manifest options; retain defaults, including the legacy bottom-only mode.
    select.querySelectorAll('option[data-media-option]').forEach(option => option.remove());
    entries.forEach((entry) => {
      const option = new Option(entry.name, prefix + entry.path);
      option.dataset.mediaOption = "true";
      select.append(option);
    });
    // Options for a previously selected but now removed file remain visible
    // until the user changes their selection, rather than silently overwriting state.
    if (selected && ![...select.options].some(option => option.value === selected)) {
      if (selected.startsWith(prefix)) {
        const missing = new Option(`（ファイルなし）${selected.slice(prefix.length).split("/").pop()}`, selected);
        missing.dataset.mediaOption = "true";
        select.append(missing);
      }
    }
    select.value = selected;
  }
}

function validateMediaEntries(list, folder) {
  if (!Array.isArray(list)) return [];
  const prefix = `assets/${folder}/`;
  return list.filter(entry => entry && typeof entry.path === "string"
      && validMediaPath(entry.path, folder))
    .map(entry => ({ path: entry.path, name: entry.path.slice(prefix.length) }));
}

async function loadMediaLibrary() {
  try {
    const data = await fetchJson(`media.json?v=${Date.now()}`);
    mediaLibrary.thumbnails = validateMediaEntries(data.thumbnails, "thumbnail");
    mediaLibrary.ads = validateMediaEntries(data.ads, "ads")
      .filter(entry => entry.name.toLowerCase() !== "jbs-logo.png");
    updateMediaOptions();
    buildSponsorCards();
    startRotation();
    thumbnailIndex = 0;
    startThumbnailRotation();
    render();
  } catch (error) {
    console.warn("画像一覧を取得できませんでした。現在の広告設定を維持します。", error);
    // A missing manifest must not prevent the usual ads.json fallback.
    loadSponsorImages().finally(startRotation);
  }
}

function currentThumbnail(slot, offset = 0) {
  const mode = state[`${slot}Mode`];
  const fixedPath = fixedMediaPath(mode, "thumbnail");
  if (fixedPath) return fixedPath;
  if (mode !== "thumbnail") return "";
  const images = mediaLibrary.thumbnails;
  if (!images.length) return "";
  return images[(thumbnailIndex + offset) % images.length].path;
}

function renderThumbnails() {
  const rotating = ["right1", "right2"].filter(slot => state[`${slot}Mode`] === "thumbnail");
  const titleCard = $(".title-card");
  if (titleCard) {
    const imagePath = currentThumbnail("right1", rotating.indexOf("right1"));
    titleCard.style.backgroundImage = mediaMode(state.right1Mode, "thumbnail") && imagePath
      ? `url(${JSON.stringify(imagePath)})` : "";
  }
  const thumbnail = $(".side-thumbnail");
  if (thumbnail) {
    const imagePath = currentThumbnail("right2", Math.max(0, rotating.indexOf("right2")));
    thumbnail.hidden = !mediaMode(state.right2Mode, "thumbnail") || !imagePath;
    if (imagePath && thumbnail.getAttribute("src") !== imagePath) thumbnail.src = imagePath;
  }
}

function startThumbnailRotation() {
  clearInterval(thumbnailTimer);
  renderThumbnails();
  if (!["right1", "right2"].some(slot => state[`${slot}Mode`] === "thumbnail")
      || mediaLibrary.thumbnails.length < 2) return;
  thumbnailTimer = setInterval(() => {
    const count = ["right1", "right2"].filter(slot => state[`${slot}Mode`] === "thumbnail").length;
    // When both slots use the entire library (currently two images), swap
    // the pair instead of leaving an apparently stopped slideshow.
    const step = count >= mediaLibrary.thumbnails.length ? 1 : count;
    thumbnailIndex = (thumbnailIndex + step) % mediaLibrary.thumbnails.length;
    renderThumbnails();
  }, state.interval);
}


// An already romanized player name is display-ready in both language modes.
// The member master may use nameEn for a country code (e.g. USA), not a name.
function isLatinName(value) {
  return window.JBSMembers?.isLatinName(value)
    ?? (/\p{Script=Latin}/u.test(String(value || "")) && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(String(value || "")));
}

const boardPresets = {
  japan: defaultJapanBoardColors,
  bansei: { topColor: "#5D2F47", bottomColor: "#ECECEC" },
  meijin: { topColor: "#56676C", bottomColor: "#ECECEC" },
  oui: { topColor: "#3B3F2F", bottomColor: "#ECECEC" },
  saiou: { topColor: "#595656", bottomColor: "#ECECEC" },
  kishino: { topColor: "#CF2933", bottomColor: "#ECECEC" }
};

const titleBoardPresets = {
  "日本選手権": "japan",
  "盤聖戦": "bansei",
  "名人戦": "meijin",
  "王位戦": "oui",
  "賽王戦": "saiou"
};

const titleEnglishPresets = {
  "日本選手権": "JAPAN OPEN",
  "盤聖戦": "BANSEI",
  "名人戦": "MEIJIN",
  "王位戦": "OUI",
  "賽王戦": "SAIO",
  "棋聖戦": "INVITATIONAL DOUBLES",
  "女王戦": "WOMEN'S CHAMPIONSHIP",
  "新鋭戦": "YOUTH CHAMPIONSHIP",
  "東京オープン": "TOKYO OPEN",
  "大阪オープン": "OSAKA OPEN",
  "名古屋オープン": "NAGOYA OPEN"
};

const titleThemePresets = {
  "日本選手権": "#3C3C3C",
  "盤聖戦": "#6B0D2F",
  "名人戦": "#6B670D",
  "王位戦": "#0D6B2F",
  "賽王戦": "#0D236B",
  "棋聖戦": "#6B230D",
  "女王戦": "#6B0D5B",
  "新鋭戦": "#0D676B",
  "大阪オープン": "#F8B62B",
  "東京オープン": "#009F40",
  "名古屋オープン": "#0C284D"
};

// Common is the authoritative tournament master.  These existing tables above
// remain as fallbacks when the shared brand script or JSON is unavailable.
function commonTournament(name) {
  const brand = window.JBSBrand;
  if (!brand || !brand.getConfig?.()) return null;
  return brand.getTournament(name);
}

// The JBS common master is the only authority for official edition numbers.
// Keep manually entered editions untouched unless the user selects an event
// again, or the current edition was previously populated from common.
function applyCommonEdition(name) {
  const brand = window.JBSBrand;
  if (!brand?.getConfig?.() || !name) return false;
  const edition = brand.getEdition(name);
  if (!edition) return false;
  const changed = state.edition !== edition || state.editionSource !== name;
  state.edition = edition;
  state.editionEn = englishEdition(edition);
  state.editionSource = name;
  return changed;
}
function applyPresetSelection(key, value) {
  const priorEnglish = roundEnglishFor(state.title, state.round);
  state[key] = value;
  $(`[data-field="${key}"]`).value = value;
  if (key === "title") {
    const shared = commonTournament(value);
    state.titleEn = shared?.nameEn || titleEnglishPresets[value] || "";
    $("[data-field=titleEn]").value = state.titleEn;
    state.editionSource = value;
    if (applyCommonEdition(value)) {
      $("[data-field=edition]").value = state.edition;
      $("[data-field=editionEn]").value = state.editionEn;
    }
    const themeColor = shared?.color || titleThemePresets[value];
    if (themeColor) {
      state.frameColor = themeColor;
      $$(`[data-field="frameColor"]`).forEach((input) => { input.value = themeColor; });
      $$(`[data-color-for="frameColor"]`).forEach((input) => { input.value = themeColor; });
    }
    state.themeSubColor = shared?.subColor || "";
    refreshRoundOptions();
    updateRoundEnglish(priorEnglish);
    const boardKey = titleBoardPresets[value];
    const boardPreset = boardPresets[boardKey];
    if (boardPreset) {
      state.boardPreset = boardKey;
      const boardSelect = $("[data-board-preset]");
      if (boardSelect) boardSelect.value = boardKey;
      Object.entries(boardPreset).forEach(([colorKey, colorValue]) => {
        state[colorKey] = colorValue;
        $$(`[data-field="${colorKey}"]`).forEach((input) => { input.value = colorValue; });
        $$(`[data-color-for="${colorKey}"]`).forEach((input) => { input.value = colorValue; });
      });
    }
  }
  if (key === "round") {
    updateRoundEnglish(priorEnglish, true);
  }
  render();
  persistState();
}

// Round names and translations use the shared tournament master.
function getRoundOptions(title) {
  const brand = window.JBSBrand;
  if (brand?.getConfig?.() && brand.getMatchRounds) {
    return brand.getMatchRounds(title).map(round => ({ ...round, name: splitDisplayRound(round.name).fullName }));
  }
  // No bracket-size assumptions while common is unavailable.
  return Object.entries(roundEnglishPresets).map(([name, nameEn]) => ({ name, nameEn }));
}

function splitDisplayRound(value) {
  if (window.JBSBrand?.splitMatchRound) return window.JBSBrand.splitMatchRound(value);
  const text = String(value || '').trim();
  const match = text.match(/^リーグ(?:ステージ)?\s*([1-8１-８]回戦)$/);
  if (!match) return { prefix: '', name: text, fullName: text };
  const name = match[1].replace(/[1-8]/g, digit => String.fromCharCode(0xff10 + Number(digit)));
  return { prefix: 'リーグステージ', name, fullName: 'リーグステージ' + name };
}

function roundEnglishFor(title, round) {
  const key = splitDisplayRound(round).fullName.normalize('NFKC');
  return getRoundOptions(title).find(option => option.name.normalize('NFKC') === key)?.nameEn || "";
}

function updateRoundEnglish(priorEnglish, force = false) {
  if (!force && state.roundEn && state.roundEn !== priorEnglish) return;
  state.roundEn = roundEnglishFor(state.title, state.round);
  const input = document.getElementById('roundEn');
  if (input) input.value = state.roundEn;
}

// Keep the native action selector at 選択; the adjacent text field holds the value.
function refreshRoundOptions() {
  const select = document.getElementById('roundPreset');
  if (!select) return;
  select.replaceChildren(new Option('選択', ''));
  getRoundOptions(state.title).forEach(round => select.add(new Option(round.name, round.name)));
  select.value = '';
}

function refreshTournamentOptions() {
  const select = document.getElementById('titlePreset');
  if (!select) return;
  const brand = window.JBSBrand;
  const names = brand?.getConfig?.() ? brand.getTournaments().map(entry => entry.name) : [];
  const available = names.length ? names : Object.keys(titleThemePresets);
  select.replaceChildren(new Option('選択', ''));
  available.forEach(name => select.add(new Option(name, name)));
  select.value = '';
}

async function loadCommonBrand() {
  if (!window.JBSBrand?.load) return;
  try {
    await window.JBSBrand.load();
    refreshTournamentOptions();
    refreshRoundOptions();
    // Auto-fill the initial placeholder and keep previously linked editions
    // current when the common master changes (including annual JST rollovers).
    // Do not overwrite custom editions restored from settings or JSON.
    const isAutoEdition = state.editionSource === state.title || state.edition === defaults.edition;
    if (isAutoEdition && applyCommonEdition(state.title)) {
      persistState();
      syncEditorFromState();
    } else {
      render();
    }
  } catch (error) {
    console.warn("JBS commonを取得できなかったため、既存の大会設定を使用します。", error);
  }
}

const roundEnglishPresets = {
  "決勝": "FINAL",
  "準決勝": "SEMIFINAL",
  "準々決勝": "QUARTERFINAL"
};

const ruleSlides = [
  {
    title: "バックギャモンとは？",
    lines: [
      "戦略性の高い「すごろく」です。",
      "🎲🎲を振って15枚のチェッカー(コマ)を進め、相手より先にすべてをゴールすれば得点となります。"
    ]
  },
  {
    title: "ルール① 進行方向",
    lines: [
      "🎲🎲の出目だけ、チェッカーをゴール方向へ進めます。",
      "逆方向には進めません。"
    ],
    note: "この試合では、手前(下)の選手は反時計回りに進み、ゴールは右下です。奥(上)の選手は時計回りに進み、ゴールは右上です。"
  },
  {
    title: "ルール② 出目の使い方",
    lines: [
      "🎲🎲は別々のチェッカーに使えます。",
      "1枚のチェッカーを2回動かすこともできます。"
    ],
    note: "6・5なら、2枚を6と5、または1枚を合計11進めます。1枚を2回動かす場合も、途中の着地点に止まれることが条件です。"
  },
  {
    title: "ルール③ ゾロ目",
    lines: [
      "🎲🎲がゾロ目なら、同じ目を4回使えます。",
      "1枚を4回、2枚を2回ずつなど、動かし方は自由に組み合わせられます。"
    ]
  },
  {
    title: "ルール④ ブロック",
    lines: [
      "同じマスにチェッカーを2枚以上重ねるとブロック(陣地)になります。",
      "相手はそのマスに止まれませんが、飛び越えることはできます。"
    ]
  },
  {
    title: "ルール⑤ ヒット",
    lines: [
      "相手が1枚だけいるマスに止まることで、そのチェッカーをヒット(攻撃)できます。",
      "ヒットされたチェッカーは、ボード中央の「バー」へ移動します。"
    ]
  },
  {
    title: "ルール⑥ エンター",
    lines: [
      "バーにチェッカーがある間は、ボードへの復帰が最優先です。",
      "🎲🎲に従い、相手側のインナー(ゴール側エリア)へ戻します。",
      "どの目でも入れない場合は、ダンス(1回休み)となります。"
    ]
  },
  {
    title: "ルール⑦ ベアイン",
    lines: [
      "ゴールの準備として、すべてのチェッカーを、自分のインナーへ集めます。",
      "ベアインが完了するまで、ゴールを始めることはできません。"
    ]
  },
  {
    title: "ルール⑧ ベアオフ",
    lines: [
      "ベアイン完了後、🎲🎲と同じマスのチェッカーをゴールさせていきます。"
    ],
    note: "該当マスに駒がなく、それより遠い駒もなければ、大きい目で最も遠い駒をゴールできます。"
  },
  {
    title: "ルール⑨ 得点",
    lines: [
      "ゴール完了時の相手の状況により得点が決まります。"
    ],
    note: "相手が1枚以上ゴールしていれば、シングル勝ち(1点)。1枚もゴールしていなければ、ギャモン勝ち(2点)。さらに相手がバー、または自分側インナーに残っていれば、バックギャモン勝ち(3点)となります。"
  },
  {
    title: "ルール⑩ ダブル",
    lines: [
      "🎲🎲を振る前に、得点を2倍にする提案ができます。",
      "相手はテイク(続行)か、パス(現在の点数で失点)を選べます。"
    ],
    note: "テイクした側はさらに2倍の提案をする「リダブル」ができます。"
  }
];

const query = new URLSearchParams(location.search);
const channel = ["1", "2", "3"].includes(query.get("channel")) ? query.get("channel") : "1";
const storageKey = channel === "1" ? "jbs-overlay-state" : `jbs-overlay-state-${channel}`;
const stateChannelName = `jbs-overlay-live-${channel}`;
const stateChannel = typeof BroadcastChannel === "function" ? new BroadcastChannel(stateChannelName) : null;

function encodeOutputState(value) {
  // Encode only non-default state values to keep portable OBS links short.
  const changed = Object.fromEntries(Object.entries(value).filter(([key, item]) =>
    Object.hasOwn(defaults, key) && JSON.stringify(item) !== JSON.stringify(defaults[key])));
  const bytes = new TextEncoder().encode(JSON.stringify(changed));
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeOutputState(value) {
  if (!value || value.length > 4000000) return null;
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  catch (_) {
    return null;
  }
}

// "state" remains supported for existing links; "s" is a compact snapshot.
const embeddedState = window.__jbsCompressedSnapshot
  ?? decodeOutputState(query.get("s") || query.get("state"));
const fromQuery = Object.fromEntries([...query.entries()].filter(([key]) => Object.hasOwn(defaults, key)));
if ("sponsors" in fromQuery) fromQuery.sponsors = fromQuery.sponsors !== "false";
if ("sponsors2" in fromQuery) fromQuery.sponsors2 = fromQuery.sponsors2 !== "false";
if ("personal" in fromQuery) fromQuery.personal = fromQuery.personal !== "false";
if ("playerPhoto" in fromQuery) fromQuery.playerPhoto = fromQuery.playerPhoto !== "false";
if ("guide" in fromQuery) fromQuery.guide = fromQuery.guide !== "false";
if ("video" in fromQuery) fromQuery.video = fromQuery.video !== "false";
if ("rules" in fromQuery) fromQuery.rules = fromQuery.rules !== "false";
if ("interval" in fromQuery) fromQuery.interval = Number(fromQuery.interval) || defaults.interval;

// Old compact snapshots omit fields equal to the historical defaults.
let state = normalizeLegacyMediaModes({ ...(embeddedState ? defaults : {}), ...(embeddedState || {}), ...fromQuery });
if (!state.right1Mode) state.right1Mode = "title";
let sponsorIndex = 0;
let sponsorTimer;
let languageTimer;
let ruleTimer;
let languageMode = "ja";
let ruleIndex = 0;
let fitFrame;
let lastStoredState = embeddedState ? null : readLocal(storageKey);
let storageWarning = false;
const savedSettingsKey = "jbs-overlay-saved-settings";
let pendingThumbnailTransfer = null;

// One-time handoff to the separately opened YouTube thumbnail editor.
addEventListener("message", (event) => {
  const handoff = pendingThumbnailTransfer;
  if (!handoff || event.origin !== handoff.origin || event.source !== handoff.popup
    || event.data?.type !== "jbs-thumbnail-ready" || event.data.token !== handoff.token) return;
  pendingThumbnailTransfer = null;
  handoff.popup.postMessage({
    type: "jbs-overlay-thumbnail-data",
    token: handoff.token,
    fields: handoff.fields
  }, handoff.origin);
});

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function persistState() {
  const serialized = JSON.stringify(state);
  try {
    localStorage.setItem(storageKey, serialized);
    lastStoredState = serialized;
    storageWarning = false;
  } catch (error) {
    console.warn('作業内容を保存できませんでした。JSON出力で保存してください。', error);
    if (!storageWarning && !document.body.classList.contains('output-page')) {
      storageWarning = true;
      alert('作業内容を自動保存できません。JSON出力で控えを保存してください。配信表示は継続します。');
    }
  }
  // A quota or private-mode failure must not stop the live output.
  try { stateChannel?.postMessage({ type: "state", state }); }
  catch (error) { console.warn('配信への同期に失敗しました。', error); }
}

function applyExternalState(nextState) {
  if (!nextState || typeof nextState !== "object" || Array.isArray(nextState)) return;
  invalidatePhotos();
  state = normalizeLegacyMediaModes(nextState);
  if (!state.right1Mode) state.right1Mode = "title";
  syncEditorFromState();
}

stateChannel?.addEventListener("message", (event) => {
  if (event.data?.type === "state") applyExternalState(event.data.state);
});

addEventListener("storage", (event) => {
  if (event.key !== storageKey || !event.newValue) return;
  lastStoredState = event.newValue;
  try { applyExternalState(JSON.parse(event.newValue)); }
  catch (_) { /* ignore malformed shared state */ }
});

function fitStage() {
  const wrap = $(".stage-wrap");
  const stage = $(".stage");
  if (!wrap || !stage || document.body.classList.contains("output-page")) return;

  // Fit the editor preview to BOTH the available width and viewport height.
  // The broadcast output stays fixed at its original 1920 × 1080 pixels.
  const shell = $(".stage-shell");
  const controls = $(".control-panel");
  if (!shell || !controls) return;
  const shellStyle = getComputedStyle(shell);
  const horizontalPadding = (parseFloat(shellStyle.paddingLeft) || 0) +
    (parseFloat(shellStyle.paddingRight) || 0);
  const verticalPadding = (parseFloat(shellStyle.paddingTop) || 0) +
    (parseFloat(shellStyle.paddingBottom) || 0);
  // The preview limit, width ratio, and safety margin come from the CSS
  // design tokens instead of repeating their values in JavaScript.
  const design = getComputedStyle(document.documentElement);
  const previewMaxWidth = parseFloat(design.getPropertyValue("--width-content-max"));
  const previewRatio = parseFloat(design.getPropertyValue("--width-editor-preview")) / 100;
  const viewportGap = parseFloat(design.getPropertyValue("--space-12"));
  const maxWidth = Math.min(previewMaxWidth,
    Math.max(1, shell.clientWidth - horizontalPadding) * previewRatio);
  const viewportHeight = window.visualViewport?.height || window.innerHeight;
  const availableHeight = viewportHeight - controls.getBoundingClientRect().bottom -
    verticalPadding - viewportGap;
  // Keep an accessible minimum on very small screens; the page can scroll.
  const fittedWidth = Math.min(maxWidth, Math.max(360, availableHeight * STAGE_WIDTH / STAGE_HEIGHT));
  wrap.style.width = `${fittedWidth}px`;
  const scale = fittedWidth / STAGE_WIDTH;
  stage.style.transform = `scale(${scale})`;
  wrap.style.height = `${STAGE_HEIGHT * scale}px`;
}

function hexToRgb(hex) {
  const value = hex.replace("#", "");
  return {
    r: parseInt(value.slice(0, 2), 16),
    g: parseInt(value.slice(2, 4), 16),
    b: parseInt(value.slice(4, 6), 16)
  };
}

function luminance(r, g, b) {
  const channel = (value) => {
    const component = value / 255;
    return component <= 0.04045
      ? component / 12.92
      : ((component + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastText(hex) {
  // Threshold and ink colors are centrally maintained by common.
  const shared = window.JBSBrand?.getTextColor(hex);
  if (shared) return shared;
  // Emergency fallback only when the shared library itself is unavailable.
  const { r, g, b } = hexToRgb(hex);
  return luminance(r, g, b) > 0.26 ? "#000000" : "#FFFFFF";
}

function ordinal(number) {
  const remainder100 = number % 100;
  if (remainder100 >= 11 && remainder100 <= 13) return `${number}th`;
  const suffix = { 1: "st", 2: "nd", 3: "rd" }[number % 10] || "th";
  return `${number}${suffix}`;
}

function englishEdition(value) {
  const normalized = value.replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xFEE0));
  const match = normalized.match(/^(.*?)第\s*(\d+)\s*(?:回|期)(.*)$/);
  if (!match) return "";
  const prefix = match[1].trim();
  const suffix = match[3].trim();
  return [prefix, ordinal(Number(match[2])), suffix].filter(Boolean).join(" ");
}

// Uploaded images are small, persistent data URLs so the editor, saved settings,
// JSON import/export and the same-browser output page use the same photo.
function playerPhotoSource(side) {
  return state[`${side}Photo`] || memberPhotoByName.get(state[`${side}Name`]) || defaultPlayerPhoto;
}

function setPlayerPhotoImage(image, requestedSrc) {
  if (!image) return;
  if (!image.dataset.photoErrorBound) {
    image.addEventListener("error", () => {
      if (!image.src.endsWith(`/${defaultPlayerPhoto}`)) image.src = defaultPlayerPhoto;
    });
    image.dataset.photoErrorBound = "true";
  }
  if (image.dataset.requestedSrc === requestedSrc) return;
  image.dataset.requestedSrc = requestedSrc;
  image.src = requestedSrc;
}

function updatePlayerPhotoImages() {
  ["top", "bottom"].forEach((side) => {
    const source = playerPhotoSource(side);
    setPlayerPhotoImage($(`.personal-video.${side} .personal-photo`), source);
    setPlayerPhotoImage($(`[data-photo-for="${side}"] .player-photo-preview`), source);
  });
}

async function encodePlayerPhoto(file) {
  if (!file.type.startsWith("image/")) throw new Error("画像ファイルを選択してください。");
  const objectUrl = URL.createObjectURL(file);
  try {
    const source = new Image();
    source.src = objectUrl;
    await source.decode();
    if (!source.naturalWidth || !source.naturalHeight) throw new Error("画像を読み込めませんでした。");
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 512;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("画像を処理できませんでした。");
    const size = Math.min(source.naturalWidth, source.naturalHeight);
    context.drawImage(source,
      (source.naturalWidth - size) / 2, (source.naturalHeight - size) / 2, size, size,
      0, 0, 512, 512);
    const webp = canvas.toDataURL("image/webp", 0.8);
    // JPEG is a compact fallback for browsers without WebP canvas encoding.
    return webp.startsWith("data:image/webp,") || webp.startsWith("data:image/webp;")
      ? webp : canvas.toDataURL("image/jpeg", 0.8);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function bindPlayerPhotoUploads() {
  $$('[data-photo-for]').forEach((button) => {
    const side = button.dataset.photoFor;
    const picker = $(`[data-photo-file="${side}"]`);
    if (!picker) return;
    button.addEventListener("click", () => picker.click());
    picker.addEventListener("change", async () => {
      const file = picker.files?.[0];
      picker.value = "";
      if (!file) return;
      const key = `${side}Photo`;
      const request = ++photoEpoch[side];
      try {
        const photo = await encodePlayerPhoto(file);
        if (request !== photoEpoch[side]) return;
        state[key] = photo;
        persistState();
        render();
      } catch (error) {
        if (request !== photoEpoch[side]) return;
        render();
        alert(`選手写真を設定できませんでした。${error?.message || "別の画像をお試しください。"}`);
      }
    });
  });
}

function effectiveRightModes() {
  const right3 = state.right3Mode || "sponsors";
  const right4 = right3 === "rules34" ? "rules34" : (state.right4Mode || "none");
  const right5 = right4 === "rules45" ? "rules45" : (state.right5Mode || "none");
  return { right3, right4, right5 };
}

function render() {
  const stage = $(".stage");
  if (!stage) return;
  if (state.rules && state.sponsors2) state.sponsors2 = false;
  // Latin-script player names already match the English display name.
  // Keep the member master's country code, but disable editing that field.
  updateEnglishFields();
  stage.style.setProperty("--frame-color", state.frameColor);
  stage.classList.toggle("personal-mode", state.personal);
  stage.classList.toggle("player-photo-mode", state.playerPhoto);
  stage.dataset.right1Mode = mediaMode(state.right1Mode, "thumbnail") ? "thumbnail" : (state.right1Mode || "title");
  stage.dataset.right2Mode = mediaMode(state.right2Mode, "thumbnail") ? "thumbnail" : (state.right2Mode || "none");
  const modes = effectiveRightModes();
  stage.dataset.right3Mode = modes.right3;
  stage.dataset.right4Mode = modes.right4;
  stage.dataset.right5Mode = modes.right5;
  stage.dataset.rulesLocation = modes.right3 === "rules34" ? "34" : modes.right4 === "rules45" ? "45" : "";
  const [minGuideGap, maxGuideGap] = guideBounds.guideVerticalGap;
  const guideVerticalGap = Math.min(maxGuideGap, Math.max(minGuideGap, Number(state.guideVerticalGap) || 0));
  const guideStart12 = Number(state.guideStart12) || 0;
  const guideStart6 = Number(state.guideStart6) || 0;
  const guideGoalStart = Number(state.guideGoalStart) || 0;
  const guidePointGap = Math.max(20, Number(state.guidePointGap) || 20);
  const guideLeft = guideStart12 - guidePointGap / 2;
  const guideGoalWidth = parseFloat(getComputedStyle(stage).getPropertyValue("--guide-goal-width"));
  stage.style.setProperty("--guide-vertical-gap", `${guideVerticalGap}px`);
  stage.style.setProperty("--guide-left", `${guideLeft}px`);
  stage.style.setProperty("--guide-width", `${Math.max(guideGoalWidth, guideGoalStart + guideGoalWidth - guideLeft)}px`);
  stage.style.setProperty("--guide-half-width", `${guidePointGap * 6}px`);
  stage.style.setProperty("--guide-second-left", `${guideStart6 - guideLeft - guidePointGap / 2}px`);
  stage.style.setProperty("--guide-goal-left", `${guideGoalStart - guideLeft}px`);
  const frameInk = contrastText(state.frameColor);
  stage.style.setProperty("--frame-ink", frameInk);
  stage.style.setProperty("--frame-shadow", frameInk === "#000000" ? "transparent" : "rgba(0,0,0,.42)");
  const metallicBackground = PANEL_GRADIENTS[state.panelMode];
  stage.style.setProperty("--panel-background", metallicBackground || state.panelColor);
  const panelInk = metallicBackground ? "#11100d" : contrastText(state.panelColor);
  stage.style.setProperty("--panel-ink", panelInk);
  const automaticEditionEn = englishEdition(state.edition);
  if (automaticEditionEn) {
    state.editionEn = automaticEditionEn;
    const editionEnInput = $("[data-field=editionEn]");
    if (editionEnInput) editionEnInput.value = automaticEditionEn;
  }
  const shown = (key) => {
    const original = state[key];
    const isPlayerName = key === "topName" || key === "bottomName";
    if (isPlayerName && isLatinName(original)) return original;
    return state.english && languageMode === "en" ? (state[`${key}En`] || original) : original;
  };
  $("[data-output=edition]").textContent = shown("edition");
  const titleOutput = $("[data-output=title]");
  const shownTitle = shown("title");
  titleOutput.replaceChildren();
  const twoLineEnglishTitles = ["INVITATIONAL DOUBLES", "WOMEN'S CHAMPIONSHIP", "YOUTH CHAMPIONSHIP"];
  const isTwoLineEnglishTitle = languageMode === "en" && twoLineEnglishTitles.includes(shownTitle.toUpperCase());
  titleOutput.classList.toggle("is-two-line-title", isTwoLineEnglishTitle);
  const titleParts = isTwoLineEnglishTitle ? shownTitle.split(" ") : [shownTitle];
  titleParts.forEach((titlePart, titlePartIndex) => {
    if (titlePartIndex > 0) titleOutput.append(document.createElement("br"));
    titlePart.split(/(INVITATIONAL|CHAMPIONSHIP)/gi).filter(Boolean).forEach((part) => {
    if (/^(INVITATIONAL|CHAMPIONSHIP)$/i.test(part)) {
      const compactWord = document.createElement("span");
      compactWord.className = "compact-title-word";
      compactWord.textContent = part;
      titleOutput.append(compactWord);
    } else {
      titleOutput.append(document.createTextNode(part));
    }
    });
  });
  $("[data-output=game]").textContent = state.english && languageMode === "en"
    ? "BACKGAMMON"
    : state.game;
  const roundOutput = $("[data-output=round]");
  const shownRound = shown("round");
  const displayRound = splitDisplayRound(shownRound);
  roundOutput.replaceChildren();
  if (displayRound.prefix) {
    const prefix = document.createElement('span');
    prefix.className = 'round-prefix';
    prefix.textContent = displayRound.prefix;
    roundOutput.append(prefix);
  }
  roundOutput.append(document.createTextNode(displayRound.name));
  const isFinal = state.round.trim() === "決勝" || shownRound.trim().toUpperCase() === "FINAL";
  // One stage-level color drives both the original and mirrored right2 panel.
  stage.style.setProperty("--round-text-color", isFinal
    ? (panelInk.toUpperCase() === "#FFFFFF" ? "#FF6670" : "#CF2933")
    : panelInk);
  $("[data-output=topName]").textContent = shown("topName");
  $("[data-output=bottomName]").textContent = shown("bottomName");
  $(".player-dot.top").style.setProperty("--player-color", state.topColor);
  $(".player-dot.bottom").style.setProperty("--player-color", state.bottomColor);
  const topGuide = $(".point-guide.top");
  const bottomGuide = $(".point-guide.bottom");
  // Only goal labels carry the corresponding player's opaque color.
  topGuide.style.setProperty("--guide-goal-ink", contrastText(state.topColor));
  topGuide.style.setProperty("--guide-goal-background", state.topColor);
  bottomGuide.style.setProperty("--guide-goal-ink", contrastText(state.bottomColor));
  bottomGuide.style.setProperty("--guide-goal-background", state.bottomColor);
  $$(".point-guide").forEach((guide) => { guide.hidden = !state.guide; });
  const guideFields = $(".guide-fields");
  if (guideFields) guideFields.hidden = !state.guide;
  $(".sponsor-rail").hidden = !state.sponsors;
  $(".sponsor-secondary").hidden = !state.sponsors2;
  const titleFields = $(".title-fields");
  if (titleFields) {
    // Keep the entire row in place; either title slot enables editing.
    // Other modes disable inputs without clearing values or moving the preview.
    const titleActive = ["right1Mode", "right2Mode"].some((key) => state[key] === "title");
    titleFields.hidden = false;
    titleFields.classList.toggle("jbsui-inactive", !titleActive);
    titleFields.setAttribute("aria-disabled", String(!titleActive));
    titleFields.querySelectorAll("input, select").forEach((control) => {
      control.disabled = !titleActive;
    });
  }
  const titleCard = $(".stage > .title-card");
  if (titleCard) titleCard.hidden = (state.right1Mode || "title") === "none";
  // Right2 has its own 480x270 panel. Mirror the current tournament content
  // (including text coloring and English display) without mutating right1.
  const right2Title = $(".title-card-right2");
  if (titleCard && right2Title) {
    right2Title.replaceChildren(...Array.from(titleCard.children, node => node.cloneNode(true)));
  }
  const panelActive = ["right1Mode", "right2Mode"].some((key) => state[key] === "title");
  const panelField = $(".panel-color-field");
  if (panelField) {
    const colorEditable = panelActive && state.panelMode === "solid";
    panelField.classList.toggle("jbsui-inactive", !panelActive);
    panelField.classList.toggle("is-gradient", Boolean(metallicBackground));
    // Match the actual tournament panel's gold/silver/bronze gradient exactly.
    panelField.style.setProperty("--color-swatch-background", metallicBackground || state.panelColor);
    panelField.setAttribute("aria-disabled", String(!panelActive));
    // The mode dropdown remains available whenever a tournament panel is shown.
    // Only the color picker and hex field are disabled for metallic presets.
    panelField.querySelectorAll("input, select").forEach((control) => {
      control.disabled = control.id === "panelMode" ? !panelActive : !colorEditable;
    });
  }
  renderThumbnails();
  $$(".personal-video").forEach((area) => { area.hidden = !(state.personal || state.playerPhoto); });
  updatePlayerPhotoImages();
  $(".side-video-window").hidden = !["reference", "thumbnail"].includes(stage.dataset.right2Mode);
  $(".rules-panel").hidden = !stage.dataset.rulesLocation;
  $(".sponsor-rail").hidden = !mediaMode(modes.right3, "sponsor");
  $(".sponsor-secondary").hidden = ![modes.right4, modes.right5].some(mode => mediaMode(mode, "sponsor"));
  ["right3", "right4", "right5"].forEach((slot, index) => {
    const placeholder = $(`.slot-reference-${index + 3}`);
    if (placeholder) placeholder.hidden = modes[slot] !== "reference";
  });
  $$("[data-secondary-ad-slot]").forEach((slot, index) => {
    slot.hidden = !mediaMode(index === 0 ? modes.right4 : modes.right5, "sponsor");
  });
  // A rule panel occupies two adjacent slots; the covered selector is shown
  // with the same choice but disabled, while its previous selection is kept.
  [["right4Mode", modes.right4, modes.right3 === "rules34"],
   ["right5Mode", modes.right5, modes.right4 === "rules45"]].forEach(([id, visibleMode, locked]) => {
    const select = document.getElementById(id);
    if (select) {
      select.disabled = locked;
      if (select.value !== visibleMode) select.value = visibleMode;
    }
  });
  const primaryFixed = $(".primary-fixed-ad");
  const fixedRight3 = fixedMediaPath(state.right3Mode, "sponsor");
  if (primaryFixed) {
    primaryFixed.hidden = !fixedRight3;
    if (fixedRight3 && primaryFixed.getAttribute("src") !== fixedRight3) primaryFixed.src = fixedRight3;
  }
  const sponsorTrack = $(".sponsor-rail .sponsor-track");
  if (sponsorTrack) sponsorTrack.hidden = Boolean(fixedRight3);
  const sponsors2Toggle = $("[data-field=sponsors2]");
  const rulesToggle = $("[data-field=rules]");
  const personalToggle = $("[data-field=personal]");
  const playerPhotoToggle = $("[data-field=playerPhoto]");
  if (sponsors2Toggle) sponsors2Toggle.disabled = Boolean(state.rules);
  if (rulesToggle) rulesToggle.disabled = Boolean(state.sponsors2);
  if (personalToggle) personalToggle.disabled = Boolean(state.playerPhoto);
  if (playerPhotoToggle) playerPhotoToggle.disabled = Boolean(state.personal);
  rotateSponsor(sponsorIndex);
  cancelAnimationFrame(fitFrame);
  fitFrame = requestAnimationFrame(fitTitleTexts);
}

function fitTitleTexts() {
  $$('[data-output="edition"], [data-output="title"], [data-output="game"], [data-output="round"], [data-output="topName"], [data-output="bottomName"]').forEach((text) => {
    const inTitleCard = Boolean(text.closest(".title-card"));
    if (inTitleCard) text.style.letterSpacing = "";
    text.style.transform = inTitleCard ? "translate(-50%, -50%)" : "none";
    const parentStyle = getComputedStyle(text.parentElement);
    const available = text.parentElement.clientWidth
      - parseFloat(parentStyle.paddingLeft || 0)
      - parseFloat(parentStyle.paddingRight || 0);
    let width = text.offsetWidth;
    if (inTitleCard && width > available) {
      text.style.letterSpacing = "0em";
      width = text.offsetWidth;
    }
    const scale = width > available && width > 0 ? available / width : 1;
    text.style.transform = inTitleCard
      ? `translate(-50%, -50%) scaleX(${scale})`
      : `scaleX(${scale})`;
  });
}

function rotateSponsor(index) {
  const cards = $$(".sponsor-track .sponsor-card:not(.sponsor-clone)");
  if (!cards.length) return;
  const track = $(".sponsor-track");
  const fixedAllVisible = getActiveSponsorSlotCount() >= cards.length;
  if (fixedAllVisible) index = 0;
  const nextIndex = ((index % cards.length) + cards.length) % cards.length;
  const loopsForward = index >= cards.length && index > sponsorIndex;
  if (loopsForward) {
    track.style.transform = `translateX(-${index * 100}%)`;
    track.addEventListener("transitionend", () => {
      track.style.transition = "none";
      track.style.transform = "translateX(0)";
      track.offsetWidth;
      track.style.transition = "";
    }, { once: true });
  } else {
    track.style.transform = `translateX(-${nextIndex * 100}%)`;
  }
  sponsorIndex = nextIndex;
  rotateSecondarySponsors(nextIndex, loopsForward, index);
}

function getActiveSponsorSlotCount() {
  const modes = effectiveRightModes();
  return [modes.right3, modes.right4, modes.right5]
    .filter(mode => mode === "sponsors").length;
}

function setupSecondarySponsors(index = sponsorIndex) {
  const cards = $$(".sponsor-track .sponsor-card:not(.sponsor-clone)");
  if (!cards.length) return;
  const modes = effectiveRightModes();
  const activeSlots = [modes.right3, modes.right4, modes.right5];
  $$('[data-secondary-ad-slot]').forEach((slot, slotIndex) => {
    const mode = slotIndex === 0 ? modes.right4 : modes.right5;
    const fixed = fixedMediaPath(mode, "sponsor");
    if (fixed) {
      const image = document.createElement("img");
      image.className = "secondary-fixed-ad";
      image.src = fixed;
      image.alt = "固定広告";
      slot.replaceChildren(image);
      return;
    }
    if (mode !== "sponsors") {
      slot.replaceChildren();
      return;
    }
    const secondaryTrack = document.createElement("div");
    secondaryTrack.className = "secondary-sponsor-track";
    const slotOffset = activeSlots.slice(0, slotIndex + 1).filter(value => value === "sponsors").length;
    const orderedCards = cards.map((_, cardIndex) => cards[(cardIndex + slotOffset) % cards.length]);
    orderedCards.forEach((source) => {
      const card = source.cloneNode(true);
      card.classList.remove("sponsor-clone");
      card.removeAttribute("aria-hidden");
      secondaryTrack.append(card);
    });
    const cloneCount = Math.max(1, getActiveSponsorSlotCount());
    orderedCards.slice(0, cloneCount).forEach((source) => {
      const loopClone = source.cloneNode(true);
      loopClone.classList.add("sponsor-clone");
      loopClone.setAttribute("aria-hidden", "true");
      secondaryTrack.append(loopClone);
    });
    secondaryTrack.style.transition = "none";
    secondaryTrack.style.transform = `translateX(-${index * 100}%)`;
    slot.replaceChildren(secondaryTrack);
    secondaryTrack.offsetWidth;
    secondaryTrack.style.transition = "";
  });
}

function rotateSecondarySponsors(index, loopsForward, rawIndex) {
  $$(".secondary-sponsor-track").forEach((track) => {
    if (loopsForward) {
      track.style.transform = `translateX(-${rawIndex * 100}%)`;
      track.addEventListener("transitionend", () => {
        track.style.transition = "none";
        track.style.transform = `translateX(-${index * 100}%)`;
        track.offsetWidth;
        track.style.transition = "";
      }, { once: true });
    } else {
      track.style.transform = `translateX(-${index * 100}%)`;
    }
  });
}

function buildSponsorCards() {
  const track = $(".sponsor-track");
  if (!track) return;
  const cards = mediaLibrary.ads.map(ad => {
    const card = document.createElement("article");
    card.className = "sponsor-card sponsor-image-card";
    const image = document.createElement("img");
    image.className = "sponsor-image";
    image.src = ad.path;
    image.alt = ad.name;
    image.decoding = "async";
    card.append(image);
    return card;
  });
  if (!cards.length) {
    const fallback = document.createElement("article");
    fallback.className = "sponsor-card sponsor-fallback";
    const logo = document.createElement("img");
    logo.className = "sponsor-fallback-logo";
    logo.src = "assets/ads/jbs-logo.png";
    logo.alt = "JBSロゴ";
    fallback.append(logo);
    cards.push(fallback);
  }
  track.replaceChildren(...cards);
  sponsorIndex = 0;
}

async function loadSponsorImages() {
  try {
    const ads = await fetchJson(`ads.json?v=${Date.now()}`);
    if (!Array.isArray(ads)) return;
    mediaLibrary.ads = validateMediaEntries(
      ads.filter(ad => typeof ad?.image === "string").map(ad => ({ path: ad.image })), "ads");
    buildSponsorCards();
    updateMediaOptions();
  } catch (_) {
    /* ads.json が未配置の場合は元のJBSロゴを使用 */
  }
}

function startRotation() {
  clearInterval(sponsorTimer);
  const track = $(".sponsor-track");
  if (track) {
    track.querySelectorAll(".sponsor-clone").forEach((clone) => clone.remove());
    const cards = [...track.querySelectorAll(".sponsor-card")];
    const cloneCount = Math.max(1, getActiveSponsorSlotCount());
    cards.slice(0, cloneCount).forEach((first) => {
      const clone = first.cloneNode(true);
      clone.classList.add("sponsor-clone");
      clone.setAttribute("aria-hidden", "true");
      track.append(clone);
    });
  }
  setupSecondarySponsors(sponsorIndex);
  const cardCount = $$(".sponsor-track .sponsor-card:not(.sponsor-clone)").length;
  if (!getActiveSponsorSlotCount() || getActiveSponsorSlotCount() >= cardCount) {
    sponsorIndex = 0;
    rotateSponsor(0);
    return;
  }
  const step = Math.max(1, getActiveSponsorSlotCount());
  sponsorTimer = setInterval(() => rotateSponsor(sponsorIndex + step), state.interval);
}

function updateEnglishFields() {
  document.querySelectorAll(".english-input").forEach((input) => { input.hidden = !state.english; });
  for (const side of ["top", "bottom"]) {
    const input = document.getElementById(`${side}NameEn`);
    if (input) input.disabled = Boolean(state.english && isLatinName(state[`${side}Name`]));
  }
}

function startLanguageRotation() {
  clearInterval(languageTimer);
  languageMode = state.english ? "en" : "ja";
  render();
  if (!state.english) return;
  languageTimer = setInterval(() => {
    languageMode = languageMode === "ja" ? "en" : "ja";
    render();
  }, 60000);
}

function rotateRule(index) {
  const slide = ruleSlides[((index % ruleSlides.length) + ruleSlides.length) % ruleSlides.length];
  const panel = $(".rules-slide");
  if (!slide || !panel) return;
  ruleIndex = ((index % ruleSlides.length) + ruleSlides.length) % ruleSlides.length;
  $("[data-rule-title]").textContent = slide.title;
  const copy = $("[data-rule-copy]");
  const paragraph = document.createElement("p");
  slide.lines.forEach((line, lineIndex) => {
    if (lineIndex > 0) {
      paragraph.append(slide.breakBefore?.includes(lineIndex)
        ? document.createElement("br")
        : document.createTextNode("　"));
    }
    paragraph.append(document.createTextNode(line));
  });
  copy.replaceChildren(paragraph);
  const note = $("[data-rule-note]");
  note.replaceChildren();
  note.classList.toggle("is-multiline", Boolean(slide.noteMultiline));
  if (slide.note) {
    const noteText = document.createElement("span");
    noteText.className = "rules-note-text";
    noteText.textContent = slide.note;
    note.append(noteText);
  }
  note.hidden = !slide.note;
  panel.classList.toggle("is-dense", Boolean(slide.note) || slide.lines.length > 2);
  panel.classList.remove("is-entering");
  requestAnimationFrame(() => {
    panel.classList.add("is-entering");
    const title = $("[data-rule-title]");
    title.style.transform = "none";
    const available = panel.clientWidth - 56;
    const scale = title.scrollWidth > available ? available / title.scrollWidth : 1;
    title.style.transform = `scaleX(${scale})`;
    fitRuleSlide(panel);
  });
}

function fitRuleSlide(panel) {
  panel.style.setProperty("--rule-body-size", "28px");
  panel.style.setProperty("--rule-note-size", "20px");
}

function startRuleRotation() {
  clearInterval(ruleTimer);
  rotateRule(ruleIndex);
  ruleTimer = setInterval(() => rotateRule(ruleIndex + 1), 30000);
}

function readSavedSettings() {
  try {
    const entries = JSON.parse(localStorage.getItem(savedSettingsKey));
    return Array.isArray(entries) ? entries.filter(entry => entry && typeof entry.state === 'object' && entry.state && !Array.isArray(entry.state)) : [];
  }
  catch (_) { return []; }
}

function downloadJson() {
  const payload = { version: 1, exportedAt: new Date().toISOString(), state: { ...state } };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.download = JBSNaming.makeFileName({ prefix: "配信盤面", ...state });
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function importJsonFile(file) {
  if (!file) return;
  try {
    if (file.size > 4000000) throw new Error('Settings file too large');
    const parsed = JSON.parse(await file.text());
    const imported = parsed?.state && typeof parsed.state === "object" ? parsed.state : parsed;
    if (!imported || typeof imported !== "object" || Array.isArray(imported)) throw new Error();
    const allowed = sanitizeState(imported, true);
    invalidatePhotos();
    state = normalizeLegacyMediaModes(allowed);
    persistState();
    syncEditorFromState();
  }
  catch (_) {
    alert("JSON設定を読み込めませんでした。配信盤面から出力したJSONファイルを選択してください。");
  }
}

function applyMemberSelection(side, value, option) {
  pendingTypedMembers[side] = null;
  photoEpoch[side]++;
  state[side + 'Name'] = value;
  state[side + 'NameEn'] = option?.dataset.nameEn || '';
  state[side + 'Photo'] = '';
  const nameInput = document.getElementById(side + 'Name');
  if (nameInput.value !== value) nameInput.value = value;
  document.getElementById(side + 'NameEn').value = state[side + 'NameEn'];
  persistState();
  render();
}

function matchTypedMember(side, name, { retry = false } = {}) {
  const select = document.getElementById(side + 'Member');
  if (!select) return false;
  if (retry) {
    const pending = pendingTypedMembers[side];
    if (!pending || pending.name !== name || pending.epoch !== photoEpoch[side]) return false;
  }
  const option = window.JBSMembers?.findNameOption?.(select, name);
  pendingTypedMembers[side] = null;
  if (option) {
    applyMemberSelection(side, option.value, option);
    return true;
  }
  if (!retry && name.trim() && select.options.length <= 1) {
    pendingTypedMembers[side] = { name, epoch: photoEpoch[side] };
  }
  return false;
}

async function loadMembers() {
  const selects = document.querySelectorAll('[data-member-for]');
  try {
    if (!window.JBSMembers) throw new Error('Shared member library unavailable');
    const members = await JBSMembers.load();
    memberPhotoByName.clear();
    members.forEach(member => {
      const photoUrl = JBSMembers.photoUrl(member, { fallback: true });
      if (photoUrl) memberPhotoByName.set(member.nameJa, photoUrl);
    });
    selects.forEach((select) => {
      select.replaceChildren(new Option('選択', ''));
      members.forEach((member) => {
        const option = new Option(member.nameJa, member.nameJa);
        option.dataset.nameEn = member.nameEn;
        select.add(option);
      });
      const side = select.dataset.memberFor;
      JBSUI.bindPresetSelect(select, (value, selectedOption) => {
        applyMemberSelection(side, value, selectedOption);
      });
      matchTypedMember(side, state[side + 'Name'], { retry: true });
    });
    render();
  }
  catch (_) {
    selects.forEach((select) => {
      select.title = '選手一覧を取得できませんでした。直接入力してください。';
    });
  }
}
function syncEditorFromState() {
  $$('[data-field]').forEach((input) => {
    const key = input.dataset.field;
    if (!(key in state)) return;
    if (input.type === "checkbox") input.checked = Boolean(state[key]);
    else input.value = state[key];
  });
  $$('[data-color-for]').forEach((input) => {
    const key = input.dataset.colorFor;
    if (key in state) input.value = state[key];
  });
  const boardSelect = $("[data-board-preset]");
  if (boardSelect) boardSelect.value = state.boardPreset || "";
  refreshRoundOptions();
  updateEnglishFields();
  updateMediaOptions();
  startLanguageRotation();
  startRotation();
  startThumbnailRotation();
  render();
}

function renderSavedSettings() {
  const container = $("#savedSettings");
  if (!container) return;
  const entries = readSavedSettings();
  container.replaceChildren();
  if (!entries.length) {
    const empty = document.createElement("p");
    empty.className = "jbsui-saved-settings-empty";
    empty.textContent = "保存された設定はありません。";
    container.append(empty);
    return;
  }
  entries.forEach((entry) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "jbsui-saved-setting";
    button.textContent = JBSNaming.formatSavedLabel({ savedAt: entry.savedAt, ...entry.state });
    button.addEventListener("click", () => {
      invalidatePhotos();
      state = normalizeLegacyMediaModes(entry.state);
      persistState();
      syncEditorFromState();
      $("#settingsDialog").close();
    });
    container.append(button);
  });
}

function bindEditor() {
  const boardSelect = $("[data-board-preset]");
  if (boardSelect) boardSelect.value = state.boardPreset || "";

  $$('[data-field]').forEach((input) => {
    const key = input.dataset.field;
    input.value = state[key];
    if (input.type === "checkbox") input.checked = Boolean(state[key]);
    let composingName = false;
    const memberSide = key === "topName" ? "top" : key === "bottomName" ? "bottom" : null;
    if (memberSide) {
      input.addEventListener("compositionstart", () => {
        composingName = true;
        photoEpoch[memberSide]++;
        pendingTypedMembers[memberSide] = null;
      });
      input.addEventListener("compositionend", () => {
        composingName = false;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    input.addEventListener("input", event => {
      if (key === "guideVerticalGap" && (input.value === "" || !input.validity.valid)) return;
      const value = input.type === "checkbox" ? input.checked : key === "guideVerticalGap" ? input.valueAsNumber : input.value;
      if (input.classList.contains("hex-input") && !/^#[0-9a-fA-F]{6}$/.test(value)) return;
      const priorEnglish = (key === "title" || key === "round") ? roundEnglishFor(state.title, state.round) : "";
      if (memberSide) {
        photoEpoch[memberSide]++;
        pendingTypedMembers[memberSide] = null;
        if (!composingName && !event.isComposing && matchTypedMember(memberSide, value)) return;
      }
      if (key === "topNameEn" || key === "bottomNameEn") {
        pendingTypedMembers[key === "topNameEn" ? "top" : "bottom"] = null;
      }
      const previousPersonal = state.personal;
      state[key] = value;
      if (key === "title") refreshRoundOptions();
      if (key === "title" || key === "round") updateRoundEnglish(priorEnglish);
      if (key === "edition" || (key === "title" && value !== state.editionSource)) {
        state.editionSource = "";
      }
      if (key === "rules" && value) state.sponsors2 = false;
      if (key === "sponsors2" && value) state.rules = false;
      if (key === "personal" && value) state.playerPhoto = false;
      if (key === "playerPhoto" && value) state.personal = false;
      if ((key === "personal" || key === "playerPhoto") && state.personal !== previousPersonal) {
        const preset = initialGuideDefaults(state.personal);
        Object.assign(state, preset);
        for (const [field, number] of Object.entries(preset)) {
          $$(`[data-field="${field}"]`).forEach(input => { input.value = number; });
        }
      }
      if (key === "panelColor") {
        state.panelMode = "solid";
        const mode = $("[data-field=panelMode]");
        if (mode) mode.value = "solid";
      }
      $$(`[data-field="${key}"]`).forEach((peer) => {
        if (peer !== input) peer.value = value;
      });
      $$(`[data-color-for="${key}"]`).forEach((peer) => { peer.value = value; });
      render();
      if (["sponsors", "sponsors2", "rules", "right3Mode", "right4Mode", "right5Mode"].includes(key)) startRotation();
      if (["right1Mode", "right2Mode"].includes(key)) startThumbnailRotation();
      if (key === "english") {
        updateEnglishFields();
        startLanguageRotation();
      }
      persistState();
    });
  });

  $$('[data-color-for]').forEach((input) => {
    const key = input.dataset.colorFor;
    input.value = state[key];
    const applyColor = () => {
      state[key] = input.value;
      if (key === "panelColor") {
        state.panelMode = "solid";
        const mode = $("[data-field=panelMode]");
        if (mode) mode.value = "solid";
      }
      $$(`[data-field="${key}"]`).forEach((peer) => { peer.value = input.value.toUpperCase(); });
      render();
      persistState();
    };
    input.addEventListener("input", applyColor);
    input.addEventListener("change", applyColor);
  });

  refreshRoundOptions();
  refreshTournamentOptions();
  $$('[data-preset-for]').forEach(select => {
    JBSUI.bindPresetSelect(select, value => {
      applyPresetSelection(select.dataset.presetFor, value);
    });
  });

  boardSelect?.addEventListener("change", (event) => {
    state.boardPreset = event.currentTarget.value;
    const preset = boardPresets[state.boardPreset];
    if (!preset) {
      persistState();
      return;
    }
    Object.entries(preset).forEach(([key, value]) => {
      state[key] = value;
      $$(`[data-field="${key}"]`).forEach((input) => { input.value = value; });
      $$(`[data-color-for="${key}"]`).forEach((input) => { input.value = value; });
    });
    render();
    persistState();
  });

  $("#swapPlayerColors")?.addEventListener("click", () => {
    [state.topColor, state.bottomColor] = [state.bottomColor, state.topColor];
    ["topColor", "bottomColor"].forEach((key) => {
      $$(`[data-field="${key}"]`).forEach((input) => { input.value = state[key].toUpperCase(); });
      $$(`[data-color-for="${key}"]`).forEach((input) => { input.value = state[key]; });
    });
    render();
    persistState();
  });

  $("#swapPlayerNames")?.addEventListener("click", () => {
    invalidatePhotos();
    [state.topName, state.bottomName] = [state.bottomName, state.topName];
    [state.topNameEn, state.bottomNameEn] = [state.bottomNameEn, state.topNameEn];
    [state.topPhoto, state.bottomPhoto] = [state.bottomPhoto, state.topPhoto];
    ["topName", "bottomName", "topNameEn", "bottomNameEn"].forEach((key) => {
      $$(`[data-field="${key}"]`).forEach((input) => { input.value = state[key] || ""; });
    });
    render();
    persistState();
  });

  const channelSelect = $("#channelSelect");
  if (channelSelect) {
    channelSelect.value = channel;
    channelSelect.addEventListener("change", () => {
      location.href = `?channel=${channelSelect.value}`;
    });
  }

  $("#openOutput")?.addEventListener("click", async () => {
    // Open synchronously while the click gesture is active. Compression is
    // asynchronous; opening after awaiting would trigger popup blockers.
    const target = `jbs-overlay-output-${channel}`;
    const popup = window.open("about:blank", target);
    if (!popup) {
      alert("配信本番を開けませんでした。ブラウザのポップアップを許可してください。");
      return;
    }
    const outputUrl = new URL("output.html", location.href);
    if (channel !== "1") outputUrl.searchParams.set("channel", channel);
    const snapshot = { ...state };
    if (!snapshot.topPhoto && !snapshot.bottomPhoto) {
      try {
        if (!window.JBSOutputSnapshot?.supported()) throw new Error("Compression unsupported");
        outputUrl.searchParams.set("z", await JBSOutputSnapshot.encode(snapshot, defaults));
      } catch (error) {
        // Older browsers can still use the previous, uncompressed format.
        console.warn("圧縮URLを生成できないため従来形式で出力します。", error);
        outputUrl.searchParams.set("s", encodeOutputState(snapshot));
      }
    }
    if (!popup.closed) popup.location.replace(outputUrl.href);
  });

  $("#saveSettings")?.addEventListener("click", (event) => {
    try {
      const entries = readSavedSettings();
      entries.unshift({ savedAt: new Date().toISOString(), state: { ...state } });
      localStorage.setItem(savedSettingsKey, JSON.stringify(entries.slice(0, 100)));
      JBSUI.showButtonFeedback(event.currentTarget);
    } catch (error) {
      console.error("設定保存に失敗しました。", error);
      alert("設定を保存できませんでした。ブラウザの保存設定を確認してください。");
    }
  });

  $("#exportJson")?.addEventListener("click", downloadJson);
  $("#importJson")?.addEventListener("click", () => $("#importJsonFile")?.click());
  $("#importJsonFile")?.addEventListener("change", async (event) => {
    await importJsonFile(event.currentTarget.files?.[0]);
    event.currentTarget.value = "";
  });

  $("#loadSettings")?.addEventListener("click", () => {
    renderSavedSettings();
    $("#settingsDialog")?.showModal();
  });


  $("#createThumbnail")?.addEventListener("click", () => {
    const token = window.crypto?.randomUUID?.().replace(/-/g, "")
      || (Date.now().toString(36) + Math.random().toString(36).slice(2));
    const url = new URL("https://jbsbackgammon.github.io/thumbnail/");
    url.searchParams.set("from", "overlay");
    url.searchParams.set("transfer", token);
    // Shared member photos and custom uploads both remain available.
    // Streaming "top" becomes thumbnail "left"; "bottom" becomes "right".
    const master = commonTournament(state.title);
    const masterColor = master?.color || titleThemePresets[state.title] || "";
    const mainColor = String(state.frameColor || "");
    const subColor = masterColor.toUpperCase() === mainColor.toUpperCase()
      ? (state.themeSubColor || master?.subColor || "") : "";
    const fields = {
      edition: state.edition || "",
      series: state.title || "",
      stage: state.round || "",
      leftName: state.topName || "",
      leftRoman: state.topNameEn || "",
      leftPhoto: state.topPhoto || memberPhotoByName.get(state.topName) || "",
      rightName: state.bottomName || "",
      rightRoman: state.bottomNameEn || "",
      rightPhoto: state.bottomPhoto || memberPhotoByName.get(state.bottomName) || "",
      mainColor,
      subColor
    };
    // Open synchronously from the click so browsers allow the new window.
    // The thumbnail page requests the fields after its member data is ready.
    const popup = window.open(url.href, "_blank");
    if (!popup) {
      alert("サムネイル作成画面を開けませんでした。ブラウザのポップアップ許可をご確認ください。");
      return;
    }
    pendingThumbnailTransfer = { popup, origin: url.origin, token, fields };
    popup.focus?.();
  });

  $("#closeSettings")?.addEventListener("click", () => $("#settingsDialog")?.close());
  $("#settingsDialog")?.addEventListener("click", (event) => {
    if (event.target === event.currentTarget) event.currentTarget.close();
  });
}

function loadSharedState() {
  if (!embeddedState && !Object.keys(fromQuery).length) {
    try {
      const savedState = JSON.parse(localStorage.getItem(storageKey));
      const roundMigrationKey = `${storageKey}-default-round-v1`;
      const migrateOldEmptyRound = savedState && !localStorage.getItem(roundMigrationKey)
        && (savedState.round === "" || savedState.round === "（未選択）");
      if (migrateOldEmptyRound) {
        savedState.round = defaults.round;
        if (!savedState.roundEn) savedState.roundEn = defaults.roundEn;
      }
      // Do not overwrite an intentionally cleared round in subsequent sessions.
      if (!localStorage.getItem(roundMigrationKey)) localStorage.setItem(roundMigrationKey, "1");
      // Only migrate explicit legacy placeholders. A manually selected
      // semifinal is valid and must never be silently rewritten to the final.
      const usesOldTextDefaults = savedState && (
        savedState.edition === "JBS 第54回"
        || savedState.round === "（未選択）"
        || savedState.topName === "（未入力）"
        || savedState.bottomName === "（未入力）"
      );
      if (savedState?.edition === "JBS 第54回") savedState.edition = defaults.edition;
      if (savedState?.round === "（未選択）") savedState.round = defaults.round;
      if (savedState?.topName === "（未入力）") savedState.topName = "";
      if (savedState?.bottomName === "（未入力）") savedState.bottomName = "";
      // Migrate only an untouched historical default tuple in local editor storage.
      const usesOldGuideDefaults = savedState
        && Number(savedState.guideVerticalGap ?? 0) === 0
        && ((Number(savedState.guideStart12) === 492
          && Number(savedState.guideStart6) === 907
          && Number(savedState.guideGoalStart) === 1270
          && Number(savedState.guidePointGap) === 63)
        || (Number(savedState.guideStart12) === 500
          && Number(savedState.guideStart6) === 910
          && Number(savedState.guideGoalStart) === 1255
          && Number(savedState.guidePointGap) === 62));
      if (usesOldGuideDefaults) Object.assign(savedState, initialGuideDefaults(savedState.personal === true));
      state = normalizeLegacyMediaModes(savedState || state);
      if (!state.right1Mode) state.right1Mode = "title";
      if (usesOldGuideDefaults || usesOldTextDefaults || migrateOldEmptyRound) persistState();
      if (state.panelColor?.toUpperCase() === "#CFB064") {
        state.panelColor = "#FFFFFF";
        persistState();
      }
    }
    catch (_) { /* use defaults */ }
  }
}

// The shared UI focus ring is reserved for keyboard navigation.
// Native :focus-visible also matches mouse-focused text fields, so track
// the most recent interaction explicitly. Pointer/touch input hides it.
document.addEventListener("keydown", (event) => {
  if (event.key === "Tab") document.documentElement.setAttribute("data-jbsui-keyboard-focus", "");
}, true);
document.addEventListener("pointerdown", () => {
  document.documentElement.removeAttribute("data-jbsui-keyboard-focus");
}, true);

loadSharedState();
state.interval = 60000;
render();
bindEditor();
bindPlayerPhotoUploads();
loadCommonBrand();
loadMembers();
updateEnglishFields();
loadMediaLibrary();
startLanguageRotation();
startRuleRotation();
setInterval(() => {
  const serialized = readLocal(storageKey);
  if (!serialized || serialized === lastStoredState) return;
  lastStoredState = serialized;
  try { applyExternalState(JSON.parse(serialized)); }
  catch (_) { /* ignore malformed shared state */ }
}, 1000);
addEventListener("resize", fitStage);
window.visualViewport?.addEventListener("resize", fitStage);
// Guide options and responsive rows may change the controls' height without a
// window resize. Refit the preview whenever that happens.
if (typeof ResizeObserver !== "undefined") {
  const controlPanel = $(".control-panel");
  if (controlPanel) new ResizeObserver(fitStage).observe(controlPanel);
}
fitStage();
document.fonts?.ready.then(() => {
  fitTitleTexts();
  fitStage();
});
