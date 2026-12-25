'use strict';

const $ = id => document.getElementById(id);
const mobileLayout = matchMedia('(max-width: 899px)');
const content = $('app-content');
const audio = $('audio');
const playerPanels = {
  lyrics: { element: $('playing-panel'), trigger: $('open-panel'), close: $('close-panel') },
  timer: { element: $('timer-panel'), trigger: $('sleep-timer'), close: $('close-timer') },
};
let activePlayerPanel;
const icon = '/icon-192.png';
const sourceLabels = { netease: '网易云', qq: 'QQ 音乐', kuwo: '酷我', kugou: '酷狗', migu: '咪咕', qianqian: '千千音乐', joox: 'JOOX', bilibili: 'B 站', fivesing: '5sing', jamendo: 'Jamendo', soda: '汽水', apple: 'Apple Music', spotify: 'Spotify' };
const sourceMarks = { netease: '云', qq: 'QQ', kuwo: '我', kugou: '狗', migu: '咪', qianqian: '千', joox: 'JX', bilibili: 'B', fivesing: '5', jamendo: 'J', soda: '汽', apple: 'AM', spotify: 'SP' };
const roleLabels = { admin: '系统管理员', user: '普通用户' };
const queue = [];
let recommendationRun;
let recommendationTracksRun;
let recommendedPlaylists;
let nextRecommendationBatch;
let recommendationSongs = [];
let currentIndex = -1;
let playback;
let searchRun;
let searchHistoryRun;
let lyricRun;
let lyricCues = [];
let lyricsTrack = null;
let activeLyric;
let noticeTimer;
let sleepTimerId;
let sleepTimerValue = '0';
let sleepDeadline = 0;
let currentUser = null;
let directAudio = false;
let libraryData = { favorites: [], playlists: [], history: [] };
let libraryRequest = 0;
let favoriteKeys = new Set();
let currentScreen;
let playlistPick = null;
let playlistEdit;
let registrationEnabled = false;
let displayedSearchGroups = [];
const playbackModes = { order: '顺序播放', shuffle: '随机播放', one: '单曲循环', all: '列表循环' };
const playbackModeOrder = Object.keys(playbackModes);
let playbackMode = 'order';
const timerOptions = [...$('timer-options').querySelectorAll('button')];
let playSequence = [];
let sequencePosition = -1;
let loggedTrackKey = null;
const priorityTrackKeys = [];

try {
  let savedMode = localStorage.getItem('home-music-playback-mode');
  if (!savedMode) {
    const repeat = localStorage.getItem('home-music-repeat');
    const shuffle = localStorage.getItem('home-music-shuffle') === 'true';
    savedMode = repeat === 'one' ? 'one' : shuffle ? 'shuffle' : repeat;
  }
  if (Object.hasOwn(playbackModes, savedMode)) playbackMode = savedMode;
} catch { /* Browser storage can be unavailable in private browsing modes. */ }

async function api(path, body, method = 'GET', signal) {
  const options = { method };
  const requestUser = currentUser;
  if (signal) options.signal = signal;
  if (body !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  } else if (method !== 'GET' && method !== 'HEAD') {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = '{}';
  }
  const response = await fetch(`/api/${path}`, options);
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || '请求失败，请稍后重试。');
    error.status = response.status;
    if (response.status === 401 && requestUser && currentUser === requestUser) showGate(error.message);
    throw error;
  }
  return result;
}

function clearPlayer() {
  clearAudio();
  queue.length = 0;
  priorityTrackKeys.length = 0;
  currentIndex = -1;
  loggedTrackKey = null;
  setSleepTimer('0');
  playSequence = [];
  sequencePosition = -1;
  $('query').value = '';
  searchHistoryRun?.abort();
  renderSearchHistory([]);
  resetSearchResults();
  showNotice('');
  setPanel();
  renderCurrent();
}

function showGate(message = '') {
  const returningFromPlayer = currentUser !== null;
  clearPlayer();
  currentUser = null;
  currentScreen = null;
  playlistPick = null;
  playlistEdit = undefined;
  libraryData = { favorites: [], playlists: [], history: [] };
  setLibraryTab('favorites');
  favoriteKeys = new Set();
  recommendationRun?.abort();
  recommendationRun = undefined;
  recommendationTracksRun?.abort();
  recommendedPlaylists = undefined;
  nextRecommendationBatch = undefined;
  recommendationSongs = [];
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  $('app').hidden = true;
  $('guest-header').hidden = false;
  $('admin-nav').hidden = true;
  $('home').hidden = false;
  $('gate').hidden = true;
  $('home-intro').hidden = false;
  $('startup-status').hidden = true;
  $('open-login').hidden = false;
  $('home-status').textContent = message;
  $('home-status').hidden = !message;
  $('login-status').textContent = '';
  $('register-form').reset();
  $('create-invite-form').reset();
  $('new-invite').hidden = true;
  $('new-invite-code').value = '';
  $('invite-status').textContent = '';
  $('invites-list').replaceChildren();
  history.replaceState(null, '', '/');
  if (returningFromPlayer) void loadPublicConfig();
}

async function loadPublicConfig() {
  try {
    const config = await api('public-config');
    registrationEnabled = config.registrationEnabled;
    $('show-register').hidden = !registrationEnabled || !$('register-form').hidden;
  } catch { /* Registration settings can be retried when the login form is opened. */ }
}

function startApp(session) {
  currentUser = session.user;
  directAudio = session.directAudio === true;
  const select = $('source');
  select.length = 1;
  for (const source of session.sources) select.add(new Option(sourceLabels[source] || source, source));
  $('gate').hidden = true;
  $('home').hidden = true;
  $('app').hidden = false;
  $('guest-header').hidden = true;
  $('account-name').textContent = $('settings-name').textContent = currentUser.username;
  $('account-role').textContent = $('settings-role').textContent = roleLabels[currentUser.role];
  $('admin-nav').hidden = currentUser.role !== 'admin';
  renderPlaybackMode();
  const screen = { view: 'discover-view', userId: currentUser.id };
  history.replaceState(screen, '', '/player');
  history.scrollRestoration = 'manual';
  showScreen(screen);
  void refreshLibrary();
}

function showAuthForm(registering) {
  $('gate-title').textContent = registering ? '创建账户' : '登录家听';
  $('login-form').hidden = registering;
  $('register-form').hidden = !registering;
  $('show-register').hidden = registering || !registrationEnabled;
  $(registering ? 'register-invite' : 'username').focus();
}

const qrModule = new URL('qrcode.mjs', document.currentScript.src).href;
const qrDialog = $('mobile-qr-dialog');
for (const button of document.querySelectorAll('.mobile-qr-button')) {
  button.addEventListener('click', async () => {
    const url = new URL('/', decodeURIComponent(qrDialog.dataset.publicOrigin) || location.origin);
    const link = $('mobile-qr-link');
    link.href = url.href;
    link.textContent = url.origin;
    qrDialog.showModal();
    const canvas = $('mobile-qr-image');
    if (!canvas.hidden) return;
    const status = $('mobile-qr-status');
    status.textContent = '正在生成二维码…';
    try {
      const { qrcode } = await import(qrModule);
      const code = qrcode(0, 'M');
      code.addData(url.href);
      code.make();
      const modules = code.getModuleCount();
      const scale = Math.max(1, Math.floor(224 / (modules + 8)));
      const margin = 4 * scale;
      canvas.width = canvas.height = modules * scale + 2 * margin;
      const context = canvas.getContext('2d');
      context.fillStyle = 'white';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.translate(margin, margin);
      code.renderTo2dContext(context, scale);
      canvas.hidden = false;
      status.textContent = '';
    } catch {
      status.textContent = '暂时无法生成二维码，可以复制下方地址。';
    }
  });
}

$('open-login').addEventListener('click', () => {
  $('home-intro').hidden = true;
  $('gate').hidden = false;
  $('login-status').textContent = '';
  showAuthForm(false);
  void loadPublicConfig();
});
$('back-home').addEventListener('click', () => {
  $('gate').hidden = true;
  $('home-intro').hidden = false;
  $('password').value = '';
  $('register-password').value = '';
  $('register-invite').value = '';
  $('open-login').focus();
});

$('login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = event.submitter;
  submit.disabled = true;
  $('login-status').textContent = '';
  try {
    await api('login', { username: $('username').value.trim(), password: $('password').value }, 'POST');
    $('password').value = '';
    startApp(await api('session'));
  } catch (error) {
    $('login-status').textContent = navigator.onLine ? error.message : '当前离线，请联网后登录。';
  } finally { submit.disabled = false; }
});

$('show-register').addEventListener('click', () => {
  $('register-status').textContent = '';
  showAuthForm(true);
});
$('cancel-register').addEventListener('click', () => {
  $('register-form').reset();
  showAuthForm(false);
});
$('register-form').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = event.submitter;
  submit.disabled = true;
  $('register-status').textContent = '';
  try {
    await api('register', {
      username: $('register-username').value.trim(),
      password: $('register-password').value,
      inviteCode: $('register-invite').value.trim(),
    }, 'POST');
    $('register-form').reset();
    startApp(await api('session'));
  } catch (error) {
    $('register-status').textContent = error.message;
  } finally { submit.disabled = false; }
});

$('logout').addEventListener('click', async () => {
  try { await api('logout', {}, 'POST'); }
  catch { showNotice('退出失败，请联网后重试。'); return; }
  showGate();
});

function artwork(image, cover, fallback = icon) {
  image.onerror = () => { image.onerror = null; image.src = fallback; };
  image.src = cover || fallback;
}

function actionButton(label, accessibleName, className, handler) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `text-button track-action ${className || ''}`.trim();
  button.textContent = label;
  button.setAttribute('aria-label', accessibleName);
  button.addEventListener('click', handler);
  return button;
}

function trackIconButton(mark, tooltip, accessibleName, className, handler) {
  const button = actionButton('', accessibleName, `track-icon-button ${className}`, handler);
  const symbol = document.createElement('span');
  symbol.className = 'track-action-mark';
  symbol.setAttribute('aria-hidden', 'true');
  symbol.textContent = mark;
  button.append(symbol);
  button.dataset.tooltip = tooltip;
  return button;
}

function updateFavoriteButton(button) {
  const saved = favoriteKeys.has(button.dataset.trackKey);
  button.firstElementChild.textContent = saved ? '♥' : '♡';
  button.dataset.tooltip = saved ? '取消收藏' : '收藏';
  button.setAttribute('aria-pressed', String(saved));
}

function trackActions(song, playlistId) {
  const actions = document.createElement('div');
  actions.className = 'track-actions';
  const favorite = trackIconButton('', '收藏', `收藏《${song.name}》`, 'favorite-track', () => toggleFavorite(song));
  favorite.dataset.trackKey = song.key;
  updateFavoriteButton(favorite);
  const next = trackIconButton('', '设为下一首', `将《${song.name}》设为下一首`, 'next-track', () => insertNext(song));
  const label = playlistId ? '加入其他歌单' : '加入歌单';
  const playlist = trackIconButton('', label, `将《${song.name}》${label}`, 'playlist-track', () => openPlaylistPicker(song, playlistId));
  actions.append(favorite, next, playlist);
  return actions;
}

function trackIdentity(song, nameText, metaText) {
  const image = document.createElement('img');
  image.alt = '';
  image.loading = 'lazy';
  artwork(image, song.cover);
  const label = document.createElement('span');
  label.className = 'track-label';
  const name = document.createElement('strong');
  name.className = 'track-name';
  name.textContent = nameText;
  const meta = document.createElement('small');
  meta.className = 'track-meta';
  meta.textContent = metaText;
  label.append(name, meta);
  return [image, label];
}

function trackPlayButton(song, nameText, metaText, play) {
  const button = document.createElement('button');
  button.className = 'track-main';
  button.type = 'button';
  button.append(...trackIdentity(song, nameText, metaText));
  button.addEventListener('click', play);
  return button;
}

function trackMetadata(song) {
  return [song.artist, song.album, sourceLabels[song.source] || song.source, song.preview ? '试听' : ''].filter(Boolean).join(' · ');
}

function trackRow(song, { queueIndex: index, playlistId } = {}) {
  const item = document.createElement('li');
  item.className = 'track';
  if (index === undefined) {
    item.append(trackPlayButton(song, song.name, trackMetadata(song), () => playAt(enqueue(song))), trackActions(song, playlistId));
    return item;
  }

  if (index === currentIndex) item.classList.add('active');
  item.append(trackPlayButton(song, song.name, trackMetadata(song), () => playAt(index)), trackActions(song));
  item.draggable = true;
  item.dataset.queueIndex = String(index);
  item.addEventListener('dragstart', event => {
    event.dataTransfer.setData('text/plain', String(index));
    event.dataTransfer.effectAllowed = 'move';
    item.classList.add('dragging');
  });
  item.addEventListener('dragend', () => item.classList.remove('dragging'));
  item.addEventListener('dragover', event => event.preventDefault());
  item.addEventListener('drop', event => {
    event.preventDefault();
    moveQueueItem(Number(event.dataTransfer.getData('text/plain')), index);
  });
  const order = document.createElement('div');
  order.className = 'track-actions queue-order';
  order.append(
    trackIconButton('↑', '上移', `将《${song.name}》上移`, 'move-track', () => moveQueueItem(index, index - 1)),
    trackIconButton('↓', '下移', `将《${song.name}》下移`, 'move-track', () => moveQueueItem(index, index + 1)),
    trackIconButton('×', '从队列移除', `从队列移除《${song.name}》`, 'remove-track', () => removeQueueItem(index)),
  );
  item.append(order);
  return item;
}

function normalizeSearchLabel(value) {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function searchMatchRank(group, query) {
  const title = normalizeSearchLabel(group[0].title);
  if (query === title) return 1;
  for (const { song } of group) {
    const artist = normalizeSearchLabel(song.artist);
    if (query === `${title} ${artist}` || query === `${artist} ${title}`) return 0;
  }
  return 2;
}

function groupSearchResults(songs, query) {
  const groups = new Map();
  for (const song of songs) {
    const name = song.name.trim();
    const suffix = /^(.+?)\s*[(（]([^()（）]+)[)）]$/.exec(name);
    const version = suffix && /\b(?:live|remix)\b|^dj\b|现场|現場|音乐会|音樂會|演唱会|演唱會|伴奏|片段/i.test(suffix[2].trim())
      ? suffix[2] : '';
    const title = version ? suffix[1].trim() : name;
    const artist = normalizeSearchLabel(song.artist).replace(/^八三夭\s*[乐樂][团團]$/, '八三夭');
    const key = artist && artist !== '未知歌手' && title && title !== '未知歌曲'
      ? JSON.stringify([normalizeSearchLabel(title), artist]) : song.key;
    if (!groups.has(key)) groups.set(key, []);
    const short = song.duration > 0 && song.duration <= 45;
    groups.get(key).push({ song, title, version, short });
  }
  const normalizedQuery = normalizeSearchLabel(query);
  return [...groups.values()].sort((a, b) => searchMatchRank(a, normalizedQuery) - searchMatchRank(b, normalizedQuery));
}

function searchVersionPriority({ song, version, short }) {
  const alternate = version || /\blive\b|现场|現場|音乐会|音樂會|演唱会|演唱會|伴奏/i.test(song.album);
  return (song.preview || short ? 4 : 0) + (alternate ? 2 : 0) + (song.source === 'migu' ? 0 : 1);
}

function searchResultRow(versions) {
  const ordered = [...versions].sort((a, b) => searchVersionPriority(a) - searchVersionPriority(b));
  const { song, title } = ordered[0];
  const item = document.createElement('li');
  item.className = 'track search-result';
  const meta = versions.length > 1 ? song.artist : [song.artist, song.album].filter(Boolean).join(' · ');
  const main = trackPlayButton(song, versions.length > 1 ? title : song.name, meta, () => playAt(enqueue(song)));
  const sources = document.createElement('div');
  sources.className = 'search-sources';
  const displayedSources = new Set();
  for (const { song: versionSong, version, short } of ordered) {
    const { source } = versionSong;
    if (displayedSources.has(source)) continue;
    displayedSources.add(source);
    const tooltip = [sourceLabels[source] || source, version, versionSong.preview ? '试听' : short ? '短版本' : ''].filter(Boolean).join(' · ');
    const mark = sourceMarks[source] || source.slice(0, 2).toUpperCase();
    sources.append(trackIconButton(mark, tooltip, `用${tooltip}播放《${versionSong.name}》`, 'source-button', () => playAt(enqueue(versionSong))));
  }
  item.append(main, sources, trackActions(song));
  return item;
}

function renderSearchResults() {
  $('results').replaceChildren(...displayedSearchGroups.map(searchResultRow));
}

function resetSearchResults() {
  searchRun?.abort();
  searchRun = undefined;
  displayedSearchGroups = [];
  renderSearchResults();
  $('results').hidden = true;
  $('search-history').hidden = false;
  $('search-heading').textContent = '搜索记录';
  $('clear-query').hidden = !$('query').value;
}

function renderSearchHistory(searches) {
  $('search-history').replaceChildren(...searches.map(query => {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = query;
    button.addEventListener('click', () => {
      $('query').value = query;
      $('query').blur();
      void search();
    });
    row.append(button);
    return row;
  }));
  $('clear-search-history').hidden = searches.length === 0;
  $('search-status').textContent = searches.length ? '' : '暂无搜索记录。';
}

async function loadSearchHistory() {
  searchHistoryRun?.abort();
  const run = new AbortController();
  searchHistoryRun = run;
  try {
    const { searches } = await api('search-history', undefined, 'GET', run.signal);
    if (!run.signal.aborted && !searchRun) renderSearchHistory(searches);
  } catch {
    if (!run.signal.aborted && !searchRun) {
      renderSearchHistory([]);
      $('search-status').textContent = '暂时无法加载搜索记录。';
    }
  }
}

async function search() {
  const q = $('query').value.trim();
  if (!q) return;
  searchRun?.abort();
  searchHistoryRun?.abort();
  const run = new AbortController();
  searchRun = run;
  const params = new URLSearchParams({ q, source: $('source').value });
  displayedSearchGroups = [];
  renderSearchResults();
  $('results').hidden = false;
  $('search-history').hidden = true;
  $('clear-search-history').hidden = true;
  $('clear-query').hidden = false;
  $('search-heading').textContent = '搜索结果';
  $('search-status').textContent = '正在搜索…';
  try {
    const { songs } = await api(`search?${params}`, undefined, 'GET', run.signal);
    if (run.signal.aborted) return;
    displayedSearchGroups = groupSearchResults(songs, q);
    renderSearchResults();
    const count = displayedSearchGroups.length;
    const merged = songs.length - count;
    const summary = merged ? ` · 合并 ${merged} 条同曲结果` : '';
    $('search-status').textContent = count ? `找到 ${count} 首歌曲${summary}` : '没有找到歌曲，试试其他关键词或音源。';
  } catch (error) {
    if (!run.signal.aborted) $('search-status').textContent = navigator.onLine ? error.message : '当前离线，请联网后搜索。';
  }
}

$('search-form').addEventListener('submit', event => { event.preventDefault(); $('query').blur(); void search(); });
$('source').addEventListener('change', search);
function updateSearchInput() {
  const query = $('query').value;
  $('clear-query').hidden = !query;
  if (!query.trim() && searchRun) {
    resetSearchResults();
    renderSearchHistory([]);
    void loadSearchHistory();
  }
}
$('query').addEventListener('input', updateSearchInput);
$('clear-query').addEventListener('click', () => {
  $('query').value = '';
  updateSearchInput();
  $('query').focus({ preventScroll: true });
});
$('clear-search-history').addEventListener('click', async event => {
  const button = event.currentTarget;
  const user = currentUser;
  button.disabled = true;
  searchHistoryRun?.abort();
  try {
    await api('search-history', undefined, 'DELETE');
    if (currentUser === user && !searchRun) await loadSearchHistory();
  } catch (error) {
    if (currentUser === user && !searchRun) $('search-status').textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

function enqueue(song) {
  const index = queue.findIndex(track => track.key === song.key);
  if (index >= 0) return index;
  queue.push(song);
  renderQueue();
  return queue.length - 1;
}

function insertNext(song) {
  const existing = queue.findIndex(track => track.key === song.key);
  if (existing >= 0 && existing === currentIndex) {
    showNotice(`《${song.name}》正在播放`);
    return;
  }
  if (existing >= 0) {
    [song] = queue.splice(existing, 1);
    if (existing < currentIndex) currentIndex--;
  }
  const insertAt = currentIndex >= 0 ? currentIndex + 1 : 0;
  queue.splice(insertAt, 0, song);
  const priorityIndex = priorityTrackKeys.indexOf(song.key);
  if (priorityIndex >= 0) priorityTrackKeys.splice(priorityIndex, 1);
  priorityTrackKeys.unshift(song.key);
  resetSequence();
  renderQueue();
  showNotice(`《${song.name}》已排为下一首`);
}

function resetSequence() {
  if (currentIndex >= 0) {
    playSequence = [currentIndex];
    sequencePosition = 0;
  } else {
    playSequence = [];
    sequencePosition = -1;
  }
}

function moveQueueItem(from, to) {
  if (from < 0 || to < 0 || from >= queue.length || to >= queue.length || from === to) return;
  const currentSong = queue[currentIndex];
  const [track] = queue.splice(from, 1);
  queue.splice(to, 0, track);
  currentIndex = currentSong ? queue.indexOf(currentSong) : -1;
  resetSequence();
  renderCurrent();
}

function removeQueueItem(index) {
  if (index < 0 || index >= queue.length) return;
  const removingCurrent = index === currentIndex;
  const [removedTrack] = queue.splice(index, 1);
  const priorityIndex = priorityTrackKeys.indexOf(removedTrack.key);
  if (priorityIndex >= 0) priorityTrackKeys.splice(priorityIndex, 1);
  if (removingCurrent) {
    clearAudio();
    currentIndex = -1;
    resetSequence();
    renderCurrent();
    if (queue.length) playAt(Math.min(index, queue.length - 1));
    return;
  }
  if (index < currentIndex) currentIndex--;
  resetSequence();
  renderCurrent();
}

function renderQueue() {
  $('queue').replaceChildren(...queue.map((track, queueIndex) => trackRow(track, { queueIndex })));
  $('queue-empty').hidden = queue.length > 0;
  $('queue-count').textContent = queue.length ? `${queue.length} 首` : '';
  $('queue-actions').hidden = queue.length === 0;
  $('play').disabled = !queue.length;
  $('previous').disabled = !queue.length;
  $('next').disabled = !queue.length;
  setupMediaActions();
}

$('clear-queue').addEventListener('click', () => {
  clearAudio();
  queue.length = 0;
  priorityTrackKeys.length = 0;
  currentIndex = -1;
  loggedTrackKey = null;
  resetSequence();
  renderCurrent();
});

function setPanel(name) {
  activePlayerPanel = name;
  $('panel-backdrop').hidden = !name;
  content.inert = Boolean(name);
  $('app-header').inert = Boolean(name);
  for (const [key, { element, trigger }] of Object.entries(playerPanels)) {
    const expanded = key === name;
    element.hidden = !expanded;
    trigger.setAttribute('aria-expanded', String(expanded));
  }
  if (name === 'lyrics') {
    updateLyrics();
    void loadLyrics();
  }
}

function closePanel() {
  const trigger = playerPanels[activePlayerPanel]?.trigger;
  setPanel();
  trigger?.focus({ preventScroll: true });
}

for (const [name, { trigger, close }] of Object.entries(playerPanels)) {
  trigger.addEventListener('click', () => {
    if (activePlayerPanel === name) {
      closePanel();
      return;
    }
    setPanel(name);
    close.focus({ preventScroll: true });
  });
  close.addEventListener('click', closePanel);
}
$('panel-backdrop').addEventListener('click', closePanel);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && activePlayerPanel && !document.querySelector('dialog[open]')) closePanel();
});
setPanel();

function showNotice(text, sticky = false) {
  clearTimeout(noticeTimer);
  $('player-status').textContent = text;
  $('player-status').hidden = !text;
  if (text && !sticky) noticeTimer = setTimeout(() => { $('player-status').hidden = true; }, 3000);
}

function renderCurrent() {
  const song = queue[currentIndex];
  const title = song?.name || '还没有播放';
  const playing = playback && playback.original === song ? playback.track : song;
  const alternate = playing && playing !== song ? sourceLabels[playing.source] || playing.source : '';
  const subtitle = song ? [song.artist, song.album, alternate, playing.preview ? '试听' : ''].filter(Boolean).join(' · ') : '';
  $('current-title').textContent = title;
  $('current-artist').textContent = subtitle || '选择一首歌开始播放。';
  $('transport-title').textContent = song?.name || '未播放';
  $('transport-artist').textContent = subtitle || '查看歌词';
  artwork($('artwork').firstElementChild, song?.cover, '/icon-512.png');
  artwork($('transport-cover'), song?.cover);
  if (!song) resetLyrics('播放歌曲后显示歌词。');
  if (navigator.mediaSession && typeof MediaMetadata !== 'undefined') {
    navigator.mediaSession.metadata = song ? new MediaMetadata({
      title: song.name, artist: song.artist, album: song.album,
      artwork: [{ src: song.cover || new URL('/icon-512.png', location.href).href }],
    }) : null;
  }
  renderQueue();
  syncProgress();
}

function clearAudio() {
  cancelNextTrack();
  clearTimeout(playback?.directTimer);
  playback?.controller.abort();
  playback = undefined;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
}

function startAudio(state) {
  const expected = audio.src;
  audio.play().catch(error => {
    if (error.name === 'AbortError' || playback !== state || audio.src !== expected || !state.wantsPlayback) return;
    if (error.name === 'NotAllowedError') showNotice('点按播放继续听歌。', true);
    else void recoverPlayback(false);
  });
}

function watchDirectAudio(state) {
  clearTimeout(state.directTimer);
  if (!state.direct || !state.wantsPlayback || state.recovering) return;
  state.directTimer = setTimeout(() => {
    if (playback === state && audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) void recoverPlayback(false);
  }, 7000);
}

function loadAudio(state, track, position = 0) {
  state.track = track;
  state.position = position;
  state.announced = false;
  const params = new URLSearchParams({ track: track.token });
  if (state.direct) params.set('direct', '1');
  audio.src = `/api/stream?${params}`;
  audio.load();
  watchDirectAudio(state);
  resetLyrics();
  renderCurrent();
  if (state.wantsPlayback) startAudio(state);
  if (activePlayerPanel === 'lyrics') void loadLyrics();
}

function playAt(index, reload = false, sequenceAction = 'reset', failedTracks = new Set()) {
  const song = queue[index];
  if (!song) return;
  const wasWaiting = cancelNextTrack();
  if (sequenceAction === 'reset') {
    playSequence = [index];
    sequencePosition = 0;
  }
  currentIndex = index;
  if (playback?.original !== song || wasWaiting || (reload && audio.error && !playback.recovering)) {
    clearTimeout(playback?.directTimer);
    playback?.controller.abort();
    playback = {
      original: song, track: song, controller: new AbortController(), wantsPlayback: true,
      direct: directAudio, rejected: new Set(), failedTracks,
    };
    showNotice('');
    loadAudio(playback, song);
    return;
  }
  playback.wantsPlayback = true;
  if (playback.recovering) {
    syncProgress();
    return;
  }
  showNotice('');
  if (reload) loadAudio(playback, playback.track);
  else {
    watchDirectAudio(playback);
    startAudio(playback);
    if (activePlayerPanel === 'lyrics') void loadLyrics();
  }
}

function resume() {
  if (currentIndex < 0 && queue.length) playAt(0);
  else playAt(Math.max(currentIndex, 0), Boolean(audio.error), 'keep');
}

function nextTrackIndex(failedTracks) {
  const canTry = song => !failedTracks.has(song.key);
  for (const priorityKey of priorityTrackKeys) {
    const priorityIndex = queue.findIndex(track => track.key === priorityKey && canTry(track));
    if (priorityIndex >= 0) return priorityIndex;
  }
  if (playbackMode === 'shuffle') {
    const choices = [];
    queue.forEach((track, index) => {
      if (index !== currentIndex && canTry(track)) choices.push(index);
    });
    return choices.length ? choices[Math.floor(Math.random() * choices.length)] : -1;
  }
  const index = queue.findIndex((track, index) => index > currentIndex && canTry(track));
  return index < 0 && playbackMode === 'all' ? queue.findIndex(canTry) : index;
}

function next(failedTracks = new Set()) {
  const index = nextTrackIndex(failedTracks);
  if (index < 0) {
    if (playback?.skipTimer) pausePlayback();
    return false;
  }
  const priority = priorityTrackKeys.indexOf(queue[index].key);
  priorityTrackKeys.splice(0, priority < 0 ? priorityTrackKeys.length : priority + 1);
  if (priority < 0 && playbackMode === 'shuffle') {
    playSequence = playSequence.slice(0, sequencePosition + 1);
    playSequence.push(index);
    sequencePosition = playSequence.length - 1;
    playAt(index, false, 'keep', failedTracks);
    return true;
  }
  playAt(index, audio.ended && index === currentIndex, 'reset', failedTracks);
  return true;
}

function previous() {
  if (!queue.length) return;
  if (playback?.skipTimer) pausePlayback();
  else if (audio.currentTime > 3) { seek(0); return; }
  if (playbackMode === 'shuffle' && sequencePosition > 0) {
    sequencePosition--;
    playAt(playSequence[sequencePosition], false, 'keep');
  } else if (currentIndex > 0) playAt(currentIndex - 1);
  else if (playbackMode === 'all') playAt(queue.length - 1);
}

function handleEnded() {
  if (sleepTimerValue === 'track' || (sleepDeadline && Date.now() >= sleepDeadline)) {
    stopForSleepTimer();
    return;
  }
  if (playback?.recovering || playback?.skipTimer) return;
  if (playbackMode === 'one' && currentIndex >= 0) {
    playAt(currentIndex, true, 'keep');
    return;
  }
  loggedTrackKey = null;
  next();
}

function pausePlayback() {
  cancelNextTrack();
  clearTimeout(playback?.directTimer);
  if (playback) playback.wantsPlayback = false;
  audio.pause();
  syncProgress();
}

$('play').addEventListener('click', () => {
  if (playback?.recovering || playback?.skipTimer ? playback.wantsPlayback : !audio.paused) pausePlayback();
  else resume();
});
$('next').addEventListener('click', () => next());
$('previous').addEventListener('click', previous);
audio.addEventListener('ended', handleEnded);

function cancelNextTrack() {
  if (!playback?.skipTimer) return false;
  clearTimeout(playback.skipTimer);
  playback.skipTimer = undefined;
  showNotice('');
  return true;
}

function scheduleNextTrack(state) {
  const deadline = Date.now() + 3000;
  const tick = () => {
    if (playback !== state || !state.wantsPlayback) return;
    if (sleepTimerValue === 'track' || (sleepDeadline && Date.now() >= sleepDeadline)) {
      stopForSleepTimer();
      return;
    }
    if (!navigator.onLine) {
      pausePlayback();
      showNotice('当前离线，请联网后重试。', true);
      return;
    }
    const seconds = Math.ceil((deadline - Date.now()) / 1000);
    if (seconds > 0 && nextTrackIndex(state.failedTracks) >= 0) {
      state.skipTimer = setTimeout(tick, Math.max(1, deadline - Date.now() - (seconds - 1) * 1000));
      showNotice(`《${state.original.name}》暂无可用音源，${seconds} 秒后播放下一首。`, true);
      syncProgress();
      return;
    }
    if (seconds <= 0 && next(state.failedTracks)) return;
    pausePlayback();
    showNotice('暂无可用音源，播放已停止。', true);
  };
  tick();
}

async function recoverPlayback(preview) {
  const state = playback;
  if (!state?.wantsPlayback || state.recovering || state.skipTimer || (preview && state.rejected.has(state.track.key))) return;
  if (!navigator.onLine) {
    showNotice('当前离线，请联网后重试。', true);
    return;
  }
  const { original, track, controller } = state;
  const position = preview ? 0 : state.position || audio.currentTime || 0;
  clearTimeout(state.directTimer);
  state.recovering = true;
  state.rejected.add(track.key);
  showNotice('正在寻找其他音源…', true);
  syncProgress();
  try {
    state.alternatives ??= (await api('playback/alternatives', { song: original }, 'POST', controller.signal)).songs;
  } catch {
    if (controller.signal.aborted) return;
  } finally {
    state.recovering = false;
  }
  if (playback !== state) return;
  const available = state.alternatives?.find(song => !state.rejected.has(song.key));
  if (available) {
    loadAudio(state, available, position);
  } else if (state.direct) {
    state.direct = false;
    state.rejected.clear();
    showNotice('正在通过家听代理播放…');
    loadAudio(state, original, position);
  } else if (preview && !audio.error) {
    showNotice('暂未找到其他版本，当前音源只提供试听。');
    if (audio.ended && state.wantsPlayback) handleEnded();
  } else {
    state.failedTracks.add(original.key);
    scheduleNextTrack(state);
  }
  syncProgress();
}

audio.addEventListener('error', () => { if (audio.error) void recoverPlayback(false); });
audio.addEventListener('waiting', () => { if (playback) watchDirectAudio(playback); });
audio.addEventListener('canplay', () => clearTimeout(playback?.directTimer));
audio.addEventListener('loadedmetadata', () => {
  const state = playback;
  if (!state) return;
  const { track, original } = state;
  const snippet = audio.duration > 0 && audio.duration <= 60 && (original.duration > audio.duration * 1.5
    || (track.source === 'qq' && !/(?:片段|试听|试唱|铃声|鈴聲|preview)/i.test(track.name) && audio.duration <= 45));
  if (track.preview || snippet) {
    void recoverPlayback(true);
  } else if (state.position > 0) {
    seek(Math.min(state.position, Math.max(0, audio.duration - 1)));
    state.position = 0;
  }
});

function formatTime(value) {
  const seconds = Math.max(0, Math.floor(value || 0));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function syncProgress() {
  const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
  const position = Math.min(duration, audio.currentTime || 0);
  $('progress').disabled = !duration;
  $('progress').value = duration ? Math.round(position / duration * 1000) : 0;
  $('elapsed').textContent = formatTime(position);
  $('duration').textContent = formatTime(duration);
  const isPlaying = playback?.recovering || playback?.skipTimer ? playback.wantsPlayback : !audio.paused;
  $('play').setAttribute('aria-label', isPlaying ? '暂停' : '播放');
  updateLyrics();
  const session = navigator.mediaSession;
  if (!session) return;
  session.playbackState = currentIndex === -1 ? 'none' : audio.paused ? 'paused' : 'playing';
  try {
    if (duration) session.setPositionState({ duration, position, playbackRate: audio.playbackRate });
    else session.setPositionState();
  } catch { /* Some WebKit versions expose only part of Media Session. */ }
}

function seek(time) {
  if (Number.isFinite(audio.duration) && Number.isFinite(time)) audio.currentTime = Math.max(0, Math.min(time, audio.duration));
}
$('progress').addEventListener('input', event => seek(audio.duration * Number(event.target.value) / 1000));
for (const event of ['timeupdate', 'durationchange', 'loadedmetadata', 'play', 'pause', 'emptied', 'ended']) audio.addEventListener(event, syncProgress);

function setupMediaActions() {
  const session = navigator.mediaSession;
  if (!session) return;
  const actions = {
    play: queue.length ? resume : null,
    pause: queue.length ? pausePlayback : null,
    previoustrack: queue.length ? previous : null,
    nexttrack: queue.length ? () => next() : null,
    seekto: ({ seekTime }) => seek(seekTime),
    seekbackward: ({ seekOffset }) => seek(audio.currentTime - (seekOffset || 10)),
    seekforward: ({ seekOffset }) => seek(audio.currentTime + (seekOffset || 10)),
  };
  for (const [action, handler] of Object.entries(actions)) {
    try { session.setActionHandler(action, handler); } catch { /* Action unavailable on this device. */ }
  }
}

audio.addEventListener('playing', () => {
  const song = queue[currentIndex];
  if (playback?.track && playback.track !== song && !playback.announced && !playback.rejected.has(playback.track.key)) {
    playback.announced = true;
    showNotice(`已切换至${sourceLabels[playback.track.source] || playback.track.source}`);
  }
  if (song && loggedTrackKey !== song.key) {
    loggedTrackKey = song.key;
    void api('history', { song }, 'POST').then(() => {
      if (currentScreen?.view === 'library-view') void refreshLibrary();
    }).catch(() => {});
  }
});

function resetLyrics(message = '') {
  lyricRun?.abort();
  lyricsTrack = null;
  lyricCues = [];
  activeLyric = null;
  $('lyrics').textContent = message;
  $('lyrics').scrollTop = 0;
}

function updateLyrics() {
  if (activePlayerPanel !== 'lyrics' || !lyricCues.length) return;
  const cue = lyricCues.findLast(line => line.time <= audio.currentTime);
  if (activeLyric === cue?.element) return;
  activeLyric?.classList.remove('active');
  activeLyric = cue?.element;
  activeLyric?.classList.add('active');
  const list = $('lyrics');
  list.scrollTop = activeLyric ? activeLyric.offsetTop - (list.clientHeight - activeLyric.offsetHeight) / 2 : 0;
}

function parseLyrics(lyric) {
  const timestamps = /\[(\d+):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
  const metadata = /^\s*\[[a-z][\w-]*:[^\]]*\]\s*$/i;
  const angleTimestamps = /<\d+:[\d.:]+>/g;
  const offset = Number(lyric.match(/^\s*\[offset:\s*([+-]?\d+)\s*\]/im)?.[1] ?? 0);
  const linesByTime = new Map();
  const plainLines = [];

  for (const line of lyric.split(/\r\n?|\n/)) {
    if (metadata.test(line)) continue;
    const stamps = [...line.matchAll(timestamps)];
    const words = line.replace(timestamps, '').replace(angleTimestamps, '').trim();
    if (!words) continue;
    if (!stamps.length) {
      plainLines.push(words);
      continue;
    }

    const prefix = line.match(/^\s*(?:\[\d+:\d{1,2}(?:[.:]\d{1,3})?\]\s*)*/)[0];
    // Standard LRC can list several cue times before the text. Inline stamps time individual words.
    const cueStamps = stamps.some(stamp => stamp.index >= prefix.length) ? stamps.slice(0, 1) : stamps;
    for (const [, minutes, seconds, fraction = ''] of cueStamps) {
      const time = (Number(minutes) * 60 + Number(seconds)) * 1000 + Number(fraction.padEnd(3, '0')) + offset;
      if (!linesByTime.has(time)) linesByTime.set(time, new Set());
      linesByTime.get(time).add(words);
    }
  }

  const cues = [...linesByTime].sort(([left], [right]) => left - right)
    .map(([milliseconds, lines]) => ({ time: milliseconds / 1000, lines: [...lines] }));
  return { cues, plainText: plainLines.join('\n') };
}

async function loadLyrics() {
  const song = playback?.track;
  if (!song || lyricsTrack === song.key) return;
  lyricRun?.abort();
  const run = new AbortController();
  lyricRun = run;
  lyricsTrack = song.key;
  const list = $('lyrics');
  list.textContent = '正在加载歌词…';
  try {
    const { lyric } = await api(`lyrics?${new URLSearchParams({ track: song.token })}`, undefined, 'GET', run.signal);
    if (run.signal.aborted) return;
    const { cues, plainText } = parseLyrics(lyric ?? '');
    if (!cues.length) { list.textContent = plainText || '暂无歌词。'; return; }
    lyricCues = cues.map(({ time, lines }) => {
      const element = document.createElement('p');
      element.textContent = lines.join('\n');
      return { time, element };
    });
    list.replaceChildren(...lyricCues.map(cue => cue.element));
    updateLyrics();
  } catch {
    if (!run.signal.aborted) { list.textContent = '暂时无法加载歌词。'; lyricsTrack = null; }
  }
}

async function refreshLibrary() {
  const request = ++libraryRequest;
  const user = currentUser;
  try {
    const updatedLibrary = await api('library');
    if (currentUser !== user || !user || request !== libraryRequest) return;
    libraryData = updatedLibrary;
    favoriteKeys = new Set(libraryData.favorites.map(song => song.key));
    renderLibrary();
    document.querySelectorAll('.favorite-track').forEach(updateFavoriteButton);
    renderRecommendationTracks();
  } catch (error) {
    if (currentUser === user && user && request === libraryRequest) showNotice(error.message, true);
  }
}

function renderLibrary() {
  $('favorites-list').replaceChildren(...libraryData.favorites.map(song => trackRow(song)));
  $('favorites-empty').hidden = libraryData.favorites.length > 0;
  renderPlaylists();
  $('history-list').replaceChildren(...libraryData.history.map(item => trackRow(item.song)));
  $('history-empty').hidden = libraryData.history.length > 0;
  $('history-actions').hidden = libraryData.history.length === 0;
}

function renderPlaylists() {
  const playlists = libraryData.playlists;
  $('playlists-list').replaceChildren(...playlists.map(playlist => {
    const item = document.createElement('li');
    item.className = 'playlist-item';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'playlist-select';
    button.id = `personal-playlist-${playlist.id}`;
    const mark = document.createElement('span');
    mark.className = 'playlist-row-art';
    mark.setAttribute('aria-hidden', 'true');
    const glyph = document.createElement('span');
    glyph.className = 'nav-icon library-icon';
    mark.append(glyph);
    const info = document.createElement('span');
    info.className = 'playlist-row-info';
    const name = document.createElement('strong');
    name.textContent = playlist.name;
    const count = document.createElement('small');
    count.textContent = `${playlist.tracks.length} 首`;
    info.append(name, count);
    const chevron = document.createElement('span');
    chevron.className = 'chevron';
    chevron.setAttribute('aria-hidden', 'true');
    button.append(mark, info, chevron);
    button.addEventListener('click', () => navigate({ view: 'library-view', playlistId: playlist.id }, button.id));
    item.append(button);
    return item;
  }));
  $('playlists-empty').hidden = playlists.length > 0;
  if (!currentScreen?.playlistId) return;
  renderPlaylistDetail();
}

function activePlaylist() {
  return libraryData.playlists.find(playlist => playlist.id === currentScreen?.playlistId);
}

function updatePlaylistEditor(draft) {
  const count = draft.removed.size;
  $('playlist-edit-count').textContent = count ? `待移除 ${count} 首` : '';
  const name = $('playlist-edit-name').value.trim();
  const busy = Boolean(draft.saving);
  $('save-playlist-edit').disabled = busy || !name || (name === draft.name && !count);
  $('playlist-edit-name').disabled = $('cancel-playlist-edit').disabled = $('delete-playlist').disabled = busy;
}

function editablePlaylistRow(song, draft) {
  const row = document.createElement('li');
  row.className = 'track playlist-edit-track';
  const identity = document.createElement('div');
  identity.className = 'track-main';
  identity.append(...trackIdentity(song, song.name, trackMetadata(song)));
  const toggle = actionButton('', '', 'remove-track', () => {
    if (draft.saving) return;
    if (!draft.removed.delete(song.key)) draft.removed.add(song.key);
    updateRow();
    updatePlaylistEditor(draft);
  });
  function updateRow() {
    const marked = draft.removed.has(song.key);
    row.classList.toggle('marked', marked);
    toggle.textContent = marked ? '撤销' : '移除';
    toggle.setAttribute('aria-label', marked ? `保留《${song.name}》` : `从歌单移除《${song.name}》`);
    toggle.classList.toggle('destructive', !marked);
    toggle.disabled = draft.saving;
  }
  updateRow();
  row.append(identity, toggle);
  return row;
}

function renderPlaylistDetail() {
  const playlist = activePlaylist();
  const draft = playlistEdit?.id === playlist?.id ? playlistEdit : undefined;
  const tracks = playlist?.tracks ?? [];
  $('playlist-title').textContent = playlist?.name ?? '歌单';
  $('playlist-meta').textContent = playlist ? `${tracks.length} 首歌曲` : '歌单已删除';
  $('personal-playlist-hero').hidden = Boolean(draft);
  $('playlist-actions').hidden = !playlist;
  $('play-playlist').disabled = !tracks.length;
  $('playlist-edit-bar').hidden = $('playlist-editor').hidden = !draft;
  $('playlist-edit-tracks').hidden = !draft || !tracks.length;
  if (draft) updatePlaylistEditor(draft);
  $('playlist-tracks').replaceChildren(...tracks.map(song => draft ? editablePlaylistRow(song, draft) : trackRow(song, { playlistId: playlist.id })));
  $('playlist-empty').hidden = !playlist || tracks.length > 0;
  renderPageTitle();
}

function renderRecommendations() {
  const list = $('recommendations');
  list.replaceChildren(...(recommendedPlaylists ?? []).map((playlist, index) => {
    const item = document.createElement('li');
    if (index === 0) item.className = 'featured-playlist';
    const card = document.createElement('button');
    card.type = 'button';
    card.id = `recommendation-card-${index}`;
    card.className = 'recommendation-card';
    const image = document.createElement('img');
    image.alt = '';
    image.loading = 'lazy';
    artwork(image, playlist.cover);
    const name = document.createElement('strong');
    name.textContent = playlist.name;
    const source = document.createElement('small');
    source.textContent = sourceLabels[playlist.source] || playlist.source;
    const copy = document.createElement('span');
    copy.className = 'recommendation-copy';
    copy.append(source, name);
    if (index === 0) {
      const action = document.createElement('span');
      action.className = 'recommendation-open';
      action.textContent = '查看歌单 →';
      action.setAttribute('aria-hidden', 'true');
      copy.append(action);
    }
    card.append(image, copy);
    card.addEventListener('click', () => navigate({ view: 'discover-view', recommendation: playlist }, card.id));
    item.append(card);
    return item;
  }));
}

async function loadRecommendations(batch = 0) {
  recommendationRun?.abort();
  const run = new AbortController();
  recommendationRun = run;
  if (!recommendedPlaylists) renderRecommendations();
  const refresh = $('refresh-recommendations');
  const status = $('recommendation-status');
  refresh.disabled = true;
  status.textContent = '正在加载推荐歌单…';
  try {
    const result = await api(`recommendations?batch=${batch}`, undefined, 'GET', run.signal);
    if (run.signal.aborted) return;
    recommendedPlaylists = result.playlists;
    nextRecommendationBatch = result.nextBatch;
    renderRecommendations();
    status.textContent = recommendedPlaylists.length ? '' : '当前音源暂无推荐歌单。';
    refresh.disabled = nextRecommendationBatch === null && recommendedPlaylists.length > 0;
  } catch (error) {
    if (run.signal.aborted) return;
    status.textContent = error.message;
    refresh.disabled = false;
  } finally {
    if (recommendationRun === run) recommendationRun = undefined;
  }
}

function renderRecommendationTracks() {
  $('recommendation-tracks').replaceChildren(...recommendationSongs.map(song => trackRow(song)));
  $('play-recommendation').disabled = recommendationSongs.length === 0;
}

async function loadRecommendationTracks(playlist) {
  const run = new AbortController();
  recommendationTracksRun = run;
  recommendationSongs = [];
  $('recommendation-title').textContent = playlist.name;
  artwork($('recommendation-cover'), playlist.cover);
  const source = sourceLabels[playlist.source] || playlist.source;
  $('recommendation-meta').textContent = source;
  $('play-recommendation').textContent = '播放全部';
  renderRecommendationTracks();
  const status = $('recommendation-detail-status');
  status.textContent = '正在加载歌曲…';
  try {
    const params = new URLSearchParams({ playlist: playlist.token });
    const { songs, truncated } = await api(`recommendations/tracks?${params}`, undefined, 'GET', run.signal);
    if (run.signal.aborted) return;
    recommendationSongs = songs;
    $('play-recommendation').textContent = truncated ? `播放前 ${songs.length} 首` : '播放全部';
    renderRecommendationTracks();
    $('recommendation-meta').textContent = `${source} · ${truncated ? '前 ' : ''}${songs.length} 首`;
    status.textContent = songs.length ? '' : '这个歌单暂无可播放的歌曲。';
  } catch (error) {
    if (!run.signal.aborted) status.textContent = error.message;
  }
}

$('refresh-recommendations').addEventListener('click', () => void loadRecommendations(nextRecommendationBatch ?? 0));
function playPlaylist(tracks) {
  if (!tracks.length) return;
  clearAudio();
  queue.length = 0;
  for (const song of tracks) queue.push(song);
  priorityTrackKeys.length = 0;
  loggedTrackKey = null;
  const start = playbackMode === 'shuffle' ? Math.floor(Math.random() * queue.length) : 0;
  playAt(start);
}

$('play-recommendation').addEventListener('click', () => playPlaylist(recommendationSongs));
$('play-playlist').addEventListener('click', () => playPlaylist(activePlaylist()?.tracks ?? []));

const viewTitles = { 'discover-view': '发现', 'search-view': '搜索', 'library-view': '我的', 'admin-view': '系统管理' };

function renderPageTitle() {
  const { view, recommendation, playlistId, account } = currentScreen;
  const nested = Boolean(recommendation || playlistId || account);
  $('page-back').hidden = !nested;
  $('page-back').setAttribute('aria-label', recommendation ? '返回推荐歌单' : playlistId ? '返回我的歌单' : '返回我的');
  $('refresh-recommendations').hidden = view !== 'discover-view' || nested;
  $('page-title').textContent = recommendation?.name ?? (playlistId ? $('playlist-title').textContent : account ? '账户设置' : viewTitles[view]);
}

function showScreen(screen) {
  const previous = currentScreen;
  const { view, recommendation, playlistId, account } = screen;
  if (previous !== screen) {
    playlistEdit = undefined;
    $('playlist-edit-status').textContent = '';
  }
  currentScreen = screen;
  for (const viewId of Object.keys(viewTitles)) $(viewId).hidden = view !== viewId;
  for (const button of document.querySelectorAll('.nav-button')) {
    const selected = button.dataset.view === view;
    button.classList.toggle('selected', selected);
    if (selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  $('recommendations-overview').hidden = Boolean(recommendation);
  $('recommendation-detail').hidden = !recommendation;
  $('library-overview').hidden = Boolean(playlistId || account);
  $('playlist-detail').hidden = !playlistId;
  $('account-view').hidden = !account;
  if (screen.libraryTab) setLibraryTab(screen.libraryTab);
  if (playlistId) renderPlaylists();
  renderPageTitle();
  setPanel();
  recommendationTracksRun?.abort();
  if (recommendation) void loadRecommendationTracks(recommendation);
  else if (view === 'discover-view' && !recommendedPlaylists && !recommendationRun) void loadRecommendations();
  if (view === 'search-view' && !searchRun) void loadSearchHistory();
  if (view === 'library-view' && previous?.view !== view) void refreshLibrary();
  if (view === 'admin-view') {
    void loadAdmin();
    void loadInvites();
  }
  const returnTo = screen.focusId ? $(screen.focusId) : null;
  (returnTo?.getClientRects().length ? returnTo : $('page-title')).focus({ preventScroll: true });
  const scroller = mobileLayout.matches ? document.scrollingElement : content;
  scroller.scrollTop = screen.scroll ?? 0;
}

function navigate(destination, focusId) {
  const scroller = mobileLayout.matches ? document.scrollingElement : content;
  const parent = { ...currentScreen, scroll: scroller.scrollTop, focusId };
  if (parent.view === 'library-view') parent.libraryTab = document.querySelector('.library-tab.selected').dataset.libraryTab;
  history.replaceState(parent, '');
  const screen = { ...destination, userId: currentUser.id };
  history.pushState(screen, '');
  showScreen(screen);
}

for (const button of document.querySelectorAll('.nav-button')) {
  button.addEventListener('click', () => {
    const view = button.dataset.view;
    if (view === currentScreen.view) {
      if (!$('page-back').hidden) history.back();
      return;
    }
    navigate({ view });
  });
}
$('page-back').addEventListener('click', () => history.back());
$('open-account').addEventListener('click', () => navigate({ view: 'library-view', account: true }, 'open-account'));
window.addEventListener('popstate', event => {
  const screen = event.state;
  if (!currentUser || screen?.userId !== currentUser.id || !Object.hasOwn(viewTitles, screen.view)) return;
  if (screen.view === 'admin-view' && currentUser.role !== 'admin') return;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  showScreen(screen);
});
for (const button of document.querySelectorAll('.library-tab')) {
  button.addEventListener('click', () => setLibraryTab(button.dataset.libraryTab));
}

function setLibraryTab(tab) {
  for (const button of document.querySelectorAll('.library-tab')) {
    const selected = button.dataset.libraryTab === tab;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  }
  for (const section of document.querySelectorAll('.library-section')) section.hidden = section.id !== `${tab}-tab`;
}

async function toggleFavorite(song) {
  const isFavorite = favoriteKeys.has(song.key);
  try {
    if (isFavorite) await api('favorites', { key: song.key }, 'DELETE');
    else await api('favorites', { song }, 'POST');
    await refreshLibrary();
  } catch (error) { showNotice(error.message, true); }
}

function openPlaylistName() {
  const dialog = $('playlist-name-dialog');
  $('playlist-name').value = '';
  $('playlist-name-status').textContent = '';
  dialog.showModal();
  $('playlist-name').select();
}

$('create-playlist').addEventListener('click', () => openPlaylistName());
$('import-playlist').addEventListener('click', () => {
  $('playlist-import-form').reset();
  $('playlist-import-status').textContent = '';
  $('playlist-import-dialog').showModal();
});
$('close-playlist-import').addEventListener('click', () => $('playlist-import-dialog').close());
$('playlist-import-form').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = event.submitter;
  const dialog = $('playlist-import-dialog');
  const status = $('playlist-import-status');
  const user = currentUser;
  const screen = currentScreen;
  submit.disabled = true;
  $('close-playlist-import').disabled = true;
  status.textContent = '正在读取歌单…';
  try {
    const playlist = await api('playlists/import', {
      link: $('playlist-import-link').value,
      name: $('playlist-import-name').value,
    }, 'POST');
    if (currentUser !== user) return;
    dialog.close();
    await refreshLibrary();
    if (currentUser !== user) return;
    if (currentScreen === screen) navigate({ view: 'library-view', playlistId: playlist.id }, `personal-playlist-${playlist.id}`);
    const skipped = playlist.skipped ? `，另有 ${playlist.skipped} 首未能导入` : '';
    showNotice(`已导入 ${playlist.count} 首歌曲${skipped}`);
  } catch (error) {
    if (dialog.open) status.textContent = error.message;
  } finally {
    submit.disabled = false;
    $('close-playlist-import').disabled = false;
  }
});
$('playlist-import-dialog').addEventListener('cancel', event => {
  if ($('close-playlist-import').disabled) event.preventDefault();
});
$('dialog-create-playlist').addEventListener('click', () => openPlaylistName());
$('close-playlist-name').addEventListener('click', () => $('playlist-name-dialog').close());
$('playlist-name-form').addEventListener('submit', async event => {
  event.preventDefault();
  const name = $('playlist-name').value.trim();
  const status = $('playlist-name-status');
  if (!name) {
    status.textContent = '请输入歌单名称。';
    return;
  }
  const dialog = $('playlist-name-dialog');
  const fromPicker = $('playlist-dialog').open;
  const startingScreen = currentScreen;
  const submit = event.submitter;
  submit.disabled = true;
  try {
    const playlist = await api('playlists', { name }, 'POST');
    dialog.close();
    await refreshLibrary();
    if (currentScreen === startingScreen) {
      if (fromPicker && $('playlist-dialog').open && playlistPick) {
        renderPlaylistPicker();
        await addSongToPlaylist(playlist.id);
      } else if (!fromPicker) {
        navigate({ view: 'library-view', playlistId: playlist.id }, `personal-playlist-${playlist.id}`);
      }
    }
  } catch (error) {
    status.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

$('edit-playlist').addEventListener('click', () => {
  const playlist = activePlaylist();
  if (!playlist) return;
  playlistEdit = { id: playlist.id, name: playlist.name, removed: new Set() };
  $('playlist-edit-name').value = playlist.name;
  $('playlist-edit-status').textContent = '';
  renderPlaylistDetail();
  $('cancel-playlist-edit').focus({ preventScroll: true });
});
$('cancel-playlist-edit').addEventListener('click', () => {
  playlistEdit = undefined;
  $('playlist-edit-status').textContent = '';
  renderPlaylistDetail();
  $('edit-playlist').focus({ preventScroll: true });
});
$('playlist-edit-name').addEventListener('input', () => {
  if (playlistEdit) updatePlaylistEditor(playlistEdit);
});
$('playlist-editor').addEventListener('submit', async event => {
  event.preventDefault();
  const draft = playlistEdit;
  if (!draft || draft.saving) return;
  const nameInput = $('playlist-edit-name');
  const name = nameInput.value.trim();
  if (!name || (name === draft.name && !draft.removed.size)) return;
  const user = currentUser;
  const status = $('playlist-edit-status');
  draft.saving = true;
  $('playlist-tracks').querySelectorAll('.remove-track').forEach(button => { button.disabled = true; });
  updatePlaylistEditor(draft);
  status.textContent = '正在保存…';
  try {
    const removeTracks = [...draft.removed];
    await api(`playlists/${draft.id}`, { name: name !== draft.name ? name : undefined, removeTracks }, 'PATCH');
    if (currentUser !== user) return;
    const playlist = libraryData.playlists.find(item => item.id === draft.id);
    if (playlist) {
      if (name !== draft.name) playlist.name = name;
      playlist.tracks = playlist.tracks.filter(song => !draft.removed.has(song.key));
    }
    if (playlistEdit === draft) {
      playlistEdit = undefined;
      status.textContent = '';
      renderPlaylistDetail();
      $('edit-playlist').focus({ preventScroll: true });
    }
    showNotice('歌单已保存');
    void refreshLibrary();
  } catch (error) {
    if (playlistEdit === draft) status.textContent = error.message;
  } finally {
    if (playlistEdit === draft) {
      draft.saving = false;
      $('playlist-tracks').querySelectorAll('.remove-track').forEach(button => { button.disabled = false; });
      updatePlaylistEditor(draft);
    }
  }
});

$('delete-playlist').addEventListener('click', () => {
  const playlist = activePlaylist();
  if (!playlistEdit || !playlist) return;
  $('playlist-delete-message').textContent = `「${playlist.name}」会从家听中删除。`;
  $('playlist-delete-status').textContent = '';
  $('playlist-delete-dialog').showModal();
});
$('cancel-playlist-delete').addEventListener('click', () => $('playlist-delete-dialog').close());
$('playlist-delete-dialog').addEventListener('cancel', event => {
  if ($('confirm-playlist-delete').disabled) event.preventDefault();
});
$('playlist-delete-form').addEventListener('submit', async event => {
  event.preventDefault();
  const startingScreen = currentScreen;
  const playlist = activePlaylist();
  const dialog = $('playlist-delete-dialog');
  const submit = $('confirm-playlist-delete');
  const cancel = $('cancel-playlist-delete');
  const user = currentUser;
  if (!playlistEdit || !playlist || submit.disabled) return;
  submit.disabled = cancel.disabled = true;
  try {
    await api(`playlists/${playlist.id}`, undefined, 'DELETE');
    if (currentUser !== user) return;
    dialog.close();
    libraryData.playlists = libraryData.playlists.filter(item => item.id !== playlist.id);
    renderPlaylists();
    if (currentScreen === startingScreen) history.back();
    showNotice('歌单已删除');
    void refreshLibrary();
  } catch (error) {
    if (dialog.open) $('playlist-delete-status').textContent = error.message;
  } finally {
    submit.disabled = cancel.disabled = false;
  }
});

function renderPlaylistPicker() {
  const list = $('playlist-picker-list');
  const playlists = libraryData.playlists.filter(playlist => playlist.id !== playlistPick?.playlistId);
  list.replaceChildren(...playlists.map(playlist => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'playlist-select';
    button.textContent = `${playlist.name} · ${playlist.tracks.length} 首`;
    button.addEventListener('click', () => void addSongToPlaylist(playlist.id));
    item.append(button);
    return item;
  }));
  const empty = $('playlist-picker-empty');
  empty.textContent = playlistPick?.playlistId ? '暂无其他歌单，可以新建一个。' : '还没有歌单，请先创建一个。';
  empty.hidden = playlists.length > 0;
}

async function openPlaylistPicker(song, playlistId) {
  const pick = { song, playlistId };
  playlistPick = pick;
  if (!libraryData.playlists.length) await refreshLibrary();
  if (playlistPick !== pick) return;
  renderPlaylistPicker();
  $('playlist-dialog').showModal();
}

async function addSongToPlaylist(playlistId) {
  const pick = playlistPick;
  if (!pick || playlistId === pick.playlistId) return;
  try {
    await api(`playlists/${playlistId}/tracks`, { song: pick.song }, 'POST');
    if (playlistPick !== pick) return;
    $('playlist-dialog').close();
    await refreshLibrary();
    showNotice(`已加入歌单`);
  } catch (error) { showNotice(error.message, true); }
}

$('clear-history').addEventListener('click', async () => {
  if (!libraryData.history.length) return;
  try { await api('history', undefined, 'DELETE'); await refreshLibrary(); }
  catch (error) { showNotice(error.message, true); }
});

async function loadAdmin() {
  if (currentUser?.role !== 'admin') return;
  try {
    const user = currentUser;
    const [settings, users] = await Promise.all([api('admin/settings'), api('admin/users')]);
    if (currentUser !== user) return;
    $('registration-enabled').checked = settings.registrationEnabled;
    renderUsers(users.users);
  } catch (error) { $('admin-status').textContent = error.message; }
}

async function loadInvites() {
  const user = currentUser;
  if (user?.role !== 'admin') return;
  try {
    const { invites } = await api('admin/invites');
    if (currentUser !== user) return;
    renderInvites(invites);
  } catch (error) { if (currentUser === user) $('invite-status').textContent = error.message; }
}

function renderInvites(invites) {
  const statusLabels = { active: '可使用', used: '已使用', expired: '已过期', revoked: '已撤销' };
  $('invites-list').replaceChildren(...invites.map(invite => {
    const item = document.createElement('li');
    item.className = 'user-row';
    const detail = document.createElement('div');
    detail.className = 'user-detail invite-detail';
    const label = document.createElement('span');
    const hint = `尾号 ${invite.hint}`;
    label.textContent = [invite.note, hint].filter(Boolean).join(' · ');
    const status = document.createElement('small');
    status.textContent = [
      statusLabels[invite.status],
      invite.status === 'used' ? invite.usedBy : '',
      invite.status === 'active' ? `${new Date(invite.expiresAt).toLocaleString()} 到期` : '',
    ].filter(Boolean).join(' · ');
    detail.append(label, status);
    item.append(detail);
    if (invite.status === 'active') {
      const revoke = actionButton('撤销', `撤销邀请码，${hint}`, 'destructive', async () => {
        if (!window.confirm(`撤销邀请码（${hint}）？`)) return;
        revoke.disabled = true;
        try {
          await api(`admin/invites/${invite.id}`, undefined, 'DELETE');
          if ($('new-invite').dataset.id === String(invite.id)) {
            $('new-invite').hidden = true;
            $('new-invite-code').value = '';
          }
          $('invite-status').textContent = '邀请码已撤销。';
          await loadInvites();
        } catch (error) { $('invite-status').textContent = error.message; }
        finally { revoke.disabled = false; }
      });
      item.append(revoke);
    }
    return item;
  }));
}

$('create-invite-form').addEventListener('submit', async event => {
  event.preventDefault();
  const user = currentUser;
  const submit = event.submitter;
  submit.disabled = true;
  $('invite-status').textContent = '';
  try {
    const { id, code } = await api('admin/invites', { note: $('invite-note').value }, 'POST');
    if (currentUser !== user) return;
    $('create-invite-form').reset();
    $('new-invite-code').value = code;
    $('new-invite').dataset.id = id;
    $('new-invite').hidden = false;
    await loadInvites();
  } catch (error) { if (currentUser === user) $('invite-status').textContent = error.message; }
  finally { submit.disabled = false; }
});

$('copy-invite').addEventListener('click', async () => {
  const input = $('new-invite-code');
  if (!input.value) return;
  try {
    await navigator.clipboard.writeText(input.value);
    $('invite-status').textContent = '邀请码已复制。';
  } catch {
    input.focus();
    input.select();
    $('invite-status').textContent = '请复制已选中的邀请码。';
  }
});

function renderUsers(users) {
  $('users-list').replaceChildren(...users.map(user => {
    const item = document.createElement('li');
    item.className = 'user-row';
    const detail = document.createElement('span');
    detail.className = 'user-detail';
    detail.textContent = `${user.username} · ${roleLabels[user.role]} · ${user.active ? '启用' : '已停用'}`;
    const actions = document.createElement('span');
    actions.className = 'user-actions';
    const activeButton = actionButton(user.active ? '停用' : '启用', `${user.active ? '停用' : '启用'}账户 ${user.username}`, '', async () => {
      try { await api(`admin/users/${user.id}`, { active: !user.active }, 'PATCH'); await loadAdmin(); }
      catch (error) { showNotice(error.message, true); }
    });
    activeButton.disabled = user.id === currentUser.id;
    const roleButton = actionButton(user.role === 'admin' ? '降为普通用户' : '设为系统管理员', `更改 ${user.username} 的权限`, '', async () => {
      try { await api(`admin/users/${user.id}`, { role: user.role === 'admin' ? 'user' : 'admin' }, 'PATCH'); await loadAdmin(); }
      catch (error) { showNotice(error.message, true); }
    });
    roleButton.disabled = user.id === currentUser.id;
    const passwordButton = actionButton('重置密码', `重置 ${user.username} 的密码`, '', async () => {
      const password = window.prompt(`输入 ${user.username} 的新密码，至少 8 个字符`);
      if (!password) return;
      try { await api(`admin/users/${user.id}`, { password }, 'PATCH'); await loadAdmin(); showNotice('密码已重置'); }
      catch (error) { showNotice(error.message, true); }
    });
    actions.append(activeButton, roleButton, passwordButton);
    item.append(detail, actions);
    return item;
  }));
}

$('registration-enabled').addEventListener('change', async event => {
  const toggle = event.target;
  const enabled = toggle.checked;
  toggle.disabled = true;
  try {
    const settings = await api('admin/settings', { registrationEnabled: enabled }, 'PUT');
    registrationEnabled = settings.registrationEnabled;
    toggle.checked = registrationEnabled;
    showNotice(registrationEnabled ? '已开启邀请码注册' : '已关闭注册');
  } catch (error) {
    toggle.checked = !enabled;
    showNotice(error.message, true);
  } finally { toggle.disabled = false; }
});
$('create-user-form').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = event.submitter;
  submit.disabled = true;
  $('admin-status').textContent = '';
  try {
    await api('admin/users', {
      username: $('new-username').value.trim(),
      password: $('new-password').value,
      role: $('new-role').value,
    }, 'POST');
    $('create-user-form').reset();
    $('admin-status').textContent = '账户已创建。';
    await loadAdmin();
  } catch (error) { $('admin-status').textContent = error.message; }
  finally { submit.disabled = false; }
});

const integrationDialog = $('integration-dialog');
let integrationRequest;

function clearIntegrationDetails() {
  $('integration-value').value = '';
  $('integration-secret').hidden = true;
  $('integration-details').textContent = '';
  $('integration-status').textContent = '';
  $('integration-actions').hidden = true;
  $('create-integration').hidden = true;
}

async function updateIntegration(method) {
  const request = new AbortController();
  integrationRequest = request;
  clearIntegrationDetails();
  $('integration-status').textContent = '正在读取授权状态…';
  try {
    const { token, value } = await api('account/integration-token', undefined, method, request.signal);
    if (request.signal.aborted || !integrationDialog.open) return;
    $('integration-status').textContent = method === 'DELETE' ? '已撤销授权。' : '';
    $('create-integration').hidden = Boolean(token);
    if (!token) return;
    const created = new Date(token.createdAt).toLocaleString();
    const used = token.lastUsedAt ? `上次使用于 ${new Date(token.lastUsedAt).toLocaleString()}` : '尚未使用';
    $('integration-details').textContent = `尾号 …${token.hint}，创建于 ${created}。${used}。`;
    $('integration-actions').hidden = false;
    if (value) {
      $('integration-value').value = value;
      $('integration-secret').hidden = false;
    }
  } catch (error) {
    if (!request.signal.aborted) $('integration-status').textContent = error.message;
  }
}

$('open-integration').addEventListener('click', () => {
  integrationDialog.showModal();
  void updateIntegration('GET');
});
$('close-integration').addEventListener('click', () => integrationDialog.close());
integrationDialog.addEventListener('close', () => {
  integrationRequest?.abort();
  clearIntegrationDetails();
});
$('create-integration').addEventListener('click', () => updateIntegration('POST'));
$('reset-integration').addEventListener('click', () => {
  if (confirm('重置后旧令牌立即失效，所有设备都需要更新令牌。继续吗？')) void updateIntegration('PUT');
});
$('revoke-integration').addEventListener('click', () => {
  if (confirm('撤销后，使用此令牌的设备将失去访问权限。继续吗？')) void updateIntegration('DELETE');
});
$('copy-integration').addEventListener('click', async () => {
  const input = $('integration-value');
  try {
    await navigator.clipboard.writeText(input.value);
    $('integration-status').textContent = '令牌已复制。';
  } catch {
    input.focus();
    input.select();
    $('integration-status').textContent = '请复制已选中的令牌。';
  }
});

$('change-password').addEventListener('click', () => {
  $('password-status').textContent = '';
  $('password-dialog').showModal();
});
$('close-password-dialog').addEventListener('click', () => $('password-dialog').close());
$('password-form').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    await api('account/password', {
      currentPassword: $('current-password').value,
      newPassword: $('new-account-password').value,
    }, 'POST');
    $('password-form').reset();
    $('password-dialog').close();
    showNotice('密码已修改');
  } catch (error) { $('password-status').textContent = error.message; }
});

function stopForSleepTimer() {
  setSleepTimer('0');
  pausePlayback();
  showNotice('睡眠定时已结束，播放已暂停。', true);
}

function renderPlaybackMode() {
  const description = playbackModes[playbackMode];
  const button = $('play-mode');
  button.dataset.mode = playbackMode;
  button.classList.toggle('is-set', playbackMode !== 'order');
  button.title = description + '，点按切换';
  button.setAttribute('aria-label', '播放模式：' + description);
}

function renderSleepTimer() {
  const timer = $('sleep-timer');
  let status = '';
  if (sleepDeadline) {
    const minutes = Math.max(1, Math.ceil((sleepDeadline - Date.now()) / 60_000));
    status = `还剩约 ${minutes} 分钟`;
  } else if (sleepTimerValue === 'track') {
    status = '当前歌曲播完后暂停';
  }
  const timerStatus = $('timer-status');
  timerStatus.textContent = status;
  timerStatus.hidden = !status;
  timer.classList.toggle('is-set', Boolean(status));
  timer.title = status ? `睡眠定时，${status}` : '睡眠定时已关闭';
  timer.setAttribute('aria-label', timer.title);
  for (const option of timerOptions) option.setAttribute('aria-pressed', String(option.dataset.duration === sleepTimerValue));
}

function updateSleepCountdown() {
  clearTimeout(sleepTimerId);
  const remaining = sleepDeadline - Date.now();
  if (remaining <= 0) {
    stopForSleepTimer();
    return;
  }
  renderSleepTimer();
  sleepTimerId = setTimeout(updateSleepCountdown, remaining % 60_000 || 60_000);
}

function setSleepTimer(value) {
  clearTimeout(sleepTimerId);
  sleepTimerValue = value;
  const minutes = Number(value);
  sleepDeadline = minutes > 0 ? Date.now() + minutes * 60_000 : 0;
  if (sleepDeadline) updateSleepCountdown();
  else renderSleepTimer();
}

for (const option of timerOptions) {
  option.addEventListener('click', () => {
    setSleepTimer(option.dataset.duration);
    closePanel();
  });
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && sleepDeadline) updateSleepCountdown();
});
audio.addEventListener('timeupdate', () => {
  if (sleepDeadline && Date.now() >= sleepDeadline) stopForSleepTimer();
});

$('play-mode').addEventListener('click', () => {
  const nextMode = (playbackModeOrder.indexOf(playbackMode) + 1) % playbackModeOrder.length;
  playbackMode = playbackModeOrder[nextMode];
  renderPlaybackMode();
  resetSequence();
  try { localStorage.setItem('home-music-playback-mode', playbackMode); } catch { /* Optional player preference. */ }
});

const startup = new AbortController();
const startupTimeout = setTimeout(() => startup.abort(), 8000);
api('session', undefined, 'GET', startup.signal).then(startApp).catch(error => {
  const message = error.status === 401 ? ''
    : navigator.onLine ? '暂时无法连接家听，请稍后重试。' : '当前离线，请联网后使用。';
  showGate(message);
}).finally(() => clearTimeout(startupTimeout));
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(console.warn);
