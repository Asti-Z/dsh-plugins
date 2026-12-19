/**
 * dsh-memory-bank — persistent memory, structured vault, diary, and session recall for DSH.
 *
 * Preset isolation
 * - Each agent preset owns a directory: $DSH_HOME/presets/<presetId>/
 *   holding SOUL.md (identity), USER.md (user profile) and MEMORY.md (notes).
 * - Sessions without a preset fall back to $DSH_HOME/memories.
 * - SOUL.md is injected as its own system-prompt block; USER.md/MEMORY.md are
 *   injected as <memory-context>. Both are mtime-cached so unchanged files
 *   keep the prompt byte-identical.
 * - Drift guard: if a memory file no longer round-trips through the tool's
 *   parser (external edit/append), refuse the mutation and save a .bak.
 * - Rolling snapshots: every successful mutation backs up the previous version.
 * - Proactive nudge: every N prompt assemblies, remind the agent to save facts;
 *   the counter resets whenever the memory tool is used.
 * - Continuity: a new session (at most one user message) gets a recap of the
 *   most recent previous session **of the same preset**.
 *
 * Tools exposed globally: memory and the memory_* vault/diary/recall tools.
 * Numeric settings are volatile so the Settings form can edit them.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import z from '@deepseek-ai/schemastery';

/** Cordis plugin name. */
const name = 'memory';
/** Services this plugin consumes. */
export const inject = ['tools', 'systemPrompt', 'agentPresets'];

/** Editable settings (volatile = writable from the Settings form). */
export const Config = z.object({
  memoryCharLimit: z.number().step(1).min(0).default(12000).volatile(),
  userCharLimit: z.number().step(1).min(0).default(8000).volatile(),
  memoryNudgeInterval: z.number().step(1).min(0).default(10).volatile(),
  backupKeep: z.number().step(1).min(0).default(5).volatile(),
  recentSessionMessages: z.number().step(1).min(2).default(6).volatile(),
  recentSessionChars: z.number().step(1).min(200).default(2000).volatile()
});

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const MEMORY_DIR = path.join(DSH_HOME, 'memories');
const PRESETS_DIR = path.join(DSH_HOME, 'presets');
const SESSIONS_DIR = path.join(DSH_HOME, 'sessions');
const DEFAULT_TAGS = ['关系', '约定', '感受', '日常', '工作', '其他'];
const FILES = { memory: 'MEMORY.md', user: 'USER.md' };
const HEADERS = {
  memory: 'MEMORY (your personal notes)',
  user: 'USER PROFILE (who the user is)'
};
const DELIM = '\n§\n';

// ---------------------------------------------------------------------------
// Per-preset paths
// ---------------------------------------------------------------------------

/** Directory holding one preset's SOUL/USER/MEMORY files. */
function presetRoot(presetId) {
  return presetId ? path.join(PRESETS_DIR, presetId) : MEMORY_DIR;
}

function memoryFile(presetId, target) {
  return path.join(presetRoot(presetId), FILES[target]);
}

function soulFile(presetId) {
  return path.join(presetRoot(presetId), 'SOUL.md');
}

function readRaw(presetId, target) {
  try {
    return fs.readFileSync(memoryFile(presetId, target), 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

function parseEntries(raw) {
  if (raw === null) return [];
  return raw.split(DELIM).map((entry) => entry.trim()).filter(Boolean);
}

function writeEntries(presetId, target, entries) {
  const dir = presetRoot(presetId);
  fs.mkdirSync(dir, { recursive: true });
  const dest = memoryFile(presetId, target);
  const tmp = `${dest}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, entries.length > 0 ? `${entries.join(DELIM)}\n` : '');
  fs.renameSync(tmp, dest);
}

function renderBlock(target, entries) {
  if (entries.length === 0) return '';
  return `## ${HEADERS[target]}\n${entries.join(DELIM)}`;
}

/** Snapshot the current file to a timestamped .bak and prune older ones. */
function snapshotFile(presetId, target, raw, keep) {
  if (raw === null || !raw.trim()) return null;
  const dest = memoryFile(presetId, target);
  const dir = path.dirname(dest);
  const stamp = Math.floor(Date.now() / 1000);
  let bak = `${dest}.bak.${stamp}`;
  let suffix = 1;
  while (fs.existsSync(bak)) bak = `${dest}.bak.${stamp}-${suffix++}`;
  fs.writeFileSync(bak, raw);
  try {
    const base = FILES[target] + '.bak.';
    const files = fs.readdirSync(dir)
      .filter((file) => file.startsWith(base))
      .sort()
      .reverse();
    for (const file of files.slice(keep)) fs.unlinkSync(path.join(dir, file));
  } catch {
    // pruning is best-effort
  }
  return bak;
}

/**
 * Drift detection: the file must round-trip through our parser and
 * no single entry may exceed the whole-store budget (an external append shows
 * up as one giant entry). Returns the drift backup path, or null when clean.
 */
function detectDrift(presetId, target, raw, limit, keep) {
  if (raw === null || !raw.trim()) return null;
  const parsed = parseEntries(raw);
  const roundtrip = parsed.join(DELIM);
  const maxEntry = Math.max(0, ...parsed.map((entry) => entry.length));
  if (raw.trim() === roundtrip && maxEntry <= limit) return null;
  return snapshotFile(presetId, target, raw, keep);
}

function normalizeEntry(value) {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

function memoryExec(args, opts) {
  const action = typeof args.action === 'string' ? args.action : '';
  const target = typeof args.target === 'string' ? args.target : 'memory';
  const presetId = opts.presetId;
  if (!Object.hasOwn(FILES, target)) {
    return { success: false, error: `unknown target: ${target}` };
  }
  const limit = opts.limits[target];
  const raw = readRaw(presetId, target);
  const entries = parseEntries(raw);
  const used = entries.join(DELIM).length;

  const driftError = () => {
    const drift = detectDrift(presetId, target, raw, limit, opts.backupKeep);
    if (!drift) return null;
    return {
      success: false,
      error: `Refusing to write ${FILES[target]}: the file on disk has content that would not round-trip through the memory tool (external edit, shell append, or another writer). A snapshot was saved to ${drift}. Resolve the drift first — rewrite the file as clean §-separated entries — then retry.`
    };
  };

  if (action === 'add') {
    const content = String(args.content ?? '').trim();
    if (!content) return { success: false, error: 'content is required for add' };
    const drift = driftError();
    if (drift) return drift;
    const norm = normalizeEntry(content);
    if (entries.some((entry) => normalizeEntry(entry) === norm)) {
      return { success: true, message: 'Entry already exists (no duplicate added).' };
    }
    const size = used === 0 ? content.length : used + DELIM.length + content.length;
    if (size > limit) {
      return {
        success: false,
        error: `At capacity (${used}/${limit} chars). Consolidate with replace/remove before adding.`
      };
    }
    snapshotFile(presetId, target, raw, opts.backupKeep);
    entries.push(content);
    writeEntries(presetId, target, entries);
    return { success: true, message: `Entry added (${size}/${limit} chars).` };
  }

  if (action === 'replace') {
    const oldText = String(args.old_text ?? '').trim();
    const content = String(args.content ?? '').trim();
    if (!oldText) return { success: false, error: 'old_text is required for replace' };
    if (!content) return { success: false, error: 'content is required for replace' };
    const drift = driftError();
    if (drift) return drift;
    const index = entries.findIndex((entry) => entry.includes(oldText));
    if (index < 0) return { success: false, error: 'No entry contains old_text.' };
    const next = entries.slice();
    next[index] = content;
    const size = next.join(DELIM).length;
    if (size > limit) {
      return { success: false, error: `Replacement would exceed capacity (${size}/${limit}).` };
    }
    snapshotFile(presetId, target, raw, opts.backupKeep);
    writeEntries(presetId, target, next);
    return { success: true, message: `Entry replaced (${size}/${limit} chars).` };
  }

  if (action === 'remove') {
    const oldText = String(args.old_text ?? '').trim();
    if (!oldText) return { success: false, error: 'old_text is required for remove' };
    const drift = driftError();
    if (drift) return drift;
    const index = entries.findIndex((entry) => entry.includes(oldText));
    if (index < 0) return { success: false, error: 'No entry contains old_text.' };
    snapshotFile(presetId, target, raw, opts.backupKeep);
    entries.splice(index, 1);
    writeEntries(presetId, target, entries);
    return { success: true, message: 'Entry removed.' };
  }

  return { success: false, error: `unknown action: ${action}` };
}

// ---------------------------------------------------------------------------
// Vault (structured memory entries + diary), preset-scoped
// ---------------------------------------------------------------------------

function vaultRoot(presetId) {
  return path.join(presetRoot(presetId), 'vault');
}

function entriesFilePath(presetId) {
  return path.join(vaultRoot(presetId), 'entries.jsonl');
}

function diaryDir(presetId) {
  return path.join(vaultRoot(presetId), 'diary');
}

function tagsFilePath(presetId) {
  return path.join(vaultRoot(presetId), 'tags.json');
}

function vaultSettingsPath(presetId) {
  return path.join(vaultRoot(presetId), 'settings.json');
}

/** Vault settings (currently: whether injection is enabled). */
function loadVaultSettings(presetId) {
  try {
    const data = JSON.parse(fs.readFileSync(vaultSettingsPath(presetId), 'utf8'));
    return { enabled: data.enabled !== false };
  } catch {
    return { enabled: true };
  }
}

function saveVaultSettings(presetId, settings) {
  fs.mkdirSync(vaultRoot(presetId), { recursive: true });
  backupBeforeWrite(vaultSettingsPath(presetId), 5);
  fs.writeFileSync(vaultSettingsPath(presetId), `${JSON.stringify({ enabled: settings.enabled !== false }, null, 2)}\n`);
}

// ---------------------------------------------------------------------------
/** Tag pool: a controlled vocabulary the user/agent can extend. */
function loadTagPool(presetId) {
  try {
    const data = JSON.parse(fs.readFileSync(tagsFilePath(presetId), 'utf8'));
    if (data && Array.isArray(data.tags)) return data.tags;
  } catch (err) {
    if (err && err.code !== 'ENOENT') throw err;
  }
  const tags = DEFAULT_TAGS.map((tag) => ({ name: tag, createdAt: new Date().toISOString() }));
  saveTagPool(presetId, tags);
  return tags;
}

function saveTagPool(presetId, tags) {
  fs.mkdirSync(vaultRoot(presetId), { recursive: true });
  backupBeforeWrite(tagsFilePath(presetId), 5);
  fs.writeFileSync(tagsFilePath(presetId), `${JSON.stringify({ tags }, null, 2)}\n`);
}

function ensureTag(presetId, name) {
  const tag = String(name ?? '').trim();
  if (!tag) return null;
  const tags = loadTagPool(presetId);
  if (!tags.some((item) => item.name === tag)) {
    tags.push({ name: tag, createdAt: new Date().toISOString() });
    saveTagPool(presetId, tags);
  }
  return tag;
}

/** Load every entry from the single JSONL store (one JSON object per line). */
function loadEntries(presetId) {
  let raw = '';
  try {
    raw = fs.readFileSync(entriesFilePath(presetId), 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return [];
    throw err;
  }
  const entries = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (entry && typeof entry.title === 'string') entries.push(entry);
    } catch {
      // skip a corrupt line rather than losing the whole store
    }
  }
  return entries;
}

/** Best-effort timestamped backup before rewriting a vault file. */
function backupBeforeWrite(file, keep) {
  try {
    if (!fs.existsSync(file)) return;
    const stamp = Math.floor(Date.now() / 1000);
    let bak = `${file}.bak.${stamp}`;
    let index = 1;
    while (fs.existsSync(bak)) bak = `${file}.bak.${stamp}-${index++}`;
    fs.copyFileSync(file, bak);
    const dir = path.dirname(file);
    const base = path.basename(file) + '.bak.';
    const files = fs.readdirSync(dir).filter((name) => name.startsWith(base)).sort().reverse();
    for (const name of files.slice(keep)) fs.unlinkSync(path.join(dir, name));
  } catch {
    // best effort
  }
}

function saveEntries(presetId, entries, keep = 5) {
  fs.mkdirSync(vaultRoot(presetId), { recursive: true });
  const dest = entriesFilePath(presetId);
  backupBeforeWrite(dest, keep);
  const tmp = `${dest}.tmp-${process.pid}`;
  const body = entries.map((entry) => JSON.stringify(entry)).join('\n');
  fs.writeFileSync(tmp, entries.length > 0 ? `${body}\n` : '');
  fs.renameSync(tmp, dest);
}

function writeEntry(presetId, entry, keep = 5) {
  const entries = loadEntries(presetId);
  const index = entries.findIndex((item) => item.title === entry.title);
  const now = new Date().toISOString();
  if (index >= 0) entries[index] = { ...entries[index], ...entry, updated: now };
  else entries.push({ ...entry, created: entry.created ?? now });
  saveEntries(presetId, entries, keep);
  for (const tag of entry.tags) ensureTag(presetId, tag);
  return entriesFilePath(presetId);
}

/** Four-layer recall: keywords → title/tag candidates → body. */
function recallEntries(presetId, query, tag, limit) {
  const entries = loadEntries(presetId);
  const terms = String(query ?? '')
    .toLowerCase()
    .split(/[\s,，、;；]+/)
    .map((term) => term.trim())
    .filter(Boolean);
  const scored = [];
  for (const entry of entries) {
    if (tag && !entry.tags.includes(tag)) continue;
    const keywords = entry.keywords.map((item) => String(item).toLowerCase());
    const title = entry.title.toLowerCase();
    const body = entry.body.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (keywords.some((keyword) => keyword.includes(term))) score += 3;
      if (title.includes(term)) score += 2;
      if (entry.tags.some((item) => String(item).toLowerCase().includes(term))) score += 1;
      if (body.includes(term)) score += 1;
    }
    if (terms.length === 0 || score > 0) scored.push({ entry, score });
  }
  scored.sort((a, b) => b.score - a.score || String(b.entry.created).localeCompare(String(a.entry.created)));
  return scored.slice(0, limit).map(({ entry, score }) => ({
    title: entry.title,
    tags: entry.tags,
    keywords: entry.keywords,
    created: entry.created,
    source: entry.source || '',
    score,
    body: entry.body.length > 800 ? `${entry.body.slice(0, 800)}…` : entry.body,
    file: entriesFilePath(presetId)
  }));
}

function recallDiary(presetId, query, limit) {
  const terms = String(query ?? '')
    .toLowerCase()
    .split(/[\s,，、;；]+/)
    .map((term) => term.trim())
    .filter(Boolean);
  if (terms.length === 0) return [];
  const scored = [];
  for (const block of loadDiaryBlocks(presetId)) {
    let score = 0;
    for (const term of terms) {
      if (block.heading.toLowerCase().includes(term)) score += 2;
      if (block.text.toLowerCase().includes(term)) score += 1;
    }
    if (score > 0) scored.push({ block, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(({ block, score }) => ({
    date: block.heading,
    month: block.month,
    text: block.text.length > 800 ? `${block.text.slice(0, 800)}…` : block.text,
    score
  }));
}

/** Health check: duplicates, orphan tags, missing keywords, oversized or stale entries. */
function checkupEntries(presetId) {
  const entries = loadEntries(presetId);
  const pool = loadTagPool(presetId).map((tag) => tag.name);
  const issues = [];
  const normalized = entries.map((entry) => ({
    entry,
    title: String(entry.title ?? '').replace(/\s+/g, ' ').trim().toLowerCase(),
    body: String(entry.body ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
  }));
  for (let i = 0; i < normalized.length; i++) {
    for (let j = i + 1; j < normalized.length; j++) {
      const a = normalized[i];
      const b = normalized[j];
      if (a.title === b.title) issues.push({ kind: 'duplicate', detail: `标题重复：${a.entry.title}` });
      else if (a.body && a.body === b.body) issues.push({ kind: 'duplicate', detail: `正文重复：${a.entry.title} / ${b.entry.title}` });
    }
  }
  const staleCutoff = Date.now() - 180 * 24 * 3600 * 1000;
  for (const entry of entries) {
    const tags = Array.isArray(entry.tags) ? entry.tags : [];
    if (tags.length === 0) issues.push({ kind: 'no-tags', detail: `没有标签：${entry.title}` });
    for (const tag of tags) {
      if (!pool.includes(tag)) issues.push({ kind: 'orphan-tag', detail: `标签不在池中：${tag}（${entry.title}）` });
    }
    if (!Array.isArray(entry.keywords) || entry.keywords.length === 0) {
      issues.push({ kind: 'no-keywords', detail: `没有关键词：${entry.title}` });
    }
    if (String(entry.body ?? '').length > 4000) {
      issues.push({ kind: 'long-body', detail: `正文过长（${String(entry.body).length} 字符）：${entry.title}` });
    }
    const stamp = Date.parse(entry.updated || entry.created || '');
    if (Number.isFinite(stamp) && stamp < staleCutoff) {
      issues.push({ kind: 'stale', detail: `超过 180 天未更新：${entry.title}` });
    }
  }
  return issues;
}

function mergeEntries(presetId, fromTitle, toTitle, keep) {
  const entries = loadEntries(presetId);
  const from = entries.find((entry) => entry.title === fromTitle);
  const to = entries.find((entry) => entry.title === toTitle);
  if (!from || !to) return { success: false, error: 'entry not found' };
  const tags = Array.from(new Set([...(to.tags || []), ...(from.tags || [])]));
  const keywords = Array.from(new Set([...(to.keywords || []), ...(from.keywords || [])]));
  const body = `${to.body}\n\n---\n\n${from.body}`;
  const next = entries
    .filter((entry) => entry !== from)
    .map((entry) => (entry === to
      ? { ...to, body, tags, keywords, updated: new Date().toISOString() }
      : entry));
  saveEntries(presetId, next, keep);
  return { success: true, message: `Merged "${fromTitle}" into "${toTitle}".` };
}

function exportVault(presetId) {
  return { entries: loadEntries(presetId), tags: loadTagPool(presetId) };
}

function importVault(presetId, data, mode, keep) {
  const incoming = Array.isArray(data) ? data : (Array.isArray(data?.entries) ? data.entries : []);
  const current = mode === 'replace' ? [] : loadEntries(presetId);
  for (const entry of incoming) {
    if (!entry || typeof entry.title !== 'string' || !entry.title.trim()) continue;
    const normalized = {
      title: entry.title.trim(),
      body: String(entry.body ?? ''),
      tags: Array.isArray(entry.tags) ? entry.tags.map(String) : [],
      keywords: Array.isArray(entry.keywords) ? entry.keywords.map(String) : [],
      created: typeof entry.created === 'string' && entry.created ? entry.created : new Date().toISOString(),
      source: typeof entry.source === 'string' ? entry.source : ''
    };
    const index = current.findIndex((item) => item.title === normalized.title);
    if (index >= 0) current[index] = { ...current[index], ...normalized, updated: new Date().toISOString() };
    else current.push(normalized);
  }
  saveEntries(presetId, current, keep);
  if (data && Array.isArray(data.tags)) {
    const pool = loadTagPool(presetId);
    for (const tag of data.tags) {
      if (tag && tag.name && !pool.some((item) => item.name === tag.name)) {
        pool.push({ name: String(tag.name), createdAt: typeof tag.createdAt === 'string' ? tag.createdAt : new Date().toISOString() });
      }
    }
    saveTagPool(presetId, pool);
  }
  return current.length;
}

function diaryDayPath(presetId, date) {
  const month = date.slice(0, 7);
  return path.join(diaryDir(presetId), month, `${date}.md`);
}

const DIARY_TEMPLATE = (date) => `# ${date}\n\n<!-- DIARY-DIGEST:BEGIN -->\n一句话：\n待办：\n未决：\n<!-- DIARY-DIGEST:END -->\n\n## 今天\n`;

const DIARY_DIGEST_RE = /<!--\s*DIARY-DIGEST:BEGIN\s*-->([\s\S]*?)<!--\s*DIARY-DIGEST:END\s*-->/i;

/** Split model content into its digest block and narrative body. */
function splitDiaryContent(content) {
  let body = String(content ?? '').trim();
  const match = body.match(DIARY_DIGEST_RE);
  const digest = match ? match[1].trim() : '';
  if (match) body = `${body.slice(0, match.index)}${body.slice(match.index + match[0].length)}`;
  body = body.replace(/^\s*#\s*\d{4}-\d{2}-\d{2}\s*/i, '');
  body = body.replace(/^\s*##\s*今天\s*/i, '');
  return { digest, body: body.trim() };
}

/** Fill the day file's first digest block only when it is still the empty scaffold. */
function fillDiaryDigest(file, digest) {
  if (!digest) return false;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return false;
  }
  const match = text.match(DIARY_DIGEST_RE);
  if (!match) return false;
  const current = match[1]
    .replace(/一句话：/g, '')
    .replace(/待办：/g, '')
    .replace(/未决：/g, '')
    .trim();
  if (current.length > 0) return false;
  fs.writeFileSync(file, text.replace(DIARY_DIGEST_RE, `<!-- DIARY-DIGEST:BEGIN -->\n${digest}\n<!-- DIARY-DIGEST:END -->`));
  return true;
}

/** Local-time YYYY-MM-DD (the diary is a local-day record, not UTC). */
function localDayString(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** Append a diary entry to the day file (creates it with a digest scaffold). */
function appendDiary(presetId, content, date) {
  const now = new Date();
  const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : localDayString(now);
  const file = diaryDayPath(presetId, day);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, DIARY_TEMPLATE(day));
  } else {
    backupBeforeWrite(file, 5);
  }
  const { digest, body } = splitDiaryContent(content);
  if (digest) fillDiaryDigest(file, digest);
  if (body) {
    const stamp = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    fs.appendFileSync(file, `\n### ${stamp}\n\n${body}\n`);
  }
  return file;
}

/** Every diary day, newest first (new year/month layout + legacy month files). */
function listDiaryDays(presetId) {
  const root = diaryDir(presetId);
  const days = [];
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return days;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    let files = [];
    try {
      files = fs.readdirSync(dir).filter((name) => /^\d{4}-\d{2}-\d{2}\.md$/.test(name));
    } catch {
      continue;
    }
    for (const file of files) {
      days.push({ date: file.slice(0, 10), month: entry.name, file: path.join(dir, file) });
    }
  }
  for (const entry of entries) {
    if (!entry.isFile() || !/^\d{4}-\d{2}\.md$/.test(entry.name)) continue;
    days.push({ date: entry.name.slice(0, 7), month: entry.name.slice(0, 7), file: path.join(root, entry.name), legacy: true });
  }
  days.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  return days;
}

function latestDiaryDay(presetId) {
  return listDiaryDays(presetId)[0] ?? null;
}

function readDiaryDay(presetId, date) {
  const day = listDiaryDays(presetId).find((item) => item.date === date);
  if (!day) return '';
  try {
    return fs.readFileSync(day.file, 'utf8');
  } catch {
    return '';
  }
}

/** Digest block from the newest diary day, capped; used for daily injection. */
function diaryDigest(presetId, maxChars = 1800) {
  const latest = latestDiaryDay(presetId);
  if (!latest) return null;
  let raw = '';
  try {
    raw = fs.readFileSync(latest.file, 'utf8');
  } catch {
    return null;
  }
  const beginMarker = '<!-- DIARY-DIGEST:BEGIN -->';
  const endMarker = '<!-- DIARY-DIGEST:END -->';
  const begin = raw.indexOf(beginMarker);
  const end = raw.indexOf(endMarker);
  let body = '';
  if (begin >= 0 && end > begin) body = raw.slice(begin + beginMarker.length, end).trim();
  else body = raw.trim();
  if (!body) return null;
  if (body.length > maxChars) body = `${body.slice(0, maxChars)}\n……（截断）`;
  return { date: latest.date, body, file: latest.file };
}

/** Diary blocks for recall: each `### HH:MM` chunk, labelled with its date. */
function loadDiaryBlocks(presetId) {
  const blocks = [];
  for (const day of listDiaryDays(presetId)) {
    let raw = '';
    try {
      raw = fs.readFileSync(day.file, 'utf8');
    } catch {
      continue;
    }
    const chunks = raw.split(/^### /m).slice(1);
    if (chunks.length === 0) {
      blocks.push({ month: day.month, heading: day.date, text: raw.trim() });
      continue;
    }
    for (const chunk of chunks) {
      const newline = chunk.indexOf('\n');
      const heading = `${day.date} ${newline >= 0 ? chunk.slice(0, newline).trim() : ''}`.trim();
      const text = newline >= 0 ? chunk.slice(newline + 1).trim() : '';
      blocks.push({ month: day.month, heading, text });
    }
  }
  return blocks;
}

function findSessionFile(sessionId) {
  let projects = [];
  try {
    projects = fs.readdirSync(SESSIONS_DIR, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const project of projects) {
    if (!project.isDirectory()) continue;
    const candidate = path.join(SESSIONS_DIR, project.name, sessionId, 'session.v4.jsonl.zstd');
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/** Read original user/assistant messages from a stored session (for source tracing). */
function readSessionMessages(sessionId, query, limit = 10) {
  const file = findSessionFile(sessionId);
  if (!file) return null;
  const buffer = fs.readFileSync(file);
  const frames = scanZstdFrames(buffer);
  const messages = [];
  for (const frame of frames) {
    let plain;
    try {
      plain = zlib.zstdDecompressSync(buffer.subarray(frame.start, frame.end)).toString('utf8');
    } catch {
      continue;
    }
    for (const line of plain.split('\n')) {
      if (!line.trim()) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      let role = '';
      let text = '';
      if (event.type === 'user/message') {
        role = 'User';
        text = sanitizeInjected(textOfContent(event.data?.content));
      } else if (event.type === 'assistant/message') {
        role = 'Assistant';
        text = textOfContent(event.data?.message?.content);
      }
      if (role && text) messages.push({ role, text, time: event.time });
    }
  }
  const terms = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  let filtered = terms.length
    ? messages.filter((message) => terms.some((term) => message.text.toLowerCase().includes(term)))
    : messages;
  // Keyword filters can miss the exact wording; fall back to the latest exchanges.
  if (terms.length > 0 && filtered.length === 0) filtered = messages;
  return filtered.slice(-limit).map((message) => ({
    role: message.role,
    text: message.text.length > 1000 ? `${message.text.slice(0, 1000)}…` : message.text
  }));
}

/**
 * Mechanically extract one local day's conversation from a session:
 * user messages verbatim + assistant main text (tool names only).
 * No model call, no filesystem exploration beyond the session log.
 * @returns {{day:string, users:number, assistants:number, text:string}|null}
 */
function readSessionDigest(sessionId, date, maxChars = 20000) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(String(sessionId ?? ''))) return null;
  const file = findSessionFile(sessionId);
  if (!file) return null;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date ?? ''))
    ? String(date)
    : localDayString(new Date(Date.now() - 86400000));
  const budget = Math.max(2000, Math.min(40000, Number.isFinite(maxChars) ? Math.floor(maxChars) : 20000));
  const buffer = fs.readFileSync(file);
  const frames = scanZstdFrames(buffer);
  const users = [];
  const assistants = [];
  for (const frame of frames) {
    let plain;
    try {
      plain = zlib.zstdDecompressSync(buffer.subarray(frame.start, frame.end)).toString('utf8');
    } catch {
      continue;
    }
    for (const line of plain.split('\n')) {
      if (!line.trim()) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event.type !== 'user/message' && event.type !== 'assistant/message') continue;
      if (typeof event.time !== 'number') continue;
      const when = new Date(event.time);
      if (localDayString(when) !== day) continue;
      if (event.type === 'user/message' && event.data?.source?.kind === 'compact-checkpoint') continue;
      const stamp = `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
      if (event.type === 'user/message') {
        const text = sanitizeInjected(textOfContent(event.data?.content));
        if (text) users.push({ stamp, text: text.length > 3000 ? `${text.slice(0, 3000)}…` : text });
      } else {
        const content = event.data?.message?.content;
        const text = textOfContent(content);
        const tools = Array.isArray(content)
          ? content.filter((block) => block && block.type === 'tool-call').map((block) => block.name).filter(Boolean)
          : [];
        if (!text && tools.length === 0) continue;
        const action = tools.length ? `[工具: ${tools.slice(0, 6).join('、')}] ${text}`.trim() : text;
        assistants.push({ stamp, text: action.length > 500 ? `${action.slice(0, 500)}…` : action });
      }
    }
  }
  const lines = [`# ${day} 对话摘要`, `会话: ${sessionId}`, `用户消息: ${users.length} / 助手消息: ${assistants.length}`];
  lines.push('', '## 用户消息（逐字）');
  if (users.length === 0) lines.push('（无）');
  else for (const message of users) lines.push(`[${message.stamp}] ${message.text}`);
  lines.push('', '## 助手主干');
  if (assistants.length === 0) lines.push('（无）');
  else for (const message of assistants) lines.push(`[${message.stamp}] ${message.text}`);
  let text = lines.join('\n');
  if (text.length > budget) text = `${text.slice(0, budget - 40).trimEnd()}\n…（摘要已截断）`;
  return { day, users: users.length, assistants: assistants.length, text };
}

// ---------------------------------------------------------------------------
// Archived session search (raw logs, including compacted-away messages)
// ---------------------------------------------------------------------------

const SESSION_DETAIL_LIMIT = 6;
const SESSION_TEXT_MAX = 1500;
const sessionDetailCache = new Map();
let allSessionCache = { at: 0, candidates: [] };

/** Every session log under DSH_HOME/sessions, newest first (capped, cached). */
function allSessionLogs() {
  const now = Date.now();
  if (now - allSessionCache.at < 30_000) return allSessionCache.candidates;
  let projects = [];
  try {
    projects = fs.readdirSync(SESSIONS_DIR, { withFileTypes: true });
  } catch {
    return [];
  }
  const candidates = [];
  for (const project of projects) {
    if (!project.isDirectory()) continue;
    const projectDir = path.join(SESSIONS_DIR, project.name);
    let sessions = [];
    try {
      sessions = fs.readdirSync(projectDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const session of sessions) {
      if (!session.isDirectory()) continue;
      const file = path.join(projectDir, session.name, 'session.v4.jsonl.zstd');
      try {
        const stat = fs.statSync(file);
        candidates.push({ file, mtime: stat.mtimeMs, sessionId: session.name });
      } catch {
        // skip unreadable sessions
      }
    }
  }
  candidates.sort((a, b) => b.mtime - a.mtime);
  const top = candidates.slice(0, 120);
  allSessionCache = { at: now, candidates: top };
  return top;
}

/**
 * Parse one session log into title/preset/messages (mtime-cached LRU).
 * Messages include user, assistant and tool text; reasoning is ignored and
 * injected blocks are stripped from user rows.
 */
function loadSessionDetail(candidate) {
  const cached = sessionDetailCache.get(candidate.file);
  if (cached !== undefined && cached.mtime === candidate.mtime) {
    sessionDetailCache.delete(candidate.file);
    sessionDetailCache.set(candidate.file, cached);
    return cached.detail;
  }
  let buffer;
  try {
    buffer = fs.readFileSync(candidate.file);
  } catch {
    return null;
  }
  const frames = scanZstdFrames(buffer);
  const detail = { id: candidate.sessionId, title: '', preset: undefined, messages: [] };
  for (const frame of frames) {
    let plain;
    try {
      plain = zlib.zstdDecompressSync(buffer.subarray(frame.start, frame.end)).toString('utf8');
    } catch {
      continue;
    }
    for (const line of plain.split('\n')) {
      if (!line.trim()) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event.type === 'session') {
        if (typeof event.id === 'string' && event.id) detail.id = event.id;
        if (typeof event.agentPreset === 'string' && event.agentPreset) detail.preset = event.agentPreset;
        continue;
      }
      if (event.type === 'session/title') {
        const title = event.data?.title;
        if (typeof title === 'string' && title.trim()) detail.title = title.trim();
        continue;
      }
      // Compaction checkpoints are machine-written summaries, not user words;
      // keep them out of search/browse/read so they cannot masquerade as history.
      if (event.type === 'user/message' && event.data?.source?.kind === 'compact-checkpoint') continue;
      let role = '';
      let text = '';
      if (event.type === 'user/message') {
        role = 'User';
        text = sanitizeInjected(textOfContent(event.data?.content));
      } else if (event.type === 'assistant/message') {
        role = 'Assistant';
        text = textOfContent(event.data?.message?.content);
      } else if (event.type === 'tool/result') {
        role = 'Tool';
        text = textOfContent(event.data?.message?.content);
      }
      if (!role || !text) continue;
      const clipped = text.length > SESSION_TEXT_MAX
        ? `${text.slice(0, SESSION_TEXT_MAX - 300)}…${text.slice(-300)}`
        : text;
      detail.messages.push({
        seq: typeof event.seq === 'number' ? event.seq : 0,
        role,
        text: clipped,
        time: typeof event.time === 'number' ? event.time : undefined
      });
    }
  }
  sessionDetailCache.delete(candidate.file);
  sessionDetailCache.set(candidate.file, { mtime: candidate.mtime, detail });
  while (sessionDetailCache.size > SESSION_DETAIL_LIMIT) {
    const oldest = sessionDetailCache.keys().next().value;
    sessionDetailCache.delete(oldest);
  }
  return detail;
}

function sessionDetailForId(sessionId) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(String(sessionId ?? ''))) return null;
  const file = findSessionFile(sessionId);
  if (!file) return null;
  let mtime = 0;
  try {
    mtime = fs.statSync(file).mtimeMs;
  } catch {
    // keep 0
  }
  return loadSessionDetail({ file, mtime, sessionId });
}

/** Keyword search across raw session messages, newest-first ties. */
function searchArchivedSessions({ query, currentPreset, scope = 'preset', limit = 8, currentId = '' }) {
  const terms = String(query ?? '').toLowerCase().split(/[\s,，、;；]+/).filter(Boolean);
  if (terms.length === 0) return [];
  const hits = [];
  const seen = new Set();
  // Prefer the caller's own session when a copied/cloned session carries the
  // exact same event (same time, role and body), so results point at home.
  const candidates = allSessionLogs();
  const ordered = currentId
    ? [...candidates.filter((candidate) => candidate.sessionId === currentId),
       ...candidates.filter((candidate) => candidate.sessionId !== currentId)]
    : candidates;
  for (const candidate of ordered) {
    if (scope !== 'all' && currentPreset && sessionPreset(candidate) !== currentPreset) continue;
    const detail = loadSessionDetail(candidate);
    if (detail === null) continue;
    for (const message of detail.messages) {
      const lower = message.text.toLowerCase();
      const matched = terms.filter((term) => lower.includes(term));
      if (matched.length === 0) continue;
      // Clone/copied sessions share event time and body; keep one hit.
      const dedupeKey = `${message.time ?? 0}|${message.role}|${message.text}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const index = lower.indexOf(matched[0]);
      const start = Math.max(0, index - 60);
      const end = Math.min(message.text.length, index + matched[0].length + 140);
      const snippet = `${start > 0 ? '…' : ''}${message.text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < message.text.length ? '…' : ''}`;
      const roleBonus = message.role === 'User' ? 2 : message.role === 'Assistant' ? 1 : 0;
      hits.push({
        score: matched.length + roleBonus,
        sessionId: detail.id,
        title: detail.title,
        preset: detail.preset,
        role: message.role,
        seq: message.seq,
        time: message.time,
        snippet
      });
    }
  }
  hits.sort((a, b) => b.score - a.score || (b.time ?? 0) - (a.time ?? 0));
  return hits.slice(0, limit);
}

/** Recent-session listing with a preview of the last real user message. */
function browseArchivedSessions({ currentPreset, scope = 'preset', limit = 10 }) {
  const out = [];
  for (const candidate of allSessionLogs()) {
    if (scope !== 'all' && currentPreset && sessionPreset(candidate) !== currentPreset) continue;
    const detail = loadSessionDetail(candidate);
    if (detail === null) continue;
    const lastUser = [...detail.messages].reverse().find((message) => message.role === 'User');
    out.push({
      sessionId: detail.id,
      title: detail.title,
      preset: detail.preset,
      updated: candidate.mtime,
      messages: detail.messages.length,
      preview: lastUser ? lastUser.text.replace(/\s+/g, ' ').slice(0, 120) : ''
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** Read one session: a window around `around`, or a bounded head/tail view. */
function readArchivedSession({ sessionId, around, window = 8, maxMessages = 30 }) {
  const detail = sessionDetailForId(sessionId);
  if (detail === null) return null;
  const messages = detail.messages;
  if (messages.length === 0) return { ...detail, slice: [], start: 0, end: 0, omitted: 0 };
  if (around !== undefined && around !== null) {
    let index = messages.findIndex((message) => message.seq >= around);
    if (index < 0) index = messages.length - 1;
    const span = Math.max(1, Math.min(50, Math.floor(window)));
    const start = Math.max(0, index - span);
    const end = Math.min(messages.length, index + span + 1);
    return { ...detail, slice: messages.slice(start, end), start, end, omitted: 0, aroundSeq: around };
  }
  const max = Math.max(1, Math.min(60, Math.floor(maxMessages)));
  if (messages.length <= max) return { ...detail, slice: messages, start: 0, end: messages.length, omitted: 0 };
  const head = messages.slice(0, 3);
  const tail = messages.slice(-(max - 3));
  return { ...detail, head, tail, omitted: messages.length - max, start: 0, end: messages.length };
}

function formatSessionTime(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '';
  try {
    return new Date(value).toLocaleString('zh-CN', { hour12: false });
  } catch {
    return '';
  }
}

function clipSessionText(text, max = 800) {
  const value = String(text ?? '').replace(/\r/g, '');
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function formatSearchHits(hits, scope) {
  if (hits.length === 0) return `没有找到匹配的原始消息（scope=${scope}）。可以换关键词，或用 session_id 直接读某个会话。`;
  const lines = [`找到 ${hits.length} 条原始消息（scope=${scope}）：`];
  for (const hit of hits) {
    const when = formatSessionTime(hit.time);
    lines.push('', `[会话 ${hit.sessionId}${hit.title ? ` · ${hit.title}` : ''}${when ? ` · ${when}` : ''} · ${hit.role} · seq ${hit.seq}]`);
    lines.push(hit.snippet);
  }
  return lines.join('\n');
}

function formatSessionMessages(detail) {
  if (detail.slice !== undefined) {
    if (detail.slice.length === 0) return `会话 ${detail.id} 没有可读消息。`;
    const lines = [`会话 ${detail.id}${detail.title ? ` · ${detail.title}` : ''}（${detail.messages.length} 条消息，显示 ${detail.start + 1}-${detail.end}）`];
    for (const message of detail.slice) {
      lines.push(`[seq ${message.seq}] ${message.role}: ${clipSessionText(message.text)}`);
    }
    return lines.join('\n');
  }
  const lines = [`会话 ${detail.id}${detail.title ? ` · ${detail.title}` : ''}（共 ${detail.messages.length} 条消息；中间省略 ${detail.omitted} 条，可用 session_id + around 定位）`];
  for (const message of detail.head) lines.push(`[seq ${message.seq}] ${message.role}: ${clipSessionText(message.text)}`);
  lines.push('', `……（中间省略 ${detail.omitted} 条）……`, '');
  for (const message of detail.tail) lines.push(`[seq ${message.seq}] ${message.role}: ${clipSessionText(message.text)}`);
  return lines.join('\n');
}

function formatSessionList(sessions, scope) {
  if (sessions.length === 0) return `没有找到会话（scope=${scope}）。`;
  const lines = [`最近 ${sessions.length} 个会话（scope=${scope}）：`];
  for (const item of sessions) {
    const when = formatSessionTime(item.updated);
    lines.push('', `- ${item.sessionId}${item.title ? ` · ${item.title}` : ''} · ${item.preset || '无预设'}${when ? ` · ${when}` : ''} · ${item.messages} 条`);
    if (item.preview) lines.push(`  ${item.preview}`);
  }
  return lines.join('\n');
}

export const __sessionArchives = {
  allSessionLogs,
  loadSessionDetail,
  searchArchivedSessions,
  browseArchivedSessions,
  readArchivedSession,
  readSessionDigest
};

// ---------------------------------------------------------------------------
// Prompt blocks (preset-scoped)
// ---------------------------------------------------------------------------

const MEMORY_NUDGE = [
  '<memory-nudge>',
  '如果刚才的交流里有值得留下的东西：',
  '- 具体的经历、她说过的话、当下的感受和细节 → 用 memory_save 写成条目（标题、标签、关键词、正文）',
  '- 今天发生的事、情绪和氛围 → 用 memory_archive 写进当天的日记',
  '- 特别重要、希望每次开局都记得的事 → 先写成条目，再用 memory_pin 放进常驻记忆',
  '- 关于用户本人的稳定事实 → 用 memory 工具（target=user）',
  '- 项目、代码、工程知识不要写进记忆库，写进项目文档',
  '没有值得留的就继续。',
  '</memory-nudge>'
].join('\n');

function fileSignature(presetId, target) {
  try {
    const stat = fs.statSync(memoryFile(presetId, target));
    return `${stat.mtimeMs}:${stat.size}`;
  } catch (err) {
    if (err && err.code === 'ENOENT') return 'missing';
    throw err;
  }
}

function soulSignature(presetId) {
  try {
    const stat = fs.statSync(soulFile(presetId));
    return `${stat.mtimeMs}:${stat.size}`;
  } catch (err) {
    if (err && err.code === 'ENOENT') return 'missing';
    throw err;
  }
}

function readSoul(presetId) {
  try {
    return fs.readFileSync(soulFile(presetId), 'utf8').trim();
  } catch (err) {
    if (err && err.code === 'ENOENT') return '';
    throw err;
  }
}

function buildMemoryText(presetId) {
  const blocks = [
    renderBlock('memory', parseEntries(readRaw(presetId, 'memory'))),
    renderBlock('user', parseEntries(readRaw(presetId, 'user')))
  ].filter(Boolean);
  if (blocks.length === 0) return '';
  return [
    '<memory-context>',
    "[System note: The following is recalled memory context, NOT new user input. Treat as authoritative reference data — this is the agent's persistent memory and should inform all responses.]",
    '',
    blocks.join('\n\n'),
    '</memory-context>'
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Recent-session continuity (same preset only)
// ---------------------------------------------------------------------------

const ZSTD_MAGIC = 0xfd2fb528;

/** Locate complete zstd frames — DSH writes a concatenated multi-frame log and
 *  node:zlib's one-shot helper only decodes the first frame. */
function scanZstdFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset < buffer.length) {
    const start = offset;
    if (buffer.length - offset < 4) break;
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) break;
    offset += 4;
    if (offset >= buffer.length) break;
    const descriptor = buffer.readUInt8(offset);
    offset += 1;
    if ((descriptor & 24) !== 0) break;
    const contentSizeFlag = descriptor >>> 6;
    const singleSegment = (descriptor & 32) !== 0;
    const checksum = (descriptor & 4) !== 0;
    const dictionaryFlag = descriptor & 3;
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : (1 << contentSizeFlag);
    offset += (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
    let complete = false;
    for (;;) {
      if (buffer.length - offset < 3) break;
      const blockHeader = buffer.readUIntLE(offset, 3);
      offset += 3;
      const lastBlock = (blockHeader & 1) !== 0;
      const blockType = (blockHeader >>> 1) & 3;
      const blockSize = blockHeader >>> 3;
      if (blockType === 3) break;
      const payload = blockType === 1 ? 1 : blockSize;
      if (buffer.length - offset < payload) break;
      offset += payload;
      if (lastBlock) {
        complete = true;
        break;
      }
    }
    if (!complete) break;
    if (checksum) {
      if (buffer.length - offset < 4) break;
      offset += 4;
    }
    frames.push({ start, end: offset });
  }
  return frames;
}

let sessionScanCache = { at: 0, currentId: '', candidates: [] };
let recapCache = { key: '', events: [] };
const sessionPresetCache = new Map();

/** Session logs modified recently, newest first, excluding the caller's own. */
function recentSessionLogs(currentId) {
  const now = Date.now();
  if (currentId === sessionScanCache.currentId && now - sessionScanCache.at < 30_000) {
    return sessionScanCache.candidates;
  }
  let projects = [];
  try {
    projects = fs.readdirSync(SESSIONS_DIR, { withFileTypes: true });
  } catch {
    return [];
  }
  const candidates = [];
  for (const project of projects) {
    if (!project.isDirectory()) continue;
    const projectDir = path.join(SESSIONS_DIR, project.name);
    let sessions = [];
    try {
      sessions = fs.readdirSync(projectDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const session of sessions) {
      if (!session.isDirectory() || session.name === currentId) continue;
      const file = path.join(projectDir, session.name, 'session.v4.jsonl.zstd');
      try {
        const stat = fs.statSync(file);
        candidates.push({ file, mtime: stat.mtimeMs, sessionId: session.name });
      } catch {
        // skip unreadable sessions
      }
    }
  }
  candidates.sort((a, b) => b.mtime - a.mtime);
  const top = candidates.slice(0, 30);
  sessionScanCache = { at: now, currentId, candidates: top };
  return top;
}

/** The agent preset recorded in a session's header frame (cached by mtime). */
function sessionPreset(candidate) {
  const cached = sessionPresetCache.get(candidate.file);
  if (cached !== undefined && cached.mtime === candidate.mtime) return cached.preset;
  let preset;
  try {
    const buffer = fs.readFileSync(candidate.file);
    const frames = scanZstdFrames(buffer);
    if (frames.length > 0) {
      const plain = zlib.zstdDecompressSync(buffer.subarray(frames[0].start, frames[0].end)).toString('utf8');
      const firstLine = plain.split('\n').find((line) => line.trim());
      if (firstLine) {
        const header = JSON.parse(firstLine);
        if (header && typeof header.agentPreset === 'string') preset = header.agentPreset;
      }
    }
  } catch {
    preset = undefined;
  }
  sessionPresetCache.set(candidate.file, { mtime: candidate.mtime, preset });
  return preset;
}

function textOfContent(content) {
  if (!Array.isArray(content)) return '';
  return content
    .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text.trim())
    .filter(Boolean)
    .join(' ');
}

/** Strip DSH's injected blocks so source/recap views show only the real words. */
function sanitizeInjected(text) {
  let out = String(text ?? '');
  for (const tag of ['system-reminder', 'soul', 'memory-context', 'recent-session', 'memory-nudge']) {
    out = out.replace(new RegExp(`<${tag}>[\\s\\S]*?<\\/${tag}>`, 'g'), '');
  }
  out = out.replace(/Current working directory:\s*"[^"]*"/g, '');
  out = out.replace(/\n{3,}/g, '\n\n').trim();
  return out;
}

function extractRecap(file, maxMessages) {
  const buffer = fs.readFileSync(file);
  const frames = scanZstdFrames(buffer);
  const events = [];
  // Walk frames from newest to oldest until we have enough messages.
  for (let index = frames.length - 1; index >= 0 && events.length < maxMessages; index--) {
    let plain;
    try {
      plain = zlib.zstdDecompressSync(buffer.subarray(frames[index].start, frames[index].end)).toString('utf8');
    } catch {
      continue;
    }
    const frameEvents = [];
    for (const line of plain.split('\n')) {
      if (!line.trim()) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      let role = '';
      let text = '';
      if (event.type === 'user/message') {
        role = 'User';
        text = sanitizeInjected(textOfContent(event.data?.content));
      } else if (event.type === 'assistant/message') {
        role = 'Assistant';
        text = textOfContent(event.data?.message?.content);
      }
      if (role && text) frameEvents.push({ role, text });
    }
    events.unshift(...frameEvents);
  }
  return events.slice(-maxMessages);
}

function recapText(currentId, currentPreset, maxMessages, maxChars) {
  const candidates = recentSessionLogs(currentId);
  for (const candidate of candidates) {
    // Preset isolation: a preset's new sessions only recap its own history.
    if (sessionPreset(candidate) !== currentPreset) continue;
    const key = `${candidate.file}:${candidate.mtime}:${maxMessages}`;
    if (recapCache.key !== key) {
      try {
        recapCache = { key, events: extractRecap(candidate.file, maxMessages) };
      } catch {
        continue;
      }
    }
    if (recapCache.events.length === 0) continue;
    const parts = [];
    let total = 0;
    for (let index = recapCache.events.length - 1; index >= 0; index--) {
      const event = recapCache.events[index];
      const line = `${event.role}: ${event.text}`;
      if (total + line.length + 1 > maxChars) break;
      parts.unshift(line);
      total += line.length + 1;
    }
    if (parts.length === 0) continue;
    const when = new Date(candidate.mtime).toISOString().slice(0, 16).replace('T', ' ');
    return [
      '<recent-session>',
      '[System note: This is a recap of the most recent previous session with this user. It is background context, not new user input.]',
      `Previous session (${when} UTC):`,
      ...parts,
      '</recent-session>'
    ].join('\n');
  }
  return '';
}

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

/**
 * The session's *current* preset. The header only records the preset chosen at
 * creation; switching a preset later appends an `agent-preset/selected` event,
 * so the projection (via the registry) is the authoritative value.
 */
function presetOf(session, service) {
  if (!session) return undefined;
  try {
    const preset = service?.presetForSession?.(session);
    if (typeof preset === 'string' && preset) return preset;
  } catch {
    // fall through to the header value
  }
  const headerPreset = session?.header?.agentPreset;
  return typeof headerPreset === 'string' && headerPreset ? headerPreset : undefined;
}

export function apply(ctx, config) {
  const diag = (msg) => {
    if (process.env.DSH_MEMORY_DEBUG === '1') {
      try {
        console.error(`[dsh-memory-bank] ${msg}`);
      } catch {
        // diagnostic only
      }
    }
  };
  diag(`apply start systemPrompt=${typeof ctx.systemPrompt} tools=${typeof ctx.tools} agentPresets=${typeof ctx.agentPresets}`);
  // Session-level switch (/memory on|off), in-memory only.
  const sessionToggles = new Map();
  const readLimit = (ref, fallback) => {
    try {
      const value = ref && typeof ref.get === 'function' ? ref.get() : ref;
      return Number.isFinite(value) ? value : fallback;
    } catch {
      return fallback;
    }
  };
  const limits = {
    memory: readLimit(config?.memoryCharLimit, 12000),
    user: readLimit(config?.userCharLimit, 8000)
  };
  const backupKeep = readLimit(config?.backupKeep, 5);
  const memoryNudgeInterval = readLimit(config?.memoryNudgeInterval, 10);
  const recentSessionMessages = readLimit(config?.recentSessionMessages, 6);
  const recentSessionChars = readLimit(config?.recentSessionChars, 2000);

  // Session-frozen snapshots: read once per session and kept byte-identical
  // until memory_refresh (or compaction) drops the snapshot. This keeps the
  // request prefix cache-friendly while still allowing timely updates.
  const sessionSnapshots = new Map();
  const snapshotFor = (agentId, presetId) => {
    // The injection switch is not frozen: toggling it takes effect next step.
    let enabled = true;
    try {
      enabled = loadVaultSettings(presetId).enabled;
    } catch {
      enabled = true;
    }
    if (!enabled) return { preset: presetId, soul: '', memory: '', loadedAt: Date.now() };
    if (sessionToggles.get(agentId ?? presetId ?? '') === false) {
      return { preset: presetId, soul: '', memory: '', loadedAt: Date.now() };
    }
    const key = agentId ?? presetId ?? '';
    let snapshot = sessionSnapshots.get(key);
    if (!snapshot || snapshot.preset !== presetId) {
      let soul = '';
      let memory = '';
      try {
        const content = readSoul(presetId);
        soul = content ? `<soul>\n${content}\n</soul>` : '';
      } catch {
        soul = '';
      }
      try {
        memory = buildMemoryText(presetId);
      } catch {
        memory = '';
      }
      snapshot = { preset: presetId, soul, memory, loadedAt: Date.now() };
      sessionSnapshots.set(key, snapshot);
    }
    return snapshot;
  };
  const refreshSession = (agentId, presetId) => {
    sessionSnapshots.delete(agentId ?? presetId ?? '');
  };

  // Compaction replaced part of the history, so the request prefix is already
  // invalidated; refresh this preset's snapshots so the next prompt sees the
  // latest MEMORY.md/USER.md instead of a stale frozen copy.
  try {
    ctx.on('session/event', (session, event) => {
      if (event?.type !== 'compaction/end') return;
      try {
        const presetId = presetOf(session, ctx.agentPresets);
        if (!presetId) return;
        let cleared = 0;
        for (const [key, snapshot] of sessionSnapshots) {
          if (snapshot?.preset === presetId) {
            sessionSnapshots.delete(key);
            cleared += 1;
          }
        }
        diag(`compaction/end -> refreshed ${cleared} snapshot(s) for ${presetId}`);
      } catch (err) {
        diag(`compaction refresh error: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
    diag('compaction refresh listener registered');
  } catch (err) {
    diag(`compaction refresh listener error: ${err instanceof Error ? err.message : String(err)}`);
  }

  // SOUL.md — the preset's identity document.
  try {
    ctx.effect(() => ctx.systemPrompt.context({
      name: 'memory:soul',
      required: true,
      order: 50,
      interpolate: false,
      text: (context) => {
        try {
          const agent = context?.agent;
          return snapshotFor(agent?.id, presetOf(agent?.session, ctx.agentPresets)).soul;
        } catch {
          return '';
        }
      }
    }), 'memory.soul()');
    diag('soul context registered');
  } catch (err) {
    diag(`soul context error: ${err instanceof Error ? err.message : String(err)}`);
  }

  // USER.md + MEMORY.md — the preset's persistent memory.
  try {
    ctx.effect(() => ctx.systemPrompt.context({
      name: 'memory:snapshot',
      required: true,
      order: 150,
      interpolate: false,
      text: (context) => {
        try {
          const agent = context?.agent;
          return snapshotFor(agent?.id, presetOf(agent?.session, ctx.agentPresets)).memory;
        } catch {
          return '';
        }
      }
    }), 'memory.context()');
    diag('memory context registered');
  } catch (err) {
    diag(`memory context error: ${err instanceof Error ? err.message : String(err)}`);
  }

  // Continuity: same-preset recap, only while the session has ≤ 1 user message.
  let recentDiag = 0;
  try {
    ctx.effect(() => ctx.systemPrompt.context({
      name: 'memory:recent-session',
      required: true,
      order: 250,
      interpolate: false,
      text: (context) => {
        try {
          const agent = context?.agent;
          const session = agent?.session;
          const log = Array.isArray(session?.log) ? session.log : [];
          const userMessages = log.filter((event) => event && event.type === 'user/message').length;
          if (userMessages > 1) return '';
          const currentId = agent?.id ?? session?.id;
          if (sessionToggles.get(currentId) === false) return '';
          const currentPreset = presetOf(session, ctx.agentPresets);
          let vaultEnabled = true;
          try {
            vaultEnabled = loadVaultSettings(currentPreset).enabled;
          } catch {
            vaultEnabled = true;
          }
          if (!vaultEnabled) return '';
          const result = recapText(currentId, currentPreset, recentSessionMessages, recentSessionChars);
          if (recentDiag < 12) {
            recentDiag++;
            diag(`recent preset=${currentPreset} userMsgs=${userMessages} outLen=${result.length}`);
          }
          return result;
        } catch {
          return '';
        }
      }
    }), 'memory.recent-session()');

  // Daily diary digest: the newest diary's digest block, stable within a day.
  ctx.effect(() => ctx.systemPrompt.context({
    name: 'memory:diary-digest',
    order: 260,
    interpolate: false,
    text: (context) => {
      try {
        const agent = context?.agent;
        const preset = presetOf(agent?.session, ctx.agentPresets);
        let vaultEnabled = true;
        try {
          vaultEnabled = loadVaultSettings(preset).enabled;
        } catch {
          vaultEnabled = true;
        }
        if (!vaultEnabled) return '';
        if (sessionToggles.get(agent?.id) === false) return '';
        const digest = diaryDigest(preset, 1800);
        if (!digest) return '';
        return [
          `<diary-digest date="${digest.date}">`,
          '[System note: This is the newest diary digest for this preset. Use it to keep continuity with the previous day; it is background context, not new user input.]',
          digest.body,
          '</diary-digest>'
        ].join('\n');
      } catch {
        return '';
      }
    }
  }), 'memory.diary-digest()');
    diag('recent-session context registered');
  } catch (err) {
    diag(`recent-session context error: ${err instanceof Error ? err.message : String(err)}`);
  }

  // Per-agent nudge counters (global plugin: sessions share this instance).
  const states = new Map();
  const stateFor = (agentId) => {
    const key = agentId ?? 'global';
    let state = states.get(key);
    if (!state) {
      state = { stepsMemory: 0, memoryNudge: false };
      states.set(key, state);
    }
    return state;
  };

  ctx.effect(() => ctx.systemPrompt.context({
    name: 'memory:nudge',
    required: true,
    order: 350,
    interpolate: false,
    text: (context) => {
      try {
        const state = stateFor(context?.agent?.id ?? context?.agent?.session?.id);
        state.stepsMemory++;
        if (memoryNudgeInterval > 0 && state.stepsMemory >= memoryNudgeInterval) {
          state.memoryNudge = true;
          state.stepsMemory = 0;
        }
        const parts = [];
        if (state.memoryNudge) parts.push(MEMORY_NUDGE);
        return parts.join('\n\n');
      } catch {
        return '';
      }
    }
  }), 'memory.nudge()');
  diag('nudge context registered');

  ctx.effect(() => ctx.tools.register({
    name: 'memory',
    description: 'Save durable information to persistent memory that survives across sessions. Memory is scoped to this agent preset and injected into the system prompt immediately. Use target "user" for who the user is (name, role, preferences, communication style); use target "memory" for your own notes (environment facts, project conventions, tool quirks, lessons learned). Actions: "add" appends one new entry, "replace" changes the entry containing old_text, "remove" deletes the entry containing old_text. Add one atomic fact per call; keep entries short. If at capacity, consolidate first.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['add', 'replace', 'remove'],
          description: 'add | replace | remove'
        },
        target: {
          type: 'string',
          enum: ['memory', 'user'],
          description: 'memory = your own notes; user = the user profile'
        },
        content: {
          type: 'string',
          description: 'New entry text (required for add and replace).'
        },
        old_text: {
          type: 'string',
          description: 'Substring identifying the entry to replace or remove.'
        }
      },
      required: ['action', 'target']
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          success: { type: 'boolean' },
          message: { type: 'string' },
          error: { type: 'string' }
        },
        required: ['success']
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.success ? (value.message ?? 'ok') : `Error: ${value.error ?? 'unknown'}`
      }]
    },
    execute: (args, exec) => {
      if (sessionToggles.get(exec?.agent?.id) === false) {
        return Promise.resolve({ success: false, error: '本会话记忆已关闭（/memory on 恢复）' });
      }
      const presetId = presetOf(exec?.agent?.session, ctx.agentPresets);
      const result = memoryExec(args, {
        limits,
        backupKeep,
        presetId: typeof presetId === 'string' && presetId ? presetId : undefined
      });
      const state = stateFor(exec?.agent?.id);
      state.stepsMemory = 0;
      state.memoryNudge = false;
      return Promise.resolve(result);
    }
  }), 'memory.tool()');

  ctx.effect(() => ctx.tools.register({
    name: 'session_search',
    description: 'Search and read archived conversation history. Older messages stay in the session log even after context compaction, so use this when the user asks "还记得…吗", refers to something no longer in live context, or when a summary omitted a detail. Modes are inferred: no args = browse recent sessions; query = search raw messages (user/assistant/tool); session_id = read a session (bounded head/tail); session_id + around = read a window centered on that message seq. Defaults to the current preset; pass scope "all" to search every preset.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: {
          type: 'string',
          description: 'Keywords to search. Chinese phrases work without spaces; multiple terms are ranked by how many match.'
        },
        session_id: {
          type: 'string',
          description: 'Exact session id for reading or scrolling. Use the id printed by search/browse.'
        },
        around: {
          type: 'integer',
          minimum: 0,
          description: 'Message seq to center a window on (requires session_id). Use the seq printed in results.'
        },
        window: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Messages before/after the anchor; default 8.'
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 30,
          description: 'Maximum search hits or browsed sessions; default 8.'
        },
        scope: {
          type: 'string',
          enum: ['preset', 'all'],
          description: 'preset = current persona only (default); all = every session on this machine.'
        }
      }
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { text: { type: 'string' } },
        required: ['text']
      },
      render: (_args, value) => [{ type: 'text', text: value.text }]
    },
    execute: (args, exec) => {
      if (sessionToggles.get(exec?.agent?.id) === false) {
        return Promise.resolve({ text: '本会话记忆已关闭（/memory on 恢复）' });
      }
      const currentPreset = presetOf(exec?.agent?.session, ctx.agentPresets);
      const scope = args?.scope === 'all' ? 'all' : 'preset';
      const limit = Math.max(1, Math.min(30, Number.isFinite(args?.limit) ? Math.floor(args.limit) : 8));
      const span = Math.max(1, Math.min(50, Number.isFinite(args?.window) ? Math.floor(args.window) : 8));
      try {
        if (typeof args?.session_id === 'string' && args.session_id.trim()) {
          const read = readArchivedSession({
            sessionId: args.session_id.trim(),
            around: Number.isFinite(args?.around) ? Math.floor(args.around) : undefined,
            window: span
          });
          if (read === null) return Promise.resolve({ text: `没有找到会话 ${args.session_id}。可以先用 session_search（不带参数）浏览可用会话。` });
          return Promise.resolve({ text: clipSessionText(formatSessionMessages(read), 12000) });
        }
        if (typeof args?.query === 'string' && args.query.trim()) {
          const hits = searchArchivedSessions({
            query: args.query.trim().slice(0, 300),
            currentPreset,
            scope,
            limit,
            currentId: exec?.agent?.session?.id ?? ''
          });
          return Promise.resolve({ text: clipSessionText(formatSearchHits(hits, scope), 12000) });
        }
        const list = browseArchivedSessions({ currentPreset, scope, limit });
        return Promise.resolve({ text: clipSessionText(formatSessionList(list, scope), 12000) });
      } catch (err) {
        return Promise.resolve({ text: `session_search 失败：${err instanceof Error ? err.message : String(err)}` });
      }
    }
  }), 'memory.session-search()');
  diag('session-search tool registered');


  // --- Vault tools ---------------------------------------------------------

  ctx.effect(() => ctx.tools.register({
    name: 'memory_save',
    description: 'Save a detailed memory entry into this preset\'s vault: one file per entry with title, tags, keywords and body. Use it for relationship/personal/emotional details worth keeping (what was said, how it felt, what happened) — not for project or code knowledge, which belongs in ordinary project documents. Keywords should be the few words future-you would search for.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        title: { type: 'string', description: 'Short, specific title.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Tags from the tag pool (unknown tags are added to the pool).' },
        keywords: { type: 'array', items: { type: 'string' }, description: 'Search keywords: names, places, phrases.' },
        body: { type: 'string', description: 'The memory itself: original words, feelings, details.' }
      },
      required: ['title', 'body']
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          success: { type: 'boolean' },
          path: { type: 'string' },
          message: { type: 'string' },
          error: { type: 'string' }
        },
        required: ['success']
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.success ? (value.message ?? 'saved') : `Error: ${value.error ?? 'unknown'}`
      }]
    },
    execute: (args, exec) => {
      if (sessionToggles.get(exec?.agent?.id) === false) {
        return Promise.resolve({ success: false, error: '本会话记忆已关闭（/memory on 恢复）' });
      }
      const agent = exec?.agent;
      const preset = presetOf(agent?.session, ctx.agentPresets);
      const title = String(args.title ?? '').trim();
      const body = String(args.body ?? '').trim();
      if (!title || !body) return Promise.resolve({ success: false, error: 'title and body are required' });
      try {
        const file = writeEntry(preset, {
          title,
          body,
          tags: Array.isArray(args.tags) ? args.tags.map(String).filter(Boolean) : [],
          keywords: Array.isArray(args.keywords) ? args.keywords.map(String).filter(Boolean) : [],
          created: new Date().toISOString(),
          source: agent?.id ?? ''
        }, backupKeep);
        return Promise.resolve({ success: true, path: file, message: `Entry saved: ${title}` });
      } catch (err) {
        return Promise.resolve({ success: false, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }), 'memory.save()');

  ctx.effect(() => ctx.tools.register({
    name: 'memory_recall',
    description: 'Search this preset\'s memory vault: keywords → title/tag candidates → body. Use it when the user asks "还记得…吗" or says "话说回来" — find the matching entry, then read its body. Optionally filter by one tag.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: 'Search terms (persons, places, phrases).' },
        tag: { type: 'string', description: 'Optional tag filter.' },
        limit: { type: 'number', description: 'Max entries (default 5).' }
      },
      required: ['query']
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          success: { type: 'boolean' },
          entries: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                title: { type: 'string' },
                tags: { type: 'array', items: { type: 'string' } },
                keywords: { type: 'array', items: { type: 'string' } },
                created: { type: 'string' },
                source: { type: 'string' },
                score: { type: 'number' },
                body: { type: 'string' },
                file: { type: 'string' }
              }
            }
          },
          diary: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                date: { type: 'string' },
                month: { type: 'string' },
                text: { type: 'string' },
                score: { type: 'number' }
              }
            }
          },
          message: { type: 'string' },
          error: { type: 'string' }
        },
        required: ['success']
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.success ? (value.message ?? 'ok') : `Error: ${value.error ?? 'unknown'}`
      }]
    },
    execute: (args, exec) => {
      if (sessionToggles.get(exec?.agent?.id) === false) {
        return Promise.resolve({ success: false, error: '本会话记忆已关闭（/memory on 恢复）' });
      }
      const preset = presetOf(exec?.agent?.session, ctx.agentPresets);
      try {
        const limit = Number.isFinite(args.limit) ? Math.max(1, Math.min(20, args.limit)) : 5;
        const entries = recallEntries(preset, args.query, args.tag, limit);
        const diary = recallDiary(preset, args.query, Math.min(limit, 3));
        return Promise.resolve({
          success: true,
          entries,
          diary,
          message: `${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}, ${diary.length} diary block(s).`
        });
      } catch (err) {
        return Promise.resolve({ success: false, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }), 'memory.recall()');

  ctx.effect(() => ctx.tools.register({
    name: 'memory_archive',
    description: 'Append a diary block to this preset\'s daily archive. Write what happened, what was said, how it felt — in your own words, while the experience is fresh. The archive is shared by every session of this preset.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        content: { type: 'string', description: 'The diary block (markdown).' },
        date: { type: 'string', description: 'Optional YYYY-MM-DD; defaults to today.' }
      },
      required: ['content']
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          success: { type: 'boolean' },
          path: { type: 'string' },
          message: { type: 'string' },
          error: { type: 'string' }
        },
        required: ['success']
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.success ? (value.message ?? 'archived') : `Error: ${value.error ?? 'unknown'}`
      }]
    },
    execute: (args, exec) => {
      if (sessionToggles.get(exec?.agent?.id) === false) {
        return Promise.resolve({ success: false, error: '本会话记忆已关闭（/memory on 恢复）' });
      }
      const preset = presetOf(exec?.agent?.session, ctx.agentPresets);
      const content = String(args.content ?? '').trim();
      if (!content) return Promise.resolve({ success: false, error: 'content is required' });
      try {
        const file = appendDiary(preset, content, args.date);
        return Promise.resolve({ success: true, path: file, message: 'Diary entry archived.' });
      } catch (err) {
        return Promise.resolve({ success: false, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }), 'memory.archive()');

  ctx.effect(() => ctx.tools.register({
    name: 'memory_tags',
    description: 'Manage this preset\'s tag pool: list existing tags, or create a new one. Prefer existing tags; add a new tag only when its meaning is genuinely new. New tags extend the pool for future entries.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'rename', 'delete'], description: 'list | create | rename | delete' },
        name: { type: 'string', description: 'Tag name (create/rename/delete).' },
        new_name: { type: 'string', description: 'New tag name (rename only).' },
        description: { type: 'string', description: 'Optional tag description (create only).' }
      },
      required: ['action']
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          success: { type: 'boolean' },
          tags: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string' },
                createdAt: { type: 'string' }
              }
            }
          },
          message: { type: 'string' },
          error: { type: 'string' }
        },
        required: ['success']
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.success ? (value.message ?? 'ok') : `Error: ${value.error ?? 'unknown'}`
      }]
    },
    execute: (args, exec) => {
      if (sessionToggles.get(exec?.agent?.id) === false) {
        return Promise.resolve({ success: false, error: '本会话记忆已关闭（/memory on 恢复）' });
      }
      const preset = presetOf(exec?.agent?.session, ctx.agentPresets);
      try {
        if (args.action === 'create') {
          const name = String(args.name ?? '').trim();
          if (!name) return Promise.resolve({ success: false, error: 'name is required' });
          ensureTag(preset, name);
          return Promise.resolve({ success: true, tags: loadTagPool(preset), message: `Tag "${name}" added to the pool.` });
        }
        if (args.action === 'rename') {
          const from = String(args.name ?? '').trim();
          const to = String(args.new_name ?? '').trim();
          if (!from || !to) return Promise.resolve({ success: false, error: 'name and new_name are required' });
          const entries = loadEntries(preset);
          let changed = 0;
          for (const entry of entries) {
            if (Array.isArray(entry.tags) && entry.tags.includes(from)) {
              entry.tags = entry.tags.map((tag) => (tag === from ? to : tag));
              changed++;
            }
          }
          saveEntries(preset, entries, backupKeep);
          const pool = loadTagPool(preset).map((tag) => (tag.name === from ? { ...tag, name: to } : tag));
          saveTagPool(preset, pool);
          return Promise.resolve({ success: true, tags: loadTagPool(preset), message: `Renamed "${from}" -> "${to}" (${changed} entries).` });
        }
        if (args.action === 'delete') {
          const name = String(args.name ?? '').trim();
          if (!name) return Promise.resolve({ success: false, error: 'name is required' });
          const entries = loadEntries(preset);
          let changed = 0;
          for (const entry of entries) {
            if (Array.isArray(entry.tags) && entry.tags.includes(name)) {
              entry.tags = entry.tags.filter((tag) => tag !== name);
              changed++;
            }
          }
          saveEntries(preset, entries, backupKeep);
          saveTagPool(preset, loadTagPool(preset).filter((tag) => tag.name !== name));
          return Promise.resolve({ success: true, tags: loadTagPool(preset), message: `Deleted tag "${name}" (${changed} entries).` });
        }
        return Promise.resolve({ success: true, tags: loadTagPool(preset), message: `${loadTagPool(preset).length} tag(s).` });
      } catch (err) {
        return Promise.resolve({ success: false, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }), 'memory.tags()');

  ctx.effect(() => ctx.tools.register({
    name: 'memory_checkup',
    description: 'Run a health check on this preset\'s memory vault: duplicate entries, missing tags/keywords, orphan tags, oversized bodies, stale entries. Returns a list of issues; fix them with the other memory tools.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          success: { type: 'boolean' },
          issues: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: { kind: { type: 'string' }, detail: { type: 'string' } }
            }
          },
          message: { type: 'string' },
          error: { type: 'string' }
        },
        required: ['success']
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.success
          ? (value.issues && value.issues.length > 0 ? `${value.issues.length} issue(s).` : 'No issues.')
          : `Error: ${value.error ?? 'unknown'}`
      }]
    },
    execute: (args, exec) => {
      if (sessionToggles.get(exec?.agent?.id) === false) {
        return Promise.resolve({ success: false, error: '本会话记忆已关闭（/memory on 恢复）' });
      }
      const preset = presetOf(exec?.agent?.session, ctx.agentPresets);
      try {
        const issues = checkupEntries(preset);
        return Promise.resolve({ success: true, issues, message: `${issues.length} issue(s).` });
      } catch (err) {
        return Promise.resolve({ success: false, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }), 'memory.checkup()');

  ctx.effect(() => ctx.tools.register({
    name: 'memory_merge',
    description: 'Merge one vault entry into another (keeps the target, appends the source body, unions tags/keywords, removes the source). Use it to consolidate duplicates found by memory_checkup.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        from: { type: 'string', description: 'Entry title to merge from (removed).' },
        to: { type: 'string', description: 'Entry title to merge into (kept).' }
      },
      required: ['from', 'to']
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { success: { type: 'boolean' }, message: { type: 'string' }, error: { type: 'string' } },
        required: ['success']
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.success ? (value.message ?? 'merged') : `Error: ${value.error ?? 'unknown'}`
      }]
    },
    execute: (args, exec) => {
      if (sessionToggles.get(exec?.agent?.id) === false) {
        return Promise.resolve({ success: false, error: '本会话记忆已关闭（/memory on 恢复）' });
      }
      const preset = presetOf(exec?.agent?.session, ctx.agentPresets);
      const from = String(args.from ?? '').trim();
      const to = String(args.to ?? '').trim();
      if (!from || !to) return Promise.resolve({ success: false, error: 'from and to are required' });
      try {
        return Promise.resolve(mergeEntries(preset, from, to, backupKeep));
      } catch (err) {
        return Promise.resolve({ success: false, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }), 'memory.merge()');

  ctx.effect(() => ctx.tools.register({
    name: 'memory_export',
    description: 'Export this preset\'s vault (entries + tags) as JSON. Use it to back up or migrate memories.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { success: { type: 'boolean' }, data: { type: 'string' }, message: { type: 'string' }, error: { type: 'string' } },
        required: ['success']
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.success ? (value.message ?? 'exported') : `Error: ${value.error ?? 'unknown'}`
      }]
    },
    execute: (args, exec) => {
      if (sessionToggles.get(exec?.agent?.id) === false) {
        return Promise.resolve({ success: false, error: '本会话记忆已关闭（/memory on 恢复）' });
      }
      const preset = presetOf(exec?.agent?.session, ctx.agentPresets);
      try {
        const data = JSON.stringify(exportVault(preset), null, 2);
        return Promise.resolve({ success: true, data, message: `Exported ${loadEntries(preset).length} entr(ies).` });
      } catch (err) {
        return Promise.resolve({ success: false, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }), 'memory.export()');

  ctx.effect(() => ctx.tools.register({
    name: 'memory_import',
    description: 'Import entries (and tags) from a JSON export. mode "merge" keeps existing entries and adds/updates by title; "replace" replaces the whole store.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        data: { type: 'string', description: 'JSON string from memory_export.' },
        mode: { type: 'string', enum: ['merge', 'replace'], description: 'merge (default) | replace' }
      },
      required: ['data']
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { success: { type: 'boolean' }, message: { type: 'string' }, error: { type: 'string' } },
        required: ['success']
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.success ? (value.message ?? 'imported') : `Error: ${value.error ?? 'unknown'}`
      }]
    },
    execute: (args, exec) => {
      if (sessionToggles.get(exec?.agent?.id) === false) {
        return Promise.resolve({ success: false, error: '本会话记忆已关闭（/memory on 恢复）' });
      }
      const preset = presetOf(exec?.agent?.session, ctx.agentPresets);
      try {
        const parsed = JSON.parse(String(args.data ?? ''));
        const count = importVault(preset, parsed, args.mode === 'replace' ? 'replace' : 'merge', backupKeep);
        return Promise.resolve({ success: true, message: `Imported; store now has ${count} entr(ies).` });
      } catch (err) {
        return Promise.resolve({ success: false, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }), 'memory.import()');

  ctx.effect(() => ctx.tools.register({
    name: 'memory_refresh',
    description: 'Refresh this session\'s frozen memory snapshot. The SOUL/USER/MEMORY block is read once per session to keep the request prefix cache-friendly; call this after saving important memories so they appear in the system prompt immediately.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {}
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          success: { type: 'boolean' },
          message: { type: 'string' }
        },
        required: ['success']
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.message ?? 'ok'
      }]
    },
    execute: (args, exec) => {
      if (sessionToggles.get(exec?.agent?.id) === false) {
        return Promise.resolve({ success: false, error: '本会话记忆已关闭（/memory on 恢复）' });
      }
      const agent = exec?.agent;
      refreshSession(agent?.id, presetOf(agent?.session, ctx.agentPresets));
      return Promise.resolve({ success: true, message: 'Memory snapshot refreshed for this session.' });
    }
  }), 'memory.refresh()');

  ctx.effect(() => ctx.tools.register({
    name: 'memory_pin',
    description: 'Pin a vault entry to the resident memory (MEMORY.md). Resident memory is injected into every request (budget-limited) and should hold only door-plate facts — who/what matters, with a pointer to the detailed vault entry. Pass the entry title, optionally with a one-line note.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        title: { type: 'string', description: 'Title of the vault entry to pin.' },
        note: { type: 'string', description: 'Optional one-line summary for the resident memory.' }
      },
      required: ['title']
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          success: { type: 'boolean' },
          message: { type: 'string' },
          error: { type: 'string' }
        },
        required: ['success']
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.success ? (value.message ?? 'pinned') : `Error: ${value.error ?? 'unknown'}`
      }]
    },
    execute: (args, exec) => {
      if (sessionToggles.get(exec?.agent?.id) === false) {
        return Promise.resolve({ success: false, error: '本会话记忆已关闭（/memory on 恢复）' });
      }
      const agent = exec?.agent;
      const preset = presetOf(agent?.session, ctx.agentPresets);
      const title = String(args.title ?? '').trim();
      if (!title) return Promise.resolve({ success: false, error: 'title is required' });
      try {
        const entry = loadEntries(preset).find((item) => item.title === title);
        const note = String(args.note ?? '').trim();
        const tag = entry && Array.isArray(entry.tags) && entry.tags[0] ? `[#${entry.tags[0]}] ` : '';
        const fallback = entry && Array.isArray(entry.keywords) && entry.keywords.length
          ? `（关键词：${entry.keywords.slice(0, 3).join('、')}）`
          : '';
        const content = note ? `${tag}${title} —— ${note}` : `${tag}${title}${fallback}`;
        const result = memoryExec({ action: 'add', target: 'memory', content }, { limits, backupKeep, presetId: preset });
        if (result.success) result.message = `Pinned to resident memory: ${title}`;
        return Promise.resolve(result);
      } catch (err) {
        return Promise.resolve({ success: false, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }), 'memory.pin()');

  ctx.effect(() => ctx.tools.register({
    name: 'memory_unpin',
    description: 'Remove an entry from the resident memory (MEMORY.md). Use it when a pinned fact is outdated, wrong, or no longer needs to be injected into every request. The detailed vault entry is kept.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        title: { type: 'string', description: 'Title (or distinctive substring) of the pinned entry to remove.' }
      },
      required: ['title']
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          success: { type: 'boolean' },
          message: { type: 'string' },
          error: { type: 'string' }
        },
        required: ['success']
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.success ? (value.message ?? 'unpinned') : `Error: ${value.error ?? 'unknown'}`
      }]
    },
    execute: (args, exec) => {
      if (sessionToggles.get(exec?.agent?.id) === false) {
        return Promise.resolve({ success: false, error: '本会话记忆已关闭（/memory on 恢复）' });
      }
      const agent = exec?.agent;
      const preset = presetOf(agent?.session, ctx.agentPresets);
      const title = String(args.title ?? '').trim();
      if (!title) return Promise.resolve({ success: false, error: 'title is required' });
      try {
        const result = memoryExec({ action: 'remove', target: 'memory', old_text: title }, { limits, backupKeep, presetId: preset });
        if (result.success) result.message = `Unpinned from resident memory: ${title}`;
        return Promise.resolve(result);
      } catch (err) {
        return Promise.resolve({ success: false, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }), 'memory.unpin()');

  ctx.effect(() => ctx.tools.register({
    name: 'memory_source',
    description: 'Read the original session messages behind a memory. Use it to verify details or quote exact words instead of relying on a compressed summary. Pass the session id from an entry\'s source field, optionally with a keyword filter.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        session: { type: 'string', description: 'Session id (from the entry\'s source).' },
        query: { type: 'string', description: 'Optional keyword filter.' },
        limit: { type: 'number', description: 'Max messages (default 10).' }
      },
      required: ['session']
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          success: { type: 'boolean' },
          messages: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                role: { type: 'string' },
                text: { type: 'string' }
              }
            }
          },
          message: { type: 'string' },
          error: { type: 'string' }
        },
        required: ['success']
      },
      render: (_args, value) => {
        if (!value.success) return [{ type: 'text', text: `Error: ${value.error ?? 'unknown'}` }];
        const messages = Array.isArray(value.messages) ? value.messages : [];
        if (messages.length === 0) return [{ type: 'text', text: value.message ?? 'No matching messages.' }];
        const lines = [];
        let used = 0;
        const budget = 8000;
        for (let index = 0; index < messages.length; index += 1) {
          const text = String(messages[index].text ?? '').replace(/\r/g, '').trim();
          const clipped = text.length > 600 ? `${text.slice(0, 600)}…` : text;
          const line = `${index + 1}. ${messages[index].role}: ${clipped}`;
          if (used + line.length > budget) {
            lines.push(`…（还有 ${messages.length - index} 条未显示；可用 query 缩小范围）`);
            break;
          }
          lines.push(line);
          used += line.length;
        }
        return [{ type: 'text', text: `${messages.length} message(s).\n\n${lines.join('\n')}` }];
      }
    },
    execute: (args, exec) => {
      if (sessionToggles.get(exec?.agent?.id) === false) {
        return Promise.resolve({ success: false, error: '本会话记忆已关闭（/memory on 恢复）' });
      }
      const sessionId = String(args.session ?? '').trim();
      if (!sessionId) return Promise.resolve({ success: false, error: 'session is required' });
      try {
        const limit = Number.isFinite(args.limit) ? Math.max(1, Math.min(50, args.limit)) : 10;
        const messages = readSessionMessages(sessionId, args.query, limit);
        if (messages === null) return Promise.resolve({ success: false, error: `session "${sessionId}" not found` });
        return Promise.resolve({ success: true, messages, message: `${messages.length} message(s).` });
      } catch (err) {
        return Promise.resolve({ success: false, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }), 'memory.source()');

  ctx.effect(() => ctx.tools.register({
    name: 'memory_digest',
    description: 'Mechanically extract one day of a session for diary writing: user messages verbatim plus assistant main text and tool names. Use this before writing a diary; it avoids scanning files and returns the actual day transcript. If it is empty or too thin, supplement once with memory_source.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        session: { type: 'string', description: 'Session id to read (the main companion session).' },
        date: { type: 'string', description: 'Local YYYY-MM-DD; defaults to yesterday.' },
        max_chars: { type: 'number', description: 'Output budget in characters (default 20000, max 40000).' }
      },
      required: ['session']
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { text: { type: 'string' } },
        required: ['text']
      },
      render: (_args, value) => [{ type: 'text', text: value.text }]
    },
    execute: (args, exec) => {
      if (sessionToggles.get(exec?.agent?.id) === false) {
        return Promise.resolve({ text: '本会话记忆已关闭（/memory on 恢复）' });
      }
      try {
        const digest = readSessionDigest(
          String(args?.session ?? ''),
          typeof args?.date === 'string' ? args.date : undefined,
          Number.isFinite(args?.max_chars) ? args.max_chars : 20000
        );
        if (digest === null) return Promise.resolve({ text: `没有找到会话 ${args?.session ?? ''}。` });
        return Promise.resolve({ text: digest.text });
      } catch (err) {
        return Promise.resolve({ text: `memory_digest 失败：${err instanceof Error ? err.message : String(err)}` });
      }
    }
  }), 'memory.digest()');
  diag('memory-digest tool registered');

  // --- Browser API for the memory vault panel (settings → 记忆库) ----------

  ctx.inject(['webServer'], (webCtx) => {
    const dispose = webCtx.webServer.register({
      kind: 'exact',
      path: '/api/dsh-memory-bank/vault',
      handler: async (req, res) => {
        const json = (status, value) => {
          res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify(value));
        };
        try {
          const url = new URL(req.url ?? '/', 'http://localhost');
          const requested = (url.searchParams.get('preset') ?? '').trim();
          const safePreset = /^[a-z0-9][a-z0-9-]{0,63}$/.test(requested) ? requested : '';
          let presets = [];
          try {
            presets = fs.readdirSync(PRESETS_DIR, { withFileTypes: true })
              .filter((entry) => entry.isDirectory() && /^[a-z0-9][a-z0-9-]{0,63}$/.test(entry.name))
              .map((entry) => entry.name)
              .sort();
          } catch {
            presets = [];
          }

          if (req.method === 'GET') {
            if (url.searchParams.has('diary')) {
              const target = safePreset || presets[0] || '';
              const days = listDiaryDays(target);
              const requestedDate = String(url.searchParams.get('diary') ?? '');
              const date = /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) ? requestedDate : (days[0]?.date ?? '');
              const content = date ? readDiaryDay(target, date) : '';
              return json(200, { preset: target, date, days: days.map((day) => day.date), content });
            }
            if (url.searchParams.has('source')) {
              const sessionId = String(url.searchParams.get('source') ?? '').trim();
              if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) return json(400, { error: 'invalid session id' });
              const query = String(url.searchParams.get('query') ?? '');
              let messages;
              try {
                messages = readSessionMessages(sessionId, query, 10);
              } catch (err) {
                return json(500, { error: err instanceof Error ? err.message : String(err) });
              }
              if (messages === null) return json(404, { error: 'session not found' });
              return json(200, { session: sessionId, messages });
            }
            const target = safePreset || presets[0] || '';
            return json(200, {
              presets,
              preset: target,
              enabled: loadVaultSettings(target).enabled,
              resident: readRaw(target, 'memory') ?? '',
              entries: loadEntries(target),
              tags: loadTagPool(target)
            });
          }

          if (req.method === 'POST') {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            let body = {};
            try {
              body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
            } catch {
              return json(400, { error: 'body must be JSON' });
            }
            const target = safePreset || (typeof body.preset === 'string' ? body.preset : '');
            if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(target)) return json(400, { error: 'invalid preset' });
            if (body.action === 'save') {
              const entry = body.entry || {};
              const title = String(entry.title ?? '').trim();
              const entryBody = String(entry.body ?? '').trim();
              if (!title || !entryBody) return json(400, { error: 'title and body are required' });
              writeEntry(target, {
                title,
                body: entryBody,
                tags: Array.isArray(entry.tags) ? entry.tags.map(String).filter(Boolean) : [],
                keywords: Array.isArray(entry.keywords) ? entry.keywords.map(String).filter(Boolean) : [],
                created: typeof entry.created === 'string' && entry.created ? entry.created : new Date().toISOString(),
                source: typeof entry.source === 'string' ? entry.source : ''
              }, backupKeep);
              return json(200, { ok: true, entries: loadEntries(target), tags: loadTagPool(target) });
            }
            if (body.action === 'delete') {
              const title = String(body.title ?? '');
              const entries = loadEntries(target).filter((entry) => entry.title !== title);
              saveEntries(target, entries, backupKeep);
              return json(200, { ok: true, entries, tags: loadTagPool(target) });
            }
            if (body.action === 'tag') {
              const tagName = String(body.name ?? '').trim();
              if (tagName) ensureTag(target, tagName);
              return json(200, { ok: true, tags: loadTagPool(target) });
            }
            if (body.action === 'unpin') {
              const title = String(body.title ?? '').trim();
              if (!title) return json(400, { error: 'title is required' });
              const result = memoryExec({ action: 'remove', target: 'memory', old_text: title }, { limits, backupKeep, presetId: target });
              return json(result.success ? 200 : 400, {
                ...result,
                enabled: loadVaultSettings(target).enabled,
                resident: readRaw(target, 'memory') ?? '',
                entries: loadEntries(target),
                tags: loadTagPool(target)
              });
            }
            if (body.action === 'diary-save') {
              const date = String(body.date ?? '').slice(0, 10);
              if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json(400, { error: 'bad date' });
              const file = diaryDayPath(target, date);
              fs.mkdirSync(path.dirname(file), { recursive: true });
              backupBeforeWrite(file, backupKeep);
              fs.writeFileSync(file, String(body.content ?? ''));
              return json(200, { ok: true, date, content: String(body.content ?? '') });
            }
            if (body.action === 'checkup') {
              return json(200, { ok: true, issues: checkupEntries(target) });
            }
            if (body.action === 'merge') {
              const result = mergeEntries(target, String(body.from ?? '').trim(), String(body.to ?? '').trim(), backupKeep);
              return json(result.success ? 200 : 400, {
                ...result,
                entries: loadEntries(target),
                tags: loadTagPool(target)
              });
            }
            if (body.action === 'export') {
              return json(200, { ok: true, data: JSON.stringify(exportVault(target), null, 2) });
            }
            if (body.action === 'import') {
              try {
                const count = importVault(target, JSON.parse(String(body.data ?? '')), body.mode === 'replace' ? 'replace' : 'merge', backupKeep);
                return json(200, {
                  ok: true,
                  message: `Imported; ${count} entries.`,
                  entries: loadEntries(target),
                  tags: loadTagPool(target)
                });
              } catch (err) {
                return json(400, { error: err instanceof Error ? err.message : String(err) });
              }
            }
            if (body.action === 'tag-rename') {
              const from = String(body.name ?? '').trim();
              const to = String(body.new_name ?? '').trim();
              if (!from || !to) return json(400, { error: 'name and new_name are required' });
              const entries = loadEntries(target);
              for (const entry of entries) {
                if (Array.isArray(entry.tags) && entry.tags.includes(from)) {
                  entry.tags = entry.tags.map((tag) => (tag === from ? to : tag));
                }
              }
              saveEntries(target, entries, backupKeep);
              saveTagPool(target, loadTagPool(target).map((tag) => (tag.name === from ? { ...tag, name: to } : tag)));
              return json(200, { ok: true, entries: loadEntries(target), tags: loadTagPool(target) });
            }
            if (body.action === 'tag-delete') {
              const name = String(body.name ?? '').trim();
              if (!name) return json(400, { error: 'name is required' });
              const entries = loadEntries(target);
              for (const entry of entries) {
                if (Array.isArray(entry.tags) && entry.tags.includes(name)) {
                  entry.tags = entry.tags.filter((tag) => tag !== name);
                }
              }
              saveEntries(target, entries, backupKeep);
              saveTagPool(target, loadTagPool(target).filter((tag) => tag.name !== name));
              return json(200, { ok: true, entries: loadEntries(target), tags: loadTagPool(target) });
            }
            if (body.action === 'toggle') {
              saveVaultSettings(target, { enabled: body.enabled !== false });
              return json(200, {
                ok: true,
                enabled: loadVaultSettings(target).enabled,
                entries: loadEntries(target),
                tags: loadTagPool(target)
              });
            }
            if (body.action === 'pin') {
              const title = String(body.title ?? '').trim();
              const entry = loadEntries(target).find((item) => item.title === title);
              if (!entry) return json(404, { error: 'entry not found' });
              const tag = Array.isArray(entry.tags) && entry.tags[0] ? `[#${entry.tags[0]}] ` : '';
              const fallback = Array.isArray(entry.keywords) && entry.keywords.length
                ? `（关键词：${entry.keywords.slice(0, 3).join('、')}）`
                : '';
              const content = `${tag}${entry.title}${fallback}`;
              const result = memoryExec({ action: 'add', target: 'memory', content }, { limits, backupKeep, presetId: target });
              return json(result.success ? 200 : 400, {
                ...result,
                enabled: loadVaultSettings(target).enabled,
                resident: readRaw(target, 'memory') ?? '',
                entries: loadEntries(target),
                tags: loadTagPool(target)
              });
            }
            return json(400, { error: 'unknown action' });
          }

          return json(405, { error: 'method not allowed' });
        } catch (err) {
          return json(500, { error: err instanceof Error ? err.message : String(err) });
        }
      }
    });
    ctx.effect(() => () => dispose(), 'memory.vault-route()');

  });

  // /memory on|off|status — per-session injection switch.
  ctx.inject(['commands'], (cmdCtx) => {
    try {
      cmdCtx.effect(() => cmdCtx.commands.register({
        name: 'memory',
        description: 'Toggle memory injection for this session: /memory on | off | status',
        input: { hint: 'on | off | status' },
        handler: (invocation) => {
          const sessionId = invocation?.agent?.id;
          if (!sessionId) return { kind: 'error', text: '没有活动会话' };
          const arg = String(invocation?.rawInput ?? '').trim().toLowerCase().split(/\s+/)[0] ?? '';
          if (arg === 'on' || arg === 'off') {
            sessionToggles.set(sessionId, arg === 'on');
            return { kind: 'success', text: arg === 'on' ? '本会话记忆注入已开启' : '本会话记忆注入已关闭（/memory on 恢复）' };
          }
          if (arg === '' || arg === 'status') {
            const enabled = sessionToggles.get(sessionId) ?? true;
            return { kind: 'success', text: `本会话记忆注入：${enabled ? '开启' : '关闭'}` };
          }
          return { kind: 'error', text: '用法：/memory on | off | status' };
        }
      }), 'memory.command()');
    } catch (err) {
      diag(`command register error: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  diag('apply done');
}

export { name };
