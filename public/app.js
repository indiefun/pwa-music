'use strict';

const $ = id => document.getElementById(id);
const audio = $('audio');
const panel = $('playing-panel');
const compact = matchMedia('(max-width: 760px)');
const icon = '/icon-192.png';
const sourceLabels = { netease: '网易云', qq: 'QQ 音乐', kuwo: '酷我', kugou: '酷狗', migu: '咪咕', soda: '汽水', apple: 'Apple Music', spotify: 'Spotify', jamendo: 'Jamendo', bilibili: 'B 站' };
const roleLabels = { admin: '系统管理员', user: '普通用户' };
const queue = [];
let recommendationRun;
let recommendedPlaylists;
let nextRecommendationBatch;
let selectedRecommendation;
let recommendationSongs = [];
let currentIndex = -1;
let searchRun;
let lyricRun;
let lyricCues = [];
let lyricsTrack = null;
let activeLyric;
let noticeTimer;
let sleepTimerId;
let sleepAtTrackEnd = false;
let currentUser = null;
let libraryData = { favorites: [], playlists: [], history: [], searches: [] };
let favoriteKeys = new Set();
let currentView = 'discover-view';
let currentLibraryTab = 'favorites';
let selectedPlaylistId = null;
let songForPlaylist = null;
let displayedSearchSongs = [];
let repeatMode = 'off';
let shuffleEnabled = false;
let playSequence = [];
let sequencePosition = -1;
let loggedTrackKey = null;
const priorityTrackKeys = [];

try {
  repeatMode = ['off', 'all', 'one'].includes(localStorage.getItem('home-music-repeat')) ? localStorage.getItem('home-music-repeat') : 'off';
  shuffleEnabled = localStorage.getItem('home-music-shuffle') === 'true';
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
  clearTimeout(sleepTimerId);
  sleepAtTrackEnd = false;
  $('sleep-timer').value = '0';
  playSequence = [];
  sequencePosition = -1;
  searchRun?.abort();
  lyricRun?.abort();
  lyricsTrack = null;
  $('lyrics-box').open = false;
  $('results').replaceChildren();
  $('search-status').textContent = '输入歌名或歌手开始搜索。';
  $('query').value = '';
  displayedSearchSongs = [];
  showNotice('');
  setPanel(false);
  renderCurrent();
}

function showGate(message = '') {
  const returningFromPlayer = currentUser !== null;
  clearPlayer();
  currentUser = null;
  libraryData = { favorites: [], playlists: [], history: [], searches: [] };
  selectedPlaylistId = null;
  favoriteKeys = new Set();
  recommendationRun?.abort();
  recommendedPlaylists = undefined;
  nextRecommendationBatch = undefined;
  selectedRecommendation = undefined;
  recommendationSongs = [];
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  $('app').hidden = true;
  $('header-actions').hidden = true;
  $('admin-nav').hidden = true;
  $('home').hidden = false;
  $('gate').hidden = true;
  $('home-intro').hidden = false;
  $('home-status').textContent = message;
  $('home-status').hidden = !message;
  $('login-status').textContent = '';
  if (location.pathname !== '/') history.replaceState(null, '', '/');
  if (returningFromPlayer) void loadPublicConfig();
}

async function loadPublicConfig() {
  try {
    const config = await api('public-config');
    $('show-register').hidden = !config.registrationEnabled;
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
  $('header-actions').hidden = false;
  $('account-name').textContent = currentUser.username;
  $('account-role').textContent = roleLabels[currentUser.role];
  $('admin-nav').hidden = currentUser.role !== 'admin';
  $('repeat-mode').value = repeatMode;
  $('shuffle-mode').checked = shuffleEnabled;
  if (location.pathname !== '/player') history.replaceState(null, '', '/player');
  setView('discover-view');
  void refreshLibrary();
}

$('open-login').addEventListener('click', () => {
  $('home-intro').hidden = true;
  $('gate').hidden = false;
  $('register-form').hidden = true;
  $('login-form').hidden = false;
  $('login-status').textContent = '';
  $('username').focus();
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
  $('login-form').hidden = true;
  $('register-form').hidden = false;
  $('register-status').textContent = '';
  $('register-username').focus();
});
$('cancel-register').addEventListener('click', () => {
  $('register-form').hidden = true;
  $('login-form').hidden = false;
});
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
      item.append(actionButton('下首', `将《${song.name}》设为下一首`, 'next-track', () => insertNext(song)));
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

async function search() {
  searchRun?.abort();
  const q = $('query').value.trim();
  if (!q) return;
  const run = new AbortController();
  searchRun = run;
  const params = new URLSearchParams({ q, source: $('source').value });
  $('results').replaceChildren();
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
    showNotice(`《${song.name}》已在队列中`);
    return;
  }
  const insertAt = currentIndex >= 0 ? currentIndex + 1 : 0;
  queue.splice(insertAt, 0, song);
  priorityTrackKeys.unshift(song.key);
  resetSequence();
  renderQueue();
  showNotice(`《${song.name}》将于下一首播放`);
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
  $('clear-queue').hidden = queue.length === 0;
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

function setPanel(open) {
  panel.classList.toggle('open', compact.matches && open);
  $('open-panel').setAttribute('aria-expanded', String(!compact.matches || open));
  $('open-panel').disabled = !compact.matches;
}
$('open-panel').addEventListener('click', () => setPanel(!panel.classList.contains('open')));
$('close-panel').addEventListener('click', () => { setPanel(false); $('open-panel').focus(); });
compact.addEventListener('change', () => setPanel(false));
setPanel(false);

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
  $('transport-title').textContent = title;
  $('transport-artist').textContent = subtitle || '播放队列';
  artwork($('artwork').firstElementChild, song?.cover, '/icon-512.png');
  artwork($('transport-cover'), song?.cover);
  $('lyrics-box').hidden = !song;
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
    lyricsTrack = null;
    lyricRun?.abort();
    lyricCues = [];
    activeLyric = null;
    $('lyrics').replaceChildren();
  }
  renderCurrent();
  const expected = audio.src;
  showNotice('');
  audio.play().catch(error => {
    if (error.name === 'AbortError' || audio.src !== expected) return;
    if (error.name === 'NotAllowedError') showNotice('点按播放继续听歌。', true);
    else void reportPlaybackError(expected);
  });
  if ($('lyrics-box').open) void loadLyrics();
}

function resume() {
  if (currentIndex < 0 && queue.length) playAt(0);
  else playAt(Math.max(currentIndex, 0), Boolean(audio.error), 'keep');
}

function shuffledIndex() {
  if (queue.length <= 1) return currentIndex;
  const choices = queue.map((_, index) => index).filter(index => index !== currentIndex);
  return choices[Math.floor(Math.random() * choices.length)];
}

function next() {
  if (!queue.length) return;
  while (priorityTrackKeys.length) {
    const priorityKey = priorityTrackKeys.shift();
    const priorityIndex = queue.findIndex(track => track.key === priorityKey);
    if (priorityIndex >= 0) { playAt(priorityIndex); return; }
  }
  if (shuffleEnabled) {
    const index = shuffledIndex();
    if (index === currentIndex && repeatMode === 'all') { playAt(currentIndex, true, 'keep'); return; }
    playSequence = playSequence.slice(0, sequencePosition + 1);
    playSequence.push(index);
    sequencePosition = playSequence.length - 1;
    playAt(index, false, 'keep');
    return;
  }
  if (currentIndex < queue.length - 1) playAt(currentIndex + 1);
  else if (repeatMode === 'all') playAt(0);
}

function previous() {
  if (!queue.length) return;
  if (audio.currentTime > 3) { seek(0); return; }
  if (shuffleEnabled && sequencePosition > 0) {
    sequencePosition--;
    playAt(playSequence[sequencePosition], false, 'keep');
  } else if (currentIndex > 0) playAt(currentIndex - 1);
  else if (repeatMode === 'all') playAt(queue.length - 1);
}

function handleEnded() {
  if (sleepAtTrackEnd) {
    stopForSleepTimer();
    return;
  }
  if (repeatMode === 'one' && currentIndex >= 0) {
    playAt(currentIndex, true, 'keep');
    return;
  }
  loggedTrackKey = null;
  if (shuffleEnabled) next();
  else if (currentIndex < queue.length - 1) next();
  else if (repeatMode === 'all' && queue.length) playAt(0);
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
      if (currentView === 'library-view') void refreshLibrary();
    }).catch(() => {});
  }
});

function updateLyrics() {
  if (!$('lyrics-box').open || !lyricCues.length) return;
  const cue = lyricCues.findLast(line => line.time <= audio.currentTime);
  if (activeLyric === cue?.element) return;
  activeLyric?.classList.remove('active');
  activeLyric = cue?.element;
  activeLyric?.classList.add('active');
  if (activeLyric) $('lyrics').scrollTop = activeLyric.offsetTop - $('lyrics').offsetTop - 30;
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
    if (!lyric) { list.textContent = '暂无歌词。'; return; }
    lyricCues = [];
    for (const line of lyric.split(/\r?\n/)) {
      const stamps = [...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
      const words = line.replace(/\[[^\]]+\]|<\d+:[^>]+>/g, '').trim();
      if (!words) continue;
      for (const [, minutes, seconds] of stamps) {
        const element = document.createElement('p');
        element.textContent = words;
        lyricCues.push({ time: 60 * Number(minutes) + Number(seconds), element });
      }
    }
    if (!lyricCues.length) { list.textContent = lyric; return; }
    lyricCues.sort((a, b) => a.time - b.time);
    list.replaceChildren(...lyricCues.map(cue => cue.element));
    updateLyrics();
  } catch {
    if (!run.signal.aborted) { list.textContent = '暂时无法加载歌词。'; lyricsTrack = null; }
  }
}
$('lyrics-box').addEventListener('toggle', () => { if ($('lyrics-box').open) void loadLyrics(); });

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
  $('searches-list').replaceChildren(...libraryData.searches.map(item => {
    const li = document.createElement('li');
    li.className = 'search-record';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'search-record-button';
    button.textContent = item.query;
    button.addEventListener('click', () => {
      setView('search-view');
      $('query').value = item.query;
      void search();
    });
    li.append(button);
    return li;
  }));
  $('searches-empty').hidden = libraryData.searches.length > 0;
}

function renderPlaylists() {
  const playlists = libraryData.playlists;
  if (!playlists.some(playlist => playlist.id === selectedPlaylistId)) selectedPlaylistId = playlists[0]?.id ?? null;
  $('playlists-list').replaceChildren(...playlists.map(playlist => {
    const item = document.createElement('li');
    item.className = 'playlist-item';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'playlist-select';
    button.classList.toggle('selected', playlist.id === selectedPlaylistId);
    button.dataset.id = String(playlist.id);
    button.textContent = `${playlist.name} · ${playlist.tracks.length} 首`;
    button.addEventListener('click', () => {
      selectedPlaylistId = playlist.id;
      renderPlaylists();
    });
    item.append(button);
    return item;
  }));
  $('playlists-empty').hidden = playlists.length > 0;
  const activePlaylist = playlists.find(playlist => playlist.id === selectedPlaylistId);
  $('playlist-detail').hidden = !activePlaylist;
  if (!activePlaylist) return;
  $('playlist-title').textContent = activePlaylist.name;
  $('playlist-tracks').replaceChildren(...activePlaylist.tracks.map(song => trackRow(song, 'playlist', -1, activePlaylist.id)));
  $('playlist-empty').hidden = activePlaylist.tracks.length > 0;
  for (const item of $('playlists-list').children) {
    item.querySelector('button').classList.toggle('selected', Number(item.querySelector('button').dataset.id) === selectedPlaylistId);
  }
}

function renderRecommendations() {
  const list = $('recommendations');
  list.replaceChildren(...(recommendedPlaylists ?? []).map(playlist => {
    const item = document.createElement('li');
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'recommendation-card';
    const image = document.createElement('img');
    image.alt = '';
    image.loading = 'lazy';
    artwork(image, playlist.cover);
    const name = document.createElement('strong');
    name.textContent = playlist.name;
    const source = document.createElement('small');
    source.textContent = sourceLabels[playlist.source] || playlist.source;
    card.append(image, name, source);
    card.addEventListener('click', () => void openRecommendation(playlist));
    item.append(card);
    return item;
  }));
}

async function loadRecommendations(batch = 0) {
  recommendationRun?.abort();
  const run = new AbortController();
  recommendationRun = run;
  selectedRecommendation = undefined;
  recommendationSongs = [];
  $('recommendation-detail').hidden = true;
  $('recommendation-tracks').hidden = true;
  $('recommendations-overview').hidden = false;
  renderRecommendations();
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
  }
}

function renderRecommendationTracks() {
  $('recommendation-tracks').replaceChildren(...recommendationSongs.map(song => trackRow(song, 'recommendation')));
  $('play-recommendation').disabled = recommendationSongs.length === 0;
}

async function openRecommendation(playlist) {
  recommendationRun?.abort();
  const run = new AbortController();
  recommendationRun = run;
  selectedRecommendation = playlist;
  recommendationSongs = [];
  $('recommendations-overview').hidden = true;
  $('recommendation-detail').hidden = false;
  $('recommendation-tracks').hidden = false;
  $('recommendation-title').textContent = playlist.name;
  $('play-recommendation').textContent = '播放全部';
  renderRecommendationTracks();
  $('recommendation-back').focus();
  const status = $('recommendation-status');
  status.textContent = '正在加载歌曲…';
  try {
    const params = new URLSearchParams({ playlist: playlist.token });
    const { songs, truncated } = await api(`recommendations/tracks?${params}`, undefined, 'GET', run.signal);
    if (run.signal.aborted) return;
    recommendationSongs = songs;
    $('play-recommendation').textContent = truncated ? `播放前 ${songs.length} 首` : '播放全部';
    renderRecommendationTracks();
    status.textContent = songs.length ? `${truncated ? '显示前 ' : ''}${songs.length} 首歌曲` : '这个歌单暂无可播放的歌曲。';
  } catch (error) {
    if (!run.signal.aborted) status.textContent = error.message;
  }
}

$('refresh-recommendations').addEventListener('click', () => void loadRecommendations(nextRecommendationBatch ?? 0));
$('recommendation-back').addEventListener('click', () => {
  recommendationRun?.abort();
  selectedRecommendation = undefined;
  recommendationSongs = [];
  $('recommendation-detail').hidden = true;
  $('recommendation-tracks').hidden = true;
  $('recommendations-overview').hidden = false;
  $('recommendation-status').textContent = '';
  const refresh = $('refresh-recommendations');
  refresh.disabled = nextRecommendationBatch === null;
  (refresh.disabled ? $('recommendations').querySelector('button') : refresh)?.focus();
});
$('play-recommendation').addEventListener('click', () => {
  if (!recommendationSongs.length) return;
  queue.splice(0, queue.length, ...recommendationSongs);
  priorityTrackKeys.length = 0;
  const start = shuffleEnabled ? Math.floor(Math.random() * queue.length) : 0;
  playAt(start, true);
});

function setView(viewId) {
  if (viewId === 'admin-view' && currentUser?.role !== 'admin') return;
  currentView = viewId;
  $('discover-view').hidden = viewId !== 'discover-view';
  $('search-view').hidden = viewId !== 'search-view';
  $('library-view').hidden = viewId !== 'library-view';
  $('admin-view').hidden = viewId !== 'admin-view';
  for (const button of document.querySelectorAll('.nav-button')) {
    const selected = button.dataset.view === viewId;
    button.classList.toggle('selected', selected);
    if (selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  setPanel(false);
  if (viewId === 'discover-view' && !recommendedPlaylists && !selectedRecommendation) void loadRecommendations();
  if (viewId === 'library-view') void refreshLibrary();
  if (viewId === 'admin-view') void loadAdmin();
}

for (const button of document.querySelectorAll('.nav-button')) {
  button.addEventListener('click', () => setView(button.dataset.view));
}
for (const button of document.querySelectorAll('.library-tab')) {
  button.addEventListener('click', () => setLibraryTab(button.dataset.libraryTab));
}

function setLibraryTab(tab) {
  currentLibraryTab = tab;
  for (const button of document.querySelectorAll('.library-tab')) button.classList.toggle('selected', button.dataset.libraryTab === tab);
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

async function createPlaylist(name) {
  const cleaned = name.trim();
  if (!cleaned) return null;
  try {
    const playlist = await api('playlists', { name: cleaned }, 'POST');
    selectedPlaylistId = playlist.id;
    await refreshLibrary();
    return playlist;
  } catch (error) {
    showNotice(error.message, true);
    return null;
  }
}

$('create-playlist').addEventListener('click', async () => {
  const name = window.prompt('输入歌单名称');
  if (name) await createPlaylist(name);
});
$('rename-playlist').addEventListener('click', async () => {
  const playlist = libraryData.playlists.find(item => item.id === selectedPlaylistId);
  if (!playlist) return;
  const name = window.prompt('输入新的歌单名称', playlist.name);
  if (!name?.trim()) return;
  try {
    await api(`playlists/${playlist.id}`, { name: name.trim() }, 'PATCH');
    await refreshLibrary();
  } catch (error) { showNotice(error.message, true); }
});
$('delete-playlist').addEventListener('click', async () => {
  const playlist = libraryData.playlists.find(item => item.id === selectedPlaylistId);
  if (!playlist || !window.confirm(`删除歌单「${playlist.name}」？`)) return;
  try {
    await api(`playlists/${playlist.id}`, undefined, 'DELETE');
    selectedPlaylistId = null;
    await refreshLibrary();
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

$('dialog-create-playlist').addEventListener('click', async () => {
  const name = window.prompt('输入歌单名称');
  if (!name) return;
  const playlist = await createPlaylist(name);
  if (playlist && songForPlaylist) await addSongToPlaylist(playlist.id);
});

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
$('clear-searches').addEventListener('click', async () => {
  if (!libraryData.searches.length) return;
  try { await api('search-history', undefined, 'DELETE'); await refreshLibrary(); }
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
    $('show-register').hidden = !settings.registrationEnabled;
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
  clearTimeout(sleepTimerId);
  sleepTimerId = null;
  sleepAtTrackEnd = false;
  $('sleep-timer').value = '0';
  audio.pause();
  showNotice('睡眠定时已结束，播放已暂停。', true);
}

$('sleep-timer').addEventListener('change', event => {
  clearTimeout(sleepTimerId);
  sleepTimerId = null;
  sleepAtTrackEnd = event.target.value === 'track';
  if (sleepAtTrackEnd) {
    showNotice('当前歌曲结束后停止播放');
    return;
  }
  const minutes = Number(event.target.value);
  if (minutes > 0) {
    sleepTimerId = setTimeout(stopForSleepTimer, minutes * 60_000);
    showNotice(`${minutes} 分钟后停止播放`);
  }
});

$('repeat-mode').addEventListener('change', event => {
  repeatMode = event.target.value;
  try { localStorage.setItem('home-music-repeat', repeatMode); } catch { /* Optional player preference. */ }
});
$('shuffle-mode').addEventListener('change', event => {
  shuffleEnabled = event.target.checked;
  resetSequence();
  try { localStorage.setItem('home-music-shuffle', String(shuffleEnabled)); } catch { /* Optional player preference. */ }
});

api('session').then(startApp).catch(error => {
  const message = error.status === 401 ? '' : navigator.onLine ? error.message : '当前离线，请联网后使用。';
  showGate(message);
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(console.warn);
