import { config } from './board-config.js';

const fields = 'sequence,id,kind,message,name,color,created_at';
const endpoint = config.supabaseUrl.trim().replace(/\/+$/, '');
const key = config.publishableKey.trim();
export const boardConfigured = /^https:\/\/[^/]+$/.test(endpoint) && (
  key.startsWith('sb_publishable_') || isLegacyAnonKey(key)
);
const mediaRequests = new Map();

function isLegacyAnonKey(token) {
  try {
    const payload = token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/');
    return JSON.parse(atob(payload)).role === 'anon';
  } catch {
    return false;
  }
}

async function request(params, options = {}) {
  if (!boardConfigured) throw new Error('留言服务待配置。');
  const result = await fetch(endpoint + '/rest/v1/xijing_truth_station_entries?' + new URLSearchParams(params), {
    ...options,
    cache: 'no-store',
    headers: { apikey: key, ...options.headers },
    signal: AbortSignal.timeout(15000),
  });
  if (result.status === 409 && options.method === 'POST') return null;
  if (!result.ok) throw new Error('暂时无法连接留言服务，请稍后再试。');
  if (result.status === 204 || options.method === 'POST') return null;
  return result.json();
}

function entry(row) {
  return { ...row, media: row.kind === 'text' ? null : row.id };
}

export async function listEntries({ before, after } = {}) {
  const forward = after != null;
  const params = { select: fields, order: forward ? 'sequence.asc' : 'sequence.desc', limit: forward ? '30' : '31' };
  if (before != null) params.sequence = 'lt.' + before;
  if (forward) params.sequence = 'gt.' + after;
  const rows = await request(params);
  const entries = rows.slice(0, 30).map(entry);
  return { entries, next: rows.length > 30 ? entries.at(-1).sequence : null };
}

function dataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function publishEntry({ id, kind, message, name, color, media }) {
  const row = { id, kind, message, name, color };
  if (media) row.media_data = await dataUrl(media);
  await request({ on_conflict: 'id' }, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal,resolution=ignore-duplicates' },
    body: JSON.stringify(row),
  });
  const [saved] = await request({ select: fields, id: 'eq.' + id });
  if (!saved) throw new Error('暂时无法确认投递结果，请重试。');
  return entry(saved);
}

export function loadMedia(id) {
  let pending = mediaRequests.get(id);
  if (pending) return pending;
  pending = request({ select: 'media_data', id: 'eq.' + id })
    .then(([row]) => {
      const url = row?.media_data;
      if (!/^data:image\/(jpeg|png);base64,/.test(url ?? '')) throw new Error('图片暂时无法读取。');
      return url;
    })
    .catch(error => {
      mediaRequests.delete(id);
      throw error;
    });
  if (mediaRequests.size >= 32) mediaRequests.delete(mediaRequests.keys().next().value);
  mediaRequests.set(id, pending);
  return pending;
}
