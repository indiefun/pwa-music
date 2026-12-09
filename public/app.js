'use strict';

const $ = id => document.getElementById(id);
const audio = $('audio');
const panel = $('playing-panel');
const compact = matchMedia('(max-width: 760px)');
const icon = '/icon-192.png';
const sourceLabels = { netease: '网易云', qq: 'QQ 音乐', kuwo: '酷我', kugou: '酷狗', migu: '咪咕', soda: '汽水', apple: 'Apple Music', spotify: 'Spotify', jamendo: 'Jamendo', bilibili: 'B 站' };
const queue = [];
let currentIndex = -1;
let searchRun;
let lyricRun;
let lyricCues = [];
let lyricsTrack = null;
let activeLyric;
let noticeTimer;

async function api(path, body, signal) {
  const options = body === undefined ? { signal } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  };
  const response = await fetch(`/api/${path}`, options);
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && path !== 'login') showGate();
    throw new Error(result.error || '请求失败，请稍后重试。');
  }
  return result;
}

function showGate(message = '') {
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  queue.length = 0;
  currentIndex = -1;
  searchRun?.abort();
  lyricRun?.abort();
  lyricsTrack = null;
  $('lyrics-box').open = false;
  $('results').replaceChildren();
  $('search-status').textContent = '输入歌名或歌手开始搜索。';
  $('query').value = '';
  $('app').hidden = true;
  $('logout').hidden = true;
  $('gate').hidden = false;
  $('login-status').textContent = message;
  showNotice('');
  setPanel(false);
  renderCurrent();
}

function startApp(session) {
  const select = $('source');
  select.length = 1;
  for (const source of session.sources) select.add(new Option(sourceLabels[source] || source, source));
  $('gate').hidden = true;
  $('app').hidden = false;
  $('logout').hidden = false;
  renderCurrent();
}

$('login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = event.submitter;
  submit.disabled = true;
  $('login-status').textContent = '';
  try {
    await api('login', { password: $('password').value });
    $('password').value = '';
    startApp(await api('session'));
  } catch (error) {
    $('login-status').textContent = navigator.onLine ? error.message : '当前离线，请联网后登录。';
  } finally { submit.disabled = false; }
});

$('logout').addEventListener('click', async () => {
  try { await api('logout', {}); showGate(); }
  catch { showNotice('退出失败，请联网后重试。'); }
});

function artwork(image, cover, fallback = icon) {
  image.onerror = () => { image.onerror = null; image.src = fallback; };
  image.src = cover || fallback;
}

function trackRow(song, index = null) {
  const item = document.createElement('li');
  item.className = 'track';
  item.classList.toggle('active', index !== null && index === currentIndex);
  const button = document.createElement('button');
  button.className = 'track-main';
  button.type = 'button';
  if (index !== null && index === currentIndex) button.setAttribute('aria-current', 'true');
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
  button.addEventListener('click', () => playAt(index ?? enqueue(song)));
  item.append(button);
  if (index === null) {
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'text-button add-track';
    add.textContent = '＋';
    add.setAttribute('aria-label', `将 ${song.name} 加入队列`);
    add.addEventListener('click', () => {
      const alreadyQueued = queue.some(track => track.key === song.key);
      enqueue(song);
      showNotice(alreadyQueued ? `《${song.name}》已在队列中` : `已将《${song.name}》加入队列`);
    });
    item.append(add);
  }
  return item;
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
    const { songs } = await api(`search?${params}`, undefined, run.signal);
    if (run.signal.aborted) return;
    $('results').append(...songs.map(song => trackRow(song)));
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

function renderQueue() {
  $('queue').replaceChildren(...queue.map(trackRow));
  $('queue-empty').hidden = queue.length > 0;
  $('queue-count').textContent = queue.length ? `${queue.length} 首` : '';
  $('play').disabled = !queue.length;
  $('previous').disabled = currentIndex <= 0;
  $('next').disabled = currentIndex >= queue.length - 1;
  setupMediaActions();
}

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
  $('current-artist').textContent = subtitle || '从搜索结果中选择一首歌曲。';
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

function playAt(index, reload = false) {
  const song = queue[index];
  if (!song) return;
  if (index !== currentIndex || reload) {
    currentIndex = index;
    audio.src = `/api/stream?${new URLSearchParams({ track: song.token })}`;
    lyricsTrack = null;
    lyricRun?.abort();
    lyricCues = [];
    activeLyric = null;
    $('lyrics').replaceChildren();
    renderCurrent();
  }
  const expected = audio.src;
  showNotice('');
  audio.play().catch(error => {
    if (error.name === 'AbortError' || audio.src !== expected) return;
    if (error.name === 'NotAllowedError') showNotice('点按播放继续听歌。', true);
    else void reportPlaybackError(expected);
  });
  if ($('lyrics-box').open) void loadLyrics();
}

function resume() { playAt(Math.max(currentIndex, 0), Boolean(audio.error)); }
function next() { playAt(currentIndex + 1); }
function previous() { playAt(currentIndex - 1); }
$('play').addEventListener('click', () => { if (audio.paused) resume(); else audio.pause(); });
$('next').addEventListener('click', next);
$('previous').addEventListener('click', previous);
audio.addEventListener('ended', next);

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
    previoustrack: currentIndex > 0 ? previous : null,
    nexttrack: currentIndex < queue.length - 1 ? next : null,
    seekto: ({ seekTime }) => seek(seekTime),
    seekbackward: ({ seekOffset }) => seek(audio.currentTime - (seekOffset || 10)),
    seekforward: ({ seekOffset }) => seek(audio.currentTime + (seekOffset || 10)),
  };
  for (const [action, handler] of Object.entries(actions)) {
    try { session.setActionHandler(action, handler); } catch { /* Action unavailable on this device. */ }
  }
}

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
    const { lyric } = await api(`lyrics?${new URLSearchParams({ track: song.token })}`, undefined, run.signal);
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

api('session').then(startApp).catch(() => {
  if ($('gate').hidden) showGate(navigator.onLine ? '暂时无法连接播放器服务。' : '当前离线，请联网后使用。');
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(console.warn);