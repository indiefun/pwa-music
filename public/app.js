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
const sourceLabels = { netease: '网易云', qq: 'QQ 音乐', kuwo: '酷我', kugou: '酷狗', migu: '咪咕', soda: '汽水', apple: 'Apple Music', spotify: 'Spotify', jamendo: 'Jamendo', bilibili: 'B 站' };
const roleLabels = { admin: '系统管理员', user: '普通用户' };
const queue = [];
let recommendationRun;
let recommendationTracksRun;
let recommendedPlaylists;
let nextRecommendationBatch;
let recommendationSongs = [];
let currentIndex = -1;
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
let libraryData = { favorites: [], playlists: [], history: [] };
let favoriteKeys = new Set();
let currentScreen;
let songForPlaylist = null;
let registrationEnabled = false;
let displayedSearchSongs = [];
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
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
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
  songForPlaylist = null;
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
  $('home-status').textContent = message;
  $('home-status').hidden = !message;
  $('login-status').textContent = '';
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
  $(registering ? 'register-username' : 'username').focus();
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
$('cancel-register').addEventListener('click', () => showAuthForm(false));
$('register-form').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = event.submitter;
  submit.disabled = true;
  $('register-status').textContent = '';
  try {
    await api('register', { username: $('register-username').value.trim(), password: $('register-password').value }, 'POST');
    $('register-password').value = '';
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

function trackRow(song, kind = 'result', index = -1, playlistId = null) {
  const item = document.createElement('li');
  item.className = 'track';
  if (kind === 'queue' && index === currentIndex) item.classList.add('active');
  const button = document.createElement('button');
  button.className = 'track-main';
  button.type = 'button';
  const image = document.createElement('img');
  image.alt = '';
  image.loading = 'lazy';
  artwork(image, song.cover);
  const label = document.createElement('span');
  label.className = 'track-label';
  const name = document.createElement('strong');
  name.className = 'track-name';
  name.textContent = song.name;
  const meta = document.createElement('small');
  meta.className = 'track-meta';
  meta.textContent = [song.artist, song.album, sourceLabels[song.source] || song.source, song.preview ? '试听' : ''].filter(Boolean).join(' · ');
  label.append(name, meta);
  button.append(image, label);
  button.addEventListener('click', () => {
    if (kind === 'queue') playAt(index);
    else playAt(enqueue(song));
  });
  item.append(button);

  if (kind === 'queue') {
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
    item.append(actionButton('↑', `将《${song.name}》上移`, 'move-track', () => moveQueueItem(index, index - 1)));
    item.append(actionButton('↓', `将《${song.name}》下移`, 'move-track', () => moveQueueItem(index, index + 1)));
    item.append(actionButton('×', `从队列移除《${song.name}》`, 'remove-track', () => removeQueueItem(index)));
    return item;
  }

  if (kind === 'playlist') {
    item.append(actionButton('移除', `从歌单移除《${song.name}》`, 'remove-track', () => removeFromPlaylist(playlistId, song.key)));
  } else {
    const isFavorite = favoriteKeys.has(song.key);
    item.append(actionButton(isFavorite ? '♥' : '♡', isFavorite ? `取消收藏《${song.name}》` : `收藏《${song.name}》`, 'favorite-track', () => toggleFavorite(song)));
    if (kind !== 'favorite') {
      item.append(actionButton('下一首', `将《${song.name}》设为下一首`, 'next-track', () => insertNext(song)));
      item.append(actionButton('歌单', `将《${song.name}》加入歌单`, 'playlist-track', () => openPlaylistPicker(song)));
    } else {
      item.append(actionButton('歌单', `将《${song.name}》加入歌单`, 'playlist-track', () => openPlaylistPicker(song)));
    }
  }
  return item;
}

function renderSearchResults() {
  $('results').replaceChildren(...displayedSearchSongs.map(song => trackRow(song, 'result')));
}

function resetSearchResults() {
  searchRun?.abort();
  searchRun = undefined;
  displayedSearchSongs = [];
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
  displayedSearchSongs = [];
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
    displayedSearchSongs = songs;
    renderSearchResults();
    $('search-status').textContent = songs.length ? `找到 ${songs.length} 首歌曲` : '没有找到歌曲，试试其他关键词或音源。';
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
  if (existing >= 0) {
    showNotice(`《${song.name}》已在播放列表中`);
    return;
  }
  const insertAt = currentIndex >= 0 ? currentIndex + 1 : 0;
  queue.splice(insertAt, 0, song);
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
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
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
  $('queue').replaceChildren(...queue.map((track, index) => trackRow(track, 'queue', index)));
  $('queue-empty').hidden = queue.length > 0;
  $('queue-count').textContent = queue.length ? `${queue.length} 首` : '';
  $('queue-actions').hidden = queue.length === 0;
  $('play').disabled = !queue.length;
  $('previous').disabled = !queue.length;
  $('next').disabled = !queue.length;
  setupMediaActions();
}

$('clear-queue').addEventListener('click', () => {
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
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
  const subtitle = song ? [song.artist, song.album, song.preview ? '试听' : ''].filter(Boolean).join(' · ') : '';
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

function playAt(index, reload = false, sequenceAction = 'reset') {
  const song = queue[index];
  if (!song) return;
  if (sequenceAction === 'reset') {
    playSequence = [index];
    sequencePosition = 0;
  }
  const changedTrack = index !== currentIndex;
  currentIndex = index;
  if (changedTrack || reload) {
    audio.src = `/api/stream?${new URLSearchParams({ track: song.token })}`;
    audio.load();
    resetLyrics();
  }
  renderCurrent();
  const expected = audio.src;
  showNotice('');
  audio.play().catch(error => {
    if (error.name === 'AbortError' || audio.src !== expected) return;
    if (error.name === 'NotAllowedError') showNotice('点按播放继续听歌。', true);
    else void reportPlaybackError(expected);
  });
  if (activePlayerPanel === 'lyrics') void loadLyrics();
}

function resume() {
  if (currentIndex < 0 && queue.length) playAt(0);
  else playAt(Math.max(currentIndex, 0), Boolean(audio.error), 'keep');
}

function shuffledIndex() {
  const choices = queue.map((_, index) => index).filter(index => index !== currentIndex);
  return choices.length ? choices[Math.floor(Math.random() * choices.length)] : -1;
}

function next() {
  if (!queue.length) return;
  while (priorityTrackKeys.length) {
    const priorityKey = priorityTrackKeys.shift();
    const priorityIndex = queue.findIndex(track => track.key === priorityKey);
    if (priorityIndex >= 0) { playAt(priorityIndex); return; }
  }
  if (playbackMode === 'shuffle') {
    const index = shuffledIndex();
    if (index < 0) return;
    playSequence = playSequence.slice(0, sequencePosition + 1);
    playSequence.push(index);
    sequencePosition = playSequence.length - 1;
    playAt(index, false, 'keep');
    return;
  }
  if (currentIndex < queue.length - 1) playAt(currentIndex + 1);
  else if (playbackMode === 'all') playAt(0, audio.ended && currentIndex === 0);
}

function previous() {
  if (!queue.length) return;
  if (audio.currentTime > 3) { seek(0); return; }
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
  if (playbackMode === 'one' && currentIndex >= 0) {
    playAt(currentIndex, true, 'keep');
    return;
  }
  loggedTrackKey = null;
  next();
}

$('play').addEventListener('click', () => { if (audio.paused) resume(); else audio.pause(); });
$('next').addEventListener('click', next);
$('previous').addEventListener('click', previous);
audio.addEventListener('ended', handleEnded);

async function reportPlaybackError(expected) {
  if (!expected || expected !== audio.src) return;
  showNotice(navigator.onLine ? '这首歌暂时无法播放，试试其他音源或切到下一首。' : '当前离线，请联网后重试。', true);
  if (navigator.onLine) {
    try { await api('session'); } catch { /* Expired sessions return to the login screen. */ }
  }
}
audio.addEventListener('error', () => { void reportPlaybackError(audio.src); });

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
  $('play').setAttribute('aria-label', audio.paused ? '播放' : '暂停');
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
    pause: queue.length ? () => audio.pause() : null,
    previoustrack: queue.length ? previous : null,
    nexttrack: queue.length ? next : null,
    seekto: ({ seekTime }) => seek(seekTime),
    seekbackward: ({ seekOffset }) => seek(audio.currentTime - (seekOffset || 10)),
    seekforward: ({ seekOffset }) => seek(audio.currentTime + (seekOffset || 10)),
  };
  for (const [action, handler] of Object.entries(actions)) {
    try { session.setActionHandler(action, handler); } catch { /* Action unavailable on this device. */ }
  }
}

audio.addEventListener('play', () => {
  const song = queue[currentIndex];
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
  const song = queue[currentIndex];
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
  try {
    const user = currentUser;
    const updatedLibrary = await api('library');
    if (currentUser !== user || !user) return;
    libraryData = updatedLibrary;
    favoriteKeys = new Set(libraryData.favorites.map(song => song.key));
    renderLibrary();
    renderSearchResults();
    renderRecommendationTracks();
  } catch (error) {
    if (currentUser) showNotice(error.message, true);
  }
}

function renderLibrary() {
  $('favorites-list').replaceChildren(...libraryData.favorites.map(song => trackRow(song, 'favorite')));
  $('favorites-empty').hidden = libraryData.favorites.length > 0;
  renderPlaylists();
  $('history-list').replaceChildren(...libraryData.history.map(item => trackRow(item.song, 'history')));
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
  const activePlaylist = playlists.find(playlist => playlist.id === currentScreen.playlistId);
  const tracks = activePlaylist?.tracks ?? [];
  $('playlist-title').textContent = activePlaylist?.name ?? '歌单';
  $('playlist-meta').textContent = activePlaylist ? `${tracks.length} 首歌曲` : '歌单已删除';
  $('rename-playlist').hidden = !activePlaylist;
  $('delete-playlist').hidden = !activePlaylist;
  $('playlist-tracks').replaceChildren(...tracks.map(song => trackRow(song, 'playlist', -1, activePlaylist.id)));
  $('playlist-empty').hidden = !activePlaylist || tracks.length > 0;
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
  $('recommendation-tracks').replaceChildren(...recommendationSongs.map(song => trackRow(song, 'recommendation')));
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
$('play-recommendation').addEventListener('click', () => {
  if (!recommendationSongs.length) return;
  queue.splice(0, queue.length, ...recommendationSongs);
  priorityTrackKeys.length = 0;
  const start = playbackMode === 'shuffle' ? Math.floor(Math.random() * queue.length) : 0;
  playAt(start, true);
});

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
  if (view === 'admin-view') void loadAdmin();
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

function openPlaylistName(playlist) {
  const dialog = $('playlist-name-dialog');
  dialog.dataset.playlistId = playlist?.id ?? '';
  $('playlist-name-title').textContent = playlist ? '重命名歌单' : '新建歌单';
  $('playlist-name').value = playlist?.name ?? '';
  $('playlist-name-status').textContent = '';
  dialog.showModal();
  $('playlist-name').select();
}

$('create-playlist').addEventListener('click', () => openPlaylistName());
$('dialog-create-playlist').addEventListener('click', () => openPlaylistName());
$('close-playlist-name').addEventListener('click', () => $('playlist-name-dialog').close());
$('rename-playlist').addEventListener('click', () => {
  const playlist = libraryData.playlists.find(item => item.id === currentScreen.playlistId);
  if (playlist) openPlaylistName(playlist);
});
$('playlist-name-form').addEventListener('submit', async event => {
  event.preventDefault();
  const name = $('playlist-name').value.trim();
  const status = $('playlist-name-status');
  if (!name) {
    status.textContent = '请输入歌单名称。';
    return;
  }
  const dialog = $('playlist-name-dialog');
  const editId = dialog.dataset.playlistId;
  const fromPicker = $('playlist-dialog').open;
  const startingScreen = currentScreen;
  const submit = event.submitter;
  submit.disabled = true;
  try {
    const playlist = editId
      ? await api(`playlists/${editId}`, { name }, 'PATCH')
      : await api('playlists', { name }, 'POST');
    dialog.close();
    await refreshLibrary();
    if (!editId && currentScreen === startingScreen) {
      if (fromPicker && $('playlist-dialog').open && songForPlaylist) {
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
$('delete-playlist').addEventListener('click', async () => {
  const startingScreen = currentScreen;
  const playlist = libraryData.playlists.find(item => item.id === startingScreen.playlistId);
  if (!playlist || !window.confirm(`删除歌单「${playlist.name}」？`)) return;
  try {
    await api(`playlists/${playlist.id}`, undefined, 'DELETE');
    await refreshLibrary();
    if (currentScreen === startingScreen) history.back();
  } catch (error) { showNotice(error.message, true); }
});

function renderPlaylistPicker() {
  const list = $('playlist-picker-list');
  list.replaceChildren(...libraryData.playlists.map(playlist => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'playlist-select';
    button.textContent = `${playlist.name} · ${playlist.tracks.length} 首`;
    button.addEventListener('click', () => void addSongToPlaylist(playlist.id));
    item.append(button);
    return item;
  }));
  $('playlist-picker-empty').hidden = libraryData.playlists.length > 0;
}

async function openPlaylistPicker(song) {
  songForPlaylist = song;
  if (!libraryData.playlists.length) await refreshLibrary();
  renderPlaylistPicker();
  $('playlist-dialog').showModal();
}

async function addSongToPlaylist(playlistId) {
  if (!songForPlaylist) return;
  try {
    await api(`playlists/${playlistId}/tracks`, { song: songForPlaylist }, 'POST');
    $('playlist-dialog').close();
    await refreshLibrary();
    showNotice(`已加入歌单`);
  } catch (error) { showNotice(error.message, true); }
}

async function removeFromPlaylist(playlistId, key) {
  try {
    await api(`playlists/${playlistId}/tracks`, { key }, 'DELETE');
    await refreshLibrary();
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
  try {
    const settings = await api('admin/settings', { registrationEnabled: event.target.checked }, 'PUT');
    registrationEnabled = settings.registrationEnabled;
    showNotice(settings.registrationEnabled ? '已开放注册' : '已关闭注册');
  } catch (error) {
    event.target.checked = !event.target.checked;
    showNotice(error.message, true);
  }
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
  audio.pause();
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

api('session').then(startApp).catch(error => {
  const message = error.status === 401 ? '' : navigator.onLine ? error.message : '当前离线，请联网后使用。';
  showGate(message);
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(console.warn);
