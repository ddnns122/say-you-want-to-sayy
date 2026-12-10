import { boardConfigured, listEntries, loadMedia, publishEntry } from './board-data.js';

const $ = id => document.getElementById(id);
const viewport = $('viewport'), world = $('world'), grid = $('entry-grid');
const composer = $('composer'), reader = $('reader'), canvas = $('ink');
const ctx = canvas.getContext('2d', { willReadFrequently: true });
const colors = { lime: '青柠绿', yellow: '星光黄', blue: '雾蓝', pink: '浅粉', white: '白色' };
const titles = { text: '写一张字条', photo: '贴一张照片', ink: '亲手写下来' };
const entries = new Map();
const starCards = new Map();
const storageKey = 'xijing-owned-stars:' + location.pathname.replace(/index\.html$/, '');
const ownedStars = new Map();
try {
  const stored = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
  for (const [id, point] of Object.entries(stored)) {
    if (!point || (Number.isFinite(point.x) && Number.isFinite(point.y))) ownedStars.set(id, point);
  }
} catch { /* The board stays usable when browser storage is unavailable. */ }

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
let starGesture, renderQueued = false, heldStar;

function rememberStar(id, position) {
  ownedStars.set(id, position);
  try {
    localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(ownedStars)));
  } catch { /* Keep the position for the current visit. */ }
}

function variation(id) {
  let seed = 0;
  for (const char of id) seed = Math.imul(seed ^ char.charCodeAt(0), 0x01000193);
  return (seed >>> 0) / 4294967295;
}

function positionStar(slot, left, top) {
  const maxLeft = Math.max(0, grid.clientWidth - slot.offsetWidth);
  const boundedTop = clamp(top, 0, Math.max(slot.offsetHeight, grid.clientHeight - slot.offsetHeight + 80));
  const boundedLeft = clamp(left, 0, maxLeft);
  slot.style.left = boundedLeft + 'px';
  slot.style.top = boundedTop + 'px';
  return { x: maxLeft ? boundedLeft / maxLeft : 0, y: boundedTop };
}

function layoutStars() {
  const width = grid.clientWidth;
  const columns = width < 580 ? 2 : 3;
  const laneWidth = width / columns;
  const spacing = width < 580 ? 177 : 230;
  const rows = Math.ceil(starCards.size / columns);
  let height = rows ? rows * spacing + 72 : 0;
  let index = 0;
  for (const [id, slot] of starCards) {
    const lane = index % columns;
    const row = Math.floor(index / columns);
    const noise = variation(id);
    const starWidth = Math.round(laneWidth * (.88 + noise * .13));
    const jitter = (variation(id.slice(4)) - .5) * laneWidth * .19;
    const left = laneWidth * (lane + .5) - starWidth / 2 + jitter;
    const top = row * spacing + (lane % 2 ? 31 : 0) + variation(id.slice(8)) * 35;
    const own = ownedStars.get(id);
    slot.style.width = starWidth + 'px';
    slot.style.setProperty('--tilt', ((noise - .5) * 17).toFixed(1) + 'deg');
    height = Math.max(height, (own?.y ?? top) + starWidth * .9 + 32);
    index++;
    slot.style.left = (own ? clamp(own.x, 0, 1) * Math.max(0, width - starWidth) : clamp(left, 0, width - starWidth)) + 'px';
    slot.style.top = Math.max(0, own?.y ?? top) + 'px';
  }
  grid.style.height = height + 'px';
  updateView();
}

const timeZone = 'Asia/Shanghai';
const cardDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeZone });
const fullDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'long', timeStyle: 'short', timeZone });

function setEntryDate(element, value, formatter) {
  const date = new Date(value.includes('T') ? value : value.replace(' ', 'T') + 'Z');
  if (!Number.isFinite(date.getTime())) {
    element.hidden = true;
    return;
  }
  element.hidden = false;
  element.dateTime = date.toISOString();
  element.textContent = formatter.format(date);
}
const pointers = new Map();
let x = 0, y = 0, scale = 1, moved = false, suppressClick = false;
const lazyMedia = new IntersectionObserver(changes => {
  for (const {target, isIntersecting} of changes) {
    if (!isIntersecting) continue;
    lazyMedia.unobserve(target);
    showMedia(target, target.dataset.media);
  }
});
async function showMedia(img, id) {
  try {
    const url = await loadMedia(id);
    if (img.dataset.media === id) img.src = url;
  } catch {
    if (img.dataset.media === id) img.alt = '图片暂时无法读取';
  }
}
let nextPage, latestRead = 0, pageLoaded = false, photo, photoUrl, kind, paperColor, submissionId;
let photoRequest = 0, photoPending = false, submitting = false, toastTimer;
let strokes = [], future = [], activeStroke;

function updateView() {
  const limit = Math.max(0, world.offsetHeight * scale - innerHeight + 50);
  y = Math.max(-limit, Math.min(210, y));
  x = Math.max(-world.offsetWidth * scale / 2, Math.min(world.offsetWidth * scale / 2, x));
  world.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')';
  viewport.style.backgroundPosition = (x % 20) + 'px ' + (y % 20) + 'px';
  $('zoom-label').value = Math.round(scale * 100) + '%';
}

function zoom(value, cx = innerWidth / 2, cy = innerHeight / 2) {
  const next = Math.max(.55, Math.min(2, value));
  const ratio = next / scale;
  cx -= innerWidth / 2;
  x = cx - (cx - x) * ratio;
  y = cy - (cy - y) * ratio;
  scale = next;
  updateView();
}

function center() {
  x = y = 0;
  scale = 1;
  updateView();
}

$('center-btn').addEventListener('click', center);
$('zoom-in').addEventListener('click', () => zoom(scale * 1.15));
$('zoom-out').addEventListener('click', () => zoom(scale / 1.15));
window.addEventListener('resize', () => { if (!starGesture?.active) layoutStars(); });
viewport.addEventListener('wheel', e => {
  if (e.target.closest('dialog')) return;
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) {
    zoom(scale * Math.exp(-e.deltaY * .006), e.clientX, e.clientY);
    return;
  }
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? innerHeight : 1;
  x -= e.deltaX * unit;
  y -= e.deltaY * unit;
  updateView();
}, { passive: false });

viewport.addEventListener('pointerdown', e => {
  if (e.button !== 0 || starGesture?.active) return;
  if (!pointers.size) {
    heldStar = null;
    moved = false;
    suppressClick = false;
  }
  if (pointers.size === 2) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (!e.target.closest('button')) viewport.setPointerCapture(e.pointerId);
  const card = e.target.closest('.entry[data-owned]');
  if (card && pointers.size === 1) {
    const slot = card.parentElement;
    starGesture = {
      id: card.dataset.entry, pointer: e.pointerId, slot, startX: e.clientX, startY: e.clientY,
      timer: setTimeout(() => {
        if (!starGesture || !pointers.has(e.pointerId)) return;
        starGesture.active = true;
        starGesture.left = slot.offsetLeft;
        starGesture.top = slot.offsetTop;
        slot.classList.add('moving');
        viewport.setPointerCapture(e.pointerId);
      }, 400),
    };
  } else if (pointers.size > 1) {
    cancelStarHold();
  }
});

viewport.addEventListener('pointermove', e => {
  if (starGesture?.pointer === e.pointerId) {
    const dx = e.clientX - starGesture.startX;
    const dy = e.clientY - starGesture.startY;
    if (starGesture.active) {
      starGesture.position = positionStar(starGesture.slot, starGesture.left + dx / scale, starGesture.top + dy / scale);
      return;
    }
    if (Math.hypot(dx, dy) >= 7) cancelStarHold();
    else return;
  }
  const prev = pointers.get(e.pointerId);
  if (!prev) return;
  const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
  if (!moved && Math.hypot(dx, dy) < 4) return;
  const current = { x: e.clientX, y: e.clientY };
  pointers.set(e.pointerId, current);
  moved = true;
  viewport.classList.add('dragging');
  if (!viewport.hasPointerCapture(e.pointerId)) viewport.setPointerCapture(e.pointerId);
  if (pointers.size === 2) {
    const other = Array.from(pointers.entries()).find(([id]) => id !== e.pointerId)[1];
    const oldDist = Math.hypot(prev.x - other.x, prev.y - other.y);
    const newDist = Math.hypot(current.x - other.x, current.y - other.y);
    x += dx / 2;
    y += dy / 2;
    if (oldDist > 5) zoom(scale * newDist / oldDist, (current.x + other.x) / 2, (current.y + other.y) / 2);
  } else {
    x += dx;
    y += dy;
  }
  updateView();
});

function cancelStarHold() {
  if (!starGesture) return;
  clearTimeout(starGesture.timer);
  starGesture = null;
  if (renderQueued) {
    renderQueued = false;
    setTimeout(renderEntries, 0);
  }
}

function endPan(e) {
  if (starGesture?.pointer === e.pointerId) {
    const { id, slot, active, position } = starGesture;
    if (active) {
      slot.classList.remove('moving');
      heldStar = id;
      if (position && e.type === 'pointerup') {
        rememberStar(id, position);
        layoutStars();
      } else if (position) layoutStars();
    }
    cancelStarHold();
  }
  if (!pointers.delete(e.pointerId) || pointers.size) return;
  suppressClick = moved;
  setTimeout(() => { suppressClick = false; }, 0);
  viewport.classList.remove('dragging');
}
window.addEventListener('pointerup', endPan);
window.addEventListener('pointercancel', endPan);
viewport.addEventListener('click', e => {
  if (!suppressClick && (!e.detail || e.target.closest('.entry')?.dataset.entry !== heldStar)) return;
  e.stopImmediatePropagation();
  e.preventDefault();
}, true);

viewport.addEventListener('contextmenu', e => {
  if (e.target.closest('.entry[data-owned]')) e.preventDefault();
});

function renderEntries() {
  if (starGesture) {
    renderQueued = true;
    return;
  }
  const sorted = [...entries.values()].sort((a, b) => b.sequence - a.sequence);
  const focused = document.activeElement?.dataset.entry;
  lazyMedia.disconnect();
  grid.replaceChildren();
  starCards.clear();
  document.body.classList.toggle('has-entries', Boolean(sorted.length));
  for (const item of sorted) {
    const slot = document.createElement('div');
    slot.className = 'star-slot';
    slot.style.setProperty('--paper-color', 'var(--' + item.color + ')');
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'entry star-paper';
    card.dataset.entry = item.id;
    if (ownedStars.has(item.id)) {
      card.dataset.owned = '';
      card.title = '长按拖动，也可用方向键移动';
      card.addEventListener('keydown', e => {
        const step = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] }[e.key];
        if (!step) return;
        e.preventDefault();
        rememberStar(item.id, positionStar(slot, slot.offsetLeft + step[0], slot.offsetTop + step[1]));
        layoutStars();
      });
    }
    const content = document.createElement('span');
    content.className = 'star-content';
    const label = document.createElement('small');
    label.textContent = (item.name || '匿名') + ' · ' + { text: '字条', photo: '照片', ink: '手写' }[item.kind];
    const metadata = document.createElement('span');
    metadata.className = 'entry-metadata';
    const date = document.createElement('time');
    setEntryDate(date, item.created_at, cardDate);
    metadata.append(label, date);
    content.append(metadata);
    if (item.media) {
      const img = document.createElement('img');
      img.dataset.media = item.media;
      img.alt = item.kind === 'ink' ? '手写留言' : '留言照片';
      img.loading = 'lazy';
      content.append(img);
      lazyMedia.observe(img);
    }
    if (item.message) {
      const preview = document.createElement('span');
      preview.className = 'star-message';
      preview.textContent = item.message;
      content.append(preview);
    }
    card.addEventListener('click', () => openEntry(item));
    card.append(content);
    slot.append(card);
    grid.append(slot);
    starCards.set(item.id, slot);
    if (item.id === focused) card.focus({ preventScroll: true });
  }
  $('more').hidden = !nextPage;
  layoutStars();
}

function openEntry(item) {
  $('reader-title').textContent = item.name || '匿名';
  const image = $('reader-img');
  image.hidden = !item.media;
  if (item.media) {
    image.removeAttribute('src');
    image.dataset.media = item.media;
    image.alt = item.kind === 'ink' ? '手写留言' : '留言照片';
    showMedia(image, item.media);
  } else {
    delete image.dataset.media;
    image.removeAttribute('src');
  }
  $('reader-text').textContent = item.message;
  $('reader-text').hidden = !item.message;
  setEntryDate($('reader-date'), item.created_at, fullDate);
  reader.showModal();
}

let reading = false;
async function readEntries(older = false) {
  if (!boardConfigured) {
    $('board-status').textContent = '留言服务待配置';
    return;
  }
  if (reading || (older && !nextPage)) return;
  reading = true;
  $('more').disabled = true;
  try {
    const options = older ? {before:nextPage} : pageLoaded ? {after:latestRead} : {};
    const result = await listEntries(options);
    let changed = false;
    if (older || !pageLoaded) {
      changed = nextPage !== result.next;
      nextPage = result.next;
    }
    for (const item of result.entries) {
      if (!older) latestRead = Math.max(latestRead, item.sequence);
      if (!entries.has(item.id)) {
        entries.set(item.id, item);
        changed = true;
      }
    }
    pageLoaded = true;
    if (changed) renderEntries();
    $('board-status').textContent = entries.size ? '已同步' : '等第一张字条';
  } catch {
    $('board-status').textContent = '连接中，稍后重试';
  } finally {
    reading = false;
    $('more').disabled = false;
  }
}

$('more').addEventListener('click', () => readEntries(true));
window.addEventListener('online', () => readEntries());
document.addEventListener('visibilitychange', () => { if (!document.hidden) readEntries(); });
setInterval(() => { if (!document.hidden) readEntries(); }, 3000);

const shareUrl = new URL(location.href);
shareUrl.hash = shareUrl.search = '';
shareUrl.pathname = shareUrl.pathname.replace(/index\.html$/, '');
$('share-link').value = shareUrl.href;
$('share-btn').addEventListener('click', () => $('share').showModal());
$('copy-share').addEventListener('click', async () => {
  const link = $('share-link');
  try {
    await navigator.clipboard.writeText(link.value);
    $('copy-share').textContent = '已复制链接';
  } catch {
    link.hidden = false;
    link.focus();
    link.select();
  }
});
$('share').addEventListener('close', () => {
  $('copy-share').textContent = '复制链接';
  $('share-link').hidden = true;
});

function selectColor(color) {
  paperColor = color;
  $('paper-colors').querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', button.value === color));
}
for (const [color, label] of Object.entries(colors)) {
  const button = document.createElement('button');
  button.type = 'button';
  button.value = color;
  button.style.backgroundColor = 'var(--' + color + ')';
  button.setAttribute('aria-label', label);
  button.addEventListener('click', () => selectColor(color));
  $('paper-colors').append(button);
}

function setFormStatus(message) {
  $('form-status').textContent = message;
  $('form-status').hidden = !message;
}

function setPhoto(blob) {
  if (photoUrl) URL.revokeObjectURL(photoUrl);
  photo = blob;
  photoUrl = blob ? URL.createObjectURL(blob) : null;
  $('photo-preview').hidden = !blob;
  if (blob) $('photo-preview').src = photoUrl;
  else $('photo-preview').removeAttribute('src');
  $('pick').querySelector('span').textContent = blob ? '更换照片' : '从相册选照片';
}

document.querySelectorAll('.toolbar button').forEach(button => button.addEventListener('click', () => {
  kind = button.dataset.kind;
  submissionId = crypto.randomUUID();
  $('entry-form').reset();
  $('composer-title').textContent = titles[kind];
  $('photo-controls').hidden = kind !== 'photo';
  $('ink-controls').hidden = kind !== 'ink';
  $('message-field').hidden = kind === 'ink';
  $('message-label').textContent = kind === 'photo' ? '配文（选填）' : '留言';
  $('message').rows = kind === 'photo' ? 2 : 4;
  setFormStatus('');
  setPhoto(null);
  selectColor({text:'lime',photo:'white',ink:'blue'}[kind]);
  strokes = [];
  future = [];
  activeStroke = null;
  $('eraser').setAttribute('aria-pressed', 'false');
  draw();
  composer.showModal();
  if (kind === 'text' && matchMedia('(pointer:fine)').matches) $('message').focus();
}));

document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => {
  if (!submitting) button.closest('dialog').close();
}));
composer.addEventListener('cancel', e => { if (submitting) e.preventDefault(); });
composer.addEventListener('close', () => {
  photoRequest++;
  photoPending = false;
  $('publish').disabled = false;
  setPhoto(null);
});
$('pick').addEventListener('click', () => $('file').click());

const toBlob = (target, type, quality) => new Promise((resolve, reject) => {
  target.toBlob(blob => blob ? resolve(blob) : reject(new Error()), type, quality);
});

$('file').addEventListener('change', async e => {
  const file = e.target.files[0];
  if (!file) return;
  const request = ++photoRequest;
  const url = URL.createObjectURL(file);
  photoPending = true;
  $('publish').disabled = true;
  setFormStatus('正在准备照片…');
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const target = document.createElement('canvas');
    const ratio = Math.min(1, 1440 / Math.max(img.naturalWidth, img.naturalHeight));
    target.width = Math.max(1, Math.round(img.naturalWidth * ratio));
    target.height = Math.max(1, Math.round(img.naturalHeight * ratio));
    const brush = target.getContext('2d', { alpha: false });
    brush.fillStyle = '#fff';
    brush.fillRect(0, 0, target.width, target.height);
    brush.drawImage(img, 0, 0, target.width, target.height);
    let blob = await toBlob(target, 'image/jpeg', .83);
    if (blob.size > 1_500_000) blob = await toBlob(target, 'image/jpeg', .62);
    if (blob.size > 1_500_000) throw new Error();
    if (request !== photoRequest) return;
    setPhoto(blob);
    setFormStatus('');
  } catch {
    if (request === photoRequest) setFormStatus('读不到这张照片。请试试 JPG、PNG 或手机相册里的另一张照片。');
  } finally {
    URL.revokeObjectURL(url);
    if (request === photoRequest) {
      photoPending = false;
      $('publish').disabled = false;
    }
  }
});

function point(e) {
  const rect = canvas.getBoundingClientRect();
  return [(e.clientX - rect.left) * canvas.width / rect.width, (e.clientY - rect.top) * canvas.height / rect.height];
}

function draw() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.lineCap = ctx.lineJoin = 'round';
  for (const {points, color, width, erase} of strokes) {
    ctx.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    if (points.length === 1) {
      ctx.arc(...points[0], width / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.moveTo(...points[0]);
      for (const p of points.slice(1)) ctx.lineTo(...p);
      ctx.stroke();
    }
  }
  ctx.globalCompositeOperation = 'source-over';
  $('undo').disabled = !strokes.length;
  $('redo').disabled = !future.length;
}

canvas.addEventListener('pointerdown', e => {
  if (activeStroke || e.button !== 0) return;
  const erase = $('eraser').getAttribute('aria-pressed') === 'true';
  activeStroke = { pointer: e.pointerId, points:[point(e)], color:$('ink-color').value, width: Number($('ink-width').value) * (erase ? 3 : 1), erase };
  strokes.push(activeStroke);
  future = [];
  canvas.setPointerCapture(e.pointerId);
  draw();
});
canvas.addEventListener('pointermove', e => {
  if (activeStroke?.pointer !== e.pointerId) return;
  const points = e.getCoalescedEvents?.();
  activeStroke.points.push(...(points?.length ? points : [e]).map(point));
  draw();
});
for (const event of ['pointerup','pointercancel','lostpointercapture']) {
  canvas.addEventListener(event, e => { if (activeStroke?.pointer === e.pointerId) activeStroke = null; });
}
$('eraser').addEventListener('click', e => e.currentTarget.setAttribute('aria-pressed', e.currentTarget.getAttribute('aria-pressed') !== 'true'));
$('undo').addEventListener('click', () => { if (!activeStroke && strokes.length) { future.push(strokes.pop()); draw(); } });
$('redo').addEventListener('click', () => { if (!activeStroke && future.length) { strokes.push(future.pop()); draw(); } });

function notify(message) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3300);
}
$('entry-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (submitting || photoPending) return;
  if (!boardConfigured) return setFormStatus('留言服务待配置，请联系留言板管理员。');
  const message = kind === 'ink' ? '' : $('message').value.trim();
  if (kind === 'text' && !message) return setFormStatus('先写点你想说的话。');
  if (kind === 'photo' && !photo) return setFormStatus('请先选一张照片。');
  if (kind === 'ink' && !ctx.getImageData(0, 0, canvas.width, canvas.height).data.some((alpha, i) => i % 4 === 3 && alpha > 0)) {
    return setFormStatus('请先在纸上写几个字，或画一笔。');
  }
  submitting = true;
  $('publish').disabled = true;
  $('publish').lastChild.textContent = ' 正在投递…';
  setFormStatus('');
  try {
    const media = kind === 'photo' ? photo : kind === 'ink' ? await toBlob(canvas, 'image/png') : null;
    const result = await publishEntry({id:submissionId,kind,message,name:$('name').value.trim(),color:paperColor,media});
    if (!ownedStars.has(result.id)) rememberStar(result.id, null);
    entries.set(result.id,result);
    renderEntries();
    composer.close();
    center();
    notify('已贴上星星，长按可拖动');
    $('board-status').textContent = '已同步';
  } catch (err) {
    setFormStatus(err.message === 'Failed to fetch' ? '连接断开了，内容仍在。可以再试一次。' : err.message || '投递失败，可以再试一次。');
  } finally {
    submitting = false;
    $('publish').disabled = false;
    $('publish').lastChild.textContent = ' 贴到留言板';
  }
});

readEntries();
