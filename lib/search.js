'use strict';

// Vault & universal search. Query language:
//   word another        both words, anywhere in the item or its name
//   "exact phrase"      the phrase as typed
//   -word               must not appear
//   a OR b              either side
//   /regex/             regular expression
//   file:name  path:folder  tag:#projet  content:word
//   type:note|board|file|shared|miro|figma|gdoc|quick|clip|inbox  (universalSearch)
const fs = require('fs');
const Meta = require('../shared/meta.js');
const Board = require('../shared/board.js');
const Crdt = require('../shared/collab-crdt.js');

const UNIVERSAL_SCOPES = new Set(['all', 'notes', 'boards', 'files', 'shared', 'integrations', 'tools']);
const TYPE_TO_GROUP = {
  note: 'notes',
  board: 'boards',
  file: 'files',
  shared: 'shared',
  miro: 'integrations',
  figma: 'integrations',
  gdoc: 'integrations',
  quick: 'tools',
  clip: 'tools',
  inbox: 'tools',
};
const LIVE_TIMEOUT_MS = 1800;

function tokenizeQuery(query) {
  const tokens = []; const text = String(query || '');
  let i = 0;
  while (i < text.length) {
    if (/\s/.test(text[i])) { i++; continue; }
    let negate = false;
    if (text[i] === '-' && i + 1 < text.length && !/\s/.test(text[i + 1])) { negate = true; i++; }
    let field = '';
    const operator = /^(file|path|tag|content):/i.exec(text.slice(i));
    if (operator) { field = operator[1].toLowerCase(); i += operator[0].length; }
    let value = ''; let kind = 'text';
    if (text[i] === '"') {
      const end = text.indexOf('"', i + 1);
      value = text.slice(i + 1, end < 0 ? text.length : end); i = end < 0 ? text.length : end + 1; kind = 'phrase';
    } else if (text[i] === '/' && text.indexOf('/', i + 1) > i) {
      const end = text.indexOf('/', i + 1);
      value = text.slice(i + 1, end); i = end + 1; kind = 'regex';
    } else {
      const end = text.slice(i).search(/\s/);
      value = end < 0 ? text.slice(i) : text.slice(i, i + end); i += value.length;
    }
    if (!value) continue;
    if (!field && !negate && kind === 'text' && value === 'OR') { tokens.push({ or: true }); continue; }
    tokens.push({ field: field || 'any', kind, value, negate });
  }
  return tokens;
}

function compile(clause) {
  if (clause.kind === 'regex') {
    try { return new RegExp(clause.value, 'giu'); } catch { /* fall through: treat as plain text */ }
  }
  return new RegExp(clause.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
}

function parseQuery(query) {
  const groups = [[]];
  for (const token of tokenizeQuery(query)) {
    if (token.or) { if (groups[groups.length - 1].length) groups.push([]); continue; }
    groups[groups.length - 1].push({ ...token, pattern: compile(token) });
  }
  return groups.filter((group) => group.length);
}

function testPattern(pattern, text) { pattern.lastIndex = 0; return pattern.test(text); }

function matchClause(clause, entry, text) {
  switch (clause.field) {
    case 'file': return testPattern(clause.pattern, Meta.baseName(entry.path));
    case 'path': return testPattern(clause.pattern, entry.path);
    case 'tag': {
      const wanted = clause.value.replace(/^#/, '').toLowerCase();
      return !!(entry.meta && entry.meta.tags.some((tag) => { const lower = tag.toLowerCase(); return lower === wanted || lower.startsWith(wanted + '/'); }));
    }
    case 'content': return testPattern(clause.pattern, text);
    default: return testPattern(clause.pattern, Meta.baseName(entry.path)) || testPattern(clause.pattern, text);
  }
}

function search(vault, query, options = {}) {
  const groups = parseQuery(query);
  if (!groups.length) return { query, results: [], total: 0 };
  const limit = Math.max(1, Math.min(Number(options.limit) || 100, 500));
  const perFile = Math.max(1, Math.min(Number(options.matchesPerFile) || 12, 60));
  const results = [];
  for (const entry of vault.files.values()) {
    if (entry.kind !== 'note') continue;
    const text = vault.texts.get(entry.path) || '';
    const group = groups.find((clauses) => clauses.every((clause) => matchClause(clause, entry, text) !== clause.negate));
    if (!group) continue;
    const patterns = group.filter((clause) => !clause.negate && (clause.field === 'any' || clause.field === 'content')).map((clause) => clause.pattern);
    const matches = []; let count = 0;
    if (patterns.length) {
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const ranges = [];
        for (const pattern of patterns) {
          pattern.lastIndex = 0;
          let match;
          while ((match = pattern.exec(lines[i]))) {
            if (!match[0]) { pattern.lastIndex++; continue; }
            ranges.push([match.index, match.index + match[0].length]);
          }
        }
        if (!ranges.length) continue;
        count += ranges.length;
        if (matches.length < perFile) {
          // Long lines are cut around the first hit so the snippet stays readable.
          const first = ranges[0][0]; const from = Math.max(0, first - 80); const to = Math.min(lines[i].length, first + 220);
          matches.push({ line: i, text: lines[i].slice(from, to), offset: from, ranges: ranges.filter((range) => range[0] >= from && range[1] <= to).map((range) => [range[0] - from, range[1] - from]) });
        }
      }
    }
    const nameHit = group.some((clause) => !clause.negate && clause.field !== 'content' && clause.field !== 'tag' && testPattern(clause.pattern, Meta.stem(entry.path)));
    results.push({ path: entry.path, count, nameHit, mtime: entry.mtime, matches });
  }
  results.sort((a, b) => (Number(b.nameHit) - Number(a.nameHit)) || (b.count - a.count) || (b.mtime - a.mtime));
  return { query, total: results.length, results: results.slice(0, limit) };
}

// ------------------------------------------------------------ board extraction
function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function pushUniqueText(parts, seen, value) {
  if (typeof value !== 'string') return;
  const trimmed = value.trim();
  if (!trimmed || seen.has(trimmed)) return;
  seen.add(trimmed);
  parts.push(trimmed);
}

function collectMindmapText(node, parts, seen, depth = 0) {
  if (!isPlainObject(node) || depth > 40) return;
  pushUniqueText(parts, seen, node.text);
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectMindmapText(child, parts, seen, depth + 1);
  }
}

function extractNodeText(kind, node, data) {
  const parts = [];
  const seen = new Set();
  const push = (value) => pushUniqueText(parts, seen, value);

  switch (kind) {
    case 'sticky':
    case 'text':
    case 'mdcard':
    case 'shape':
    case 'ui':
      push(data.text);
      push(node?.text);
      break;
    case 'frame':
    case 'grid':
      push(data.title);
      push(node?.label);
      push(node?.text);
      break;
    case 'link':
    case 'embed':
      push(data.title);
      push(data.url);
      push(node?.url);
      push(node?.label);
      push(node?.text);
      break;
    case 'comment':
      if (Array.isArray(data.thread)) {
        for (const item of data.thread) {
          if (isPlainObject(item)) push(item.text);
        }
      }
      push(node?.text);
      break;
    case 'card':
      push(data.title);
      push(data.description);
      push(data.assignee);
      if (Array.isArray(data.tags)) for (const tag of data.tags) push(String(tag || ''));
      push(node?.text);
      break;
    case 'code':
      push(data.code);
      if (!parts.length) push(node?.text);
      break;
    case 'mindmap':
      collectMindmapText(data.root, parts, seen, 0);
      if (!parts.length) push(node?.text);
      break;
    case 'table':
      if (Array.isArray(data.rows)) {
        for (const row of data.rows) {
          if (Array.isArray(row)) for (const cell of row) push(String(cell ?? ''));
        }
      }
      if (!parts.length) push(node?.text);
      break;
    case 'kanban':
      push(data.title);
      if (Array.isArray(data.columns)) {
        for (const col of data.columns) {
          if (!isPlainObject(col)) continue;
          push(col.title);
          if (Array.isArray(col.cards)) {
            for (const card of col.cards) {
              if (isPlainObject(card)) push(card.text);
            }
          }
        }
      }
      if (!parts.length) push(node?.text);
      break;
    case 'flipcard':
      push(data.front);
      push(data.back);
      break;
    case 'usercard':
      push(data.name);
      push(data.role);
      push(data.notes);
      break;
    case 'timeline':
      push(data.title);
      if (Array.isArray(data.lanes)) for (const lane of data.lanes) if (isPlainObject(lane)) push(lane.title);
      if (Array.isArray(data.items)) for (const item of data.items) if (isPlainObject(item)) push(item.text);
      break;
    case 'poll':
    case 'activity':
      push(data.question);
      if (Array.isArray(data.options)) for (const opt of data.options) if (isPlainObject(opt)) push(opt.text);
      break;
    case 'wheel':
      if (Array.isArray(data.entries)) for (const entry of data.entries) push(String(entry || ''));
      break;
    case 'scale':
      push(data.left);
      push(data.right);
      break;
    case 'mermaid':
      push(data.source);
      break;
    case 'design':
      push(data.title);
      push(data.text);
      push(data.resultText);
      break;
    case 'connector':
      push(data.label);
      push(node?.label);
      break;
    case 'image':
      push(data.alt);
      push(data.file);
      push(node?.file);
      break;
    case 'note':
    case 'file':
      push(data.file);
      push(node?.file);
      break;
    default:
      push(data.text);
      push(data.title);
      push(node?.text);
      push(node?.label);
      break;
  }

  return parts.join('\n');
}

function extractBoardText(rawJson) {
  let json = rawJson;
  if (typeof json === 'string') {
    const clean = json.replace(/^\uFEFF/, '').trim();
    if (!clean) return [];
    try { json = JSON.parse(clean); } catch { return []; }
  }
  if (!isPlainObject(json)) return [];

  const extracted = [];
  const nodes = Array.isArray(json.nodes) ? json.nodes : [];
  for (const node of nodes) {
    if (!isPlainObject(node)) continue;
    const o = isPlainObject(node.opale) ? node.opale : {};
    const data = isPlainObject(o.data) ? o.data : {};
    let kind = typeof o.kind === 'string' && o.kind ? o.kind : '';
    if (!kind) {
      if (node.type === 'group') kind = 'frame';
      else if (node.type === 'link') kind = 'link';
      else if (node.type === 'file') kind = 'file';
      else kind = 'text';
    }
    const text = extractNodeText(kind, node, data);
    if (text) extracted.push({ elementId: String(node.id || ''), kind, text });
  }

  // Fallback for normalized Board documents ({ elements: [...] }).
  if (!nodes.length && Array.isArray(json.elements)) {
    for (const el of json.elements) {
      if (!isPlainObject(el)) continue;
      const kind = typeof el.kind === 'string' && el.kind ? el.kind : 'text';
      const data = isPlainObject(el.data) ? el.data : {};
      const text = extractNodeText(kind, null, data);
      if (text) extracted.push({ elementId: String(el.id || ''), kind, text });
    }
  }

  return extracted;
}

// ---------------------------------------------------------- universal search
function parseUniversalQuery(query) {
  const text = String(query || '');
  const includedTypes = new Set();
  const excludedTypes = new Set();
  const kept = [];
  let i = 0;

  while (i < text.length) {
    if (/\s/.test(text[i])) { i++; continue; }
    const start = i;
    let negate = false;
    if (text[i] === '-' && i + 1 < text.length && !/\s/.test(text[i + 1])) { negate = true; i++; }
    const op = /^type:/i.exec(text.slice(i));
    if (op) {
      i += op[0].length;
      const end = text.slice(i).search(/\s/);
      const rawVal = end < 0 ? text.slice(i) : text.slice(i, i + end);
      i += rawVal.length;
      for (const part of rawVal.split(',')) {
        const normalized = part.trim().toLowerCase();
        if (!normalized) continue;
        if (negate) excludedTypes.add(normalized);
        else includedTypes.add(normalized);
      }
      continue;
    }
    if (text[i] === '"') {
      const end = text.indexOf('"', i + 1);
      i = end < 0 ? text.length : end + 1;
    } else if (text[i] === '/' && text.indexOf('/', i + 1) > i) {
      const end = text.indexOf('/', i + 1);
      i = end + 1;
    } else {
      const end = text.slice(i).search(/\s/);
      i = end < 0 ? text.length : i + end;
    }
    kept.push(text.slice(start, i));
  }

  return { textQuery: kept.join(' ').trim(), includedTypes, excludedTypes };
}

function matchGenericClause(clause, item) {
  const name = String(item.name || item.title || '');
  const itemPath = String(item.path || '');
  const text = String(item.text || '');
  const tags = Array.isArray(item.tags) ? item.tags : [];
  switch (clause.field) {
    case 'file': return testPattern(clause.pattern, name);
    case 'path': return testPattern(clause.pattern, itemPath);
    case 'tag': {
      const wanted = clause.value.replace(/^#/, '').toLowerCase();
      return tags.some((tag) => { const lower = String(tag).toLowerCase(); return lower === wanted || lower.startsWith(wanted + '/'); });
    }
    case 'content': return testPattern(clause.pattern, text);
    default: return testPattern(clause.pattern, name) || testPattern(clause.pattern, itemPath) || testPattern(clause.pattern, text);
  }
}

function findMatchingGroup(groups, item) {
  if (!groups.length) return [];
  return groups.find((clauses) => clauses.every((clause) => matchGenericClause(clause, item) !== clause.negate)) || null;
}

function snippetFromText(text, matchedGroup, maxLen = 220) {
  const source = String(text || '');
  if (!source) return { snippet: '', ranges: [], count: 0 };
  const patterns = (matchedGroup || []).filter((c) => !c.negate && (c.field === 'any' || c.field === 'content')).map((c) => c.pattern);
  if (!patterns.length) return { snippet: source.slice(0, maxLen), ranges: [], count: 0 };

  const ranges = [];
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    let m;
    while ((m = pattern.exec(source))) {
      if (!m[0]) { pattern.lastIndex++; continue; }
      ranges.push([m.index, m.index + m[0].length]);
      if (ranges.length >= 24) break;
    }
  }
  if (!ranges.length) return { snippet: source.slice(0, maxLen), ranges: [], count: 0 };
  ranges.sort((a, b) => a[0] - b[0]);
  const first = ranges[0][0];
  const from = Math.max(0, first - 60);
  const to = Math.min(source.length, from + maxLen);
  const clipped = ranges.filter((r) => r[0] >= from && r[1] <= to).map((r) => [r[0] - from, r[1] - from]);
  return { snippet: source.slice(from, to), ranges: clipped, count: ranges.length };
}

function readBoardRaw(vault, relPath) {
  if (vault.texts && vault.texts.has(relPath)) return vault.texts.get(relPath);
  if (typeof vault.read === 'function') {
    try { return vault.read(relPath).content; } catch {}
  }
  if (typeof vault.abs === 'function') {
    try { return fs.readFileSync(vault.abs(relPath), 'utf8'); } catch {}
  }
  return '';
}

function typeAllowed(type, scope, includedTypes, excludedTypes) {
  const group = TYPE_TO_GROUP[type];
  if (!group) return false;
  if (scope !== 'all' && group !== scope) return false;
  if (excludedTypes.has(type)) return false;
  if (includedTypes.size > 0 && !includedTypes.has(type)) return false;
  return true;
}

function withTimeout(promise, ms = LIVE_TIMEOUT_MS) {
  let timer = null;
  return Promise.race([
    Promise.resolve().then(() => promise),
    new Promise((resolve) => { timer = setTimeout(() => resolve([]), ms); if (timer.unref) timer.unref(); }),
  ]).catch(() => []).finally(() => { if (timer) clearTimeout(timer); });
}

function escapeDriveQuery(text) {
  return String(text || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function integrationTypeOfPath(relPath) {
  const p = String(relPath || '');
  if (p.startsWith('Imports Miro/')) return 'miro';
  if (p.startsWith('Imports Figma/')) return 'figma';
  if (p.startsWith('Imports Google Docs/')) return 'gdoc';
  return '';
}

function searchLocalIntegrations(vault, groups, parsedTypes, scope, limit) {
  if (!vault || !vault.files) return [];
  const results = [];
  for (const entry of vault.files.values()) {
    const provider = integrationTypeOfPath(entry.path);
    if (!provider) continue;
    if (!typeAllowed(provider, scope, parsedTypes.includedTypes, parsedTypes.excludedTypes)) continue;
    if (provider === 'miro' && Meta.baseName(entry.path) === 'source-miro.json') continue;

    let bodyText = '';
    if (entry.kind === 'note') bodyText = vault.texts.get(entry.path) || '';
    else if (entry.kind === 'board') {
      const elements = extractBoardText(readBoardRaw(vault, entry.path));
      bodyText = elements.map((el) => el.text).join('\n');
    }
    const title = entry.kind === 'note' || entry.kind === 'board' ? Meta.stem(entry.path) : Meta.baseName(entry.path);
    const matched = findMatchingGroup(groups, { name: title, path: entry.path, text: bodyText, tags: entry.meta?.tags });
    if (!matched) continue;
    const snip = bodyText ? snippetFromText(bodyText, matched) : snippetFromText(entry.path, matched);
    results.push({
      type: provider,
      provider,
      source: 'local',
      kind: entry.kind,
      path: entry.path,
      title,
      mtime: entry.mtime || 0,
      snippet: snip.snippet || entry.path,
      ranges: snip.ranges,
    });
  }
  results.sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
  return results.slice(0, limit);
}

async function searchLiveIntegrations(ctx, groups, textQuery, parsedTypes, scope, limit) {
  const tasks = [];

  if (ctx.miroService && typeAllowed('miro', scope, parsedTypes.includedTypes, parsedTypes.excludedTypes)) {
    const connected = !ctx.miroService.account || ctx.miroService.account.connected !== false;
    if (connected && typeof ctx.miroService.boards === 'function') {
      tasks.push(withTimeout((async () => {
        const res = await ctx.miroService.boards();
        const boards = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
        const out = [];
        for (const board of boards) {
          const title = String(board.name || board.title || board.id || 'Tableau Miro');
          const desc = String(board.description || '');
          const matched = findMatchingGroup(groups, { name: title, path: board.viewLink || '', text: desc });
          if (!matched) continue;
          const snip = snippetFromText(desc || title, matched);
          out.push({
            type: 'miro',
            provider: 'miro',
            source: 'live',
            id: String(board.id || ''),
            title,
            url: board.viewLink || (board.id ? `https://miro.com/app/board/${encodeURIComponent(board.id)}/` : ''),
            snippet: snip.snippet || title,
            ranges: snip.ranges,
          });
        }
        return out;
      })(), LIVE_TIMEOUT_MS));
    }
  }

  if (ctx.google && typeAllowed('gdoc', scope, parsedTypes.includedTypes, parsedTypes.excludedTypes)) {
    const connected = ctx.google.connected !== false;
    if (connected) {
      tasks.push(withTimeout((async () => {
        let files = [];
        if (typeof ctx.google.search === 'function') {
          const res = await ctx.google.search(textQuery);
          files = Array.isArray(res?.files) ? res.files : (Array.isArray(res) ? res : []);
        } else if (typeof ctx.google.request === 'function') {
          const term = textQuery.replace(/"/g, '').trim();
          const q = term
            ? `trashed=false and mimeType='application/vnd.google-apps.document' and name contains '${escapeDriveQuery(term)}'`
            : `trashed=false and mimeType='application/vnd.google-apps.document'`;
          const params = new URLSearchParams({ q, fields: 'files(id,name,mimeType,webViewLink,modifiedTime)', pageSize: '25', spaces: 'drive' });
          const resp = await ctx.google.request(`https://www.googleapis.com/drive/v3/files?${params}`);
          const data = resp && typeof resp.json === 'function' ? await resp.json() : resp;
          files = Array.isArray(data?.files) ? data.files : [];
        }
        const out = [];
        for (const f of files) {
          const title = String(f.name || f.title || 'Document Google');
          const matched = findMatchingGroup(groups, { name: title, path: f.webViewLink || '', text: f.description || '' });
          if (!matched) continue;
          const snip = snippetFromText(title, matched);
          out.push({
            type: 'gdoc',
            provider: 'gdoc',
            source: 'live',
            id: String(f.id || ''),
            title,
            url: f.webViewLink || (f.id ? `https://docs.google.com/document/d/${encodeURIComponent(f.id)}/edit` : ''),
            snippet: snip.snippet || title,
            ranges: snip.ranges,
          });
        }
        return out;
      })(), LIVE_TIMEOUT_MS));
    }
  }

  if (ctx.figma && typeAllowed('figma', scope, parsedTypes.includedTypes, parsedTypes.excludedTypes)) {
    const connected = typeof ctx.figma.info === 'function' ? !!ctx.figma.info()?.connected : ctx.figma.connected !== false;
    if (connected) {
      tasks.push(withTimeout((async () => {
        let files = [];
        if (typeof ctx.figma.search === 'function') files = await ctx.figma.search(textQuery);
        else if (typeof ctx.figma.listFiles === 'function') files = await ctx.figma.listFiles();
        else if (typeof ctx.figma.files === 'function') files = await ctx.figma.files();
        if (!Array.isArray(files)) files = Array.isArray(files?.files) ? files.files : [];
        const out = [];
        for (const f of files) {
          const title = String(f.name || f.title || f.key || 'Fichier Figma');
          const matched = findMatchingGroup(groups, { name: title, path: f.url || '', text: f.description || '' });
          if (!matched) continue;
          const snip = snippetFromText(title, matched);
          out.push({
            type: 'figma',
            provider: 'figma',
            source: 'live',
            id: String(f.key || f.id || ''),
            title,
            url: f.url || (f.key ? `https://www.figma.com/file/${encodeURIComponent(f.key)}` : ''),
            snippet: snip.snippet || title,
            ranges: snip.ranges,
          });
        }
        return out;
      })(), LIVE_TIMEOUT_MS));
    }
  }

  if (!tasks.length) return [];
  const chunks = await Promise.all(tasks);
  return chunks.flat().slice(0, limit);
}

async function searchShared(collab, groups, limit) {
  if (!collab) return [];
  const results = [];

  if (typeof collab.search === 'function') {
    try {
      const items = await collab.search(groups);
      for (const item of Array.isArray(items) ? items : []) {
        const matched = findMatchingGroup(groups, { name: item.title || item.name || '', path: item.path || '', text: item.text || '' });
        if (!matched) continue;
        const snip = snippetFromText(item.text || item.title || item.name || '', matched);
        results.push({ type: 'shared', kind: item.kind || 'note', projectId: item.projectId || '', projectName: item.projectName || '', path: item.path || '', title: item.title || item.name || 'Sans titre', snippet: snip.snippet, ranges: snip.ranges });
      }
      return results.slice(0, limit);
    } catch {}
  }

  if (typeof collab.ids === 'function' && typeof collab.runtime === 'function') {
    let ids = [];
    try { ids = collab.ids() || []; } catch { ids = []; }
    for (const pid of ids) {
      try {
        const runtime = collab.runtime(pid);
        if (!runtime) continue;
        if (typeof runtime.load === 'function') runtime.load();
        if (!runtime.replica) continue;
        const projectName = runtime.local?.name || pid;
        const files = Crdt.listFiles(runtime.replica);
        for (const file of files) {
          if (file.kind === 'folder') continue;
          const relPath = `@shared/${pid}/${file.id}.${file.kind === 'board' ? 'canvas' : 'md'}`;
          let bodyText = '';
          let elementId = null;
          if (file.kind === 'note') {
            bodyText = runtime.replica.textOf(Crdt.K.note(file.id)) || '';
          } else if (file.kind === 'board') {
            const doc = Crdt.boardDoc(runtime.replica, file.id);
            const extracted = extractBoardText(doc);
            bodyText = extracted.map((el) => el.text).join('\n');
            const firstMatch = extracted.find((el) => findMatchingGroup(groups, { name: file.name, path: relPath, text: el.text }));
            if (firstMatch) elementId = firstMatch.elementId;
          }
          const matched = findMatchingGroup(groups, { name: file.name, path: relPath, text: `${projectName}\n${bodyText}` });
          if (!matched) continue;
          const snip = snippetFromText(bodyText || file.name, matched);
          results.push({
            type: 'shared',
            kind: file.kind,
            projectId: pid,
            projectName,
            path: relPath,
            title: file.name,
            elementId,
            snippet: snip.snippet || projectName,
            ranges: snip.ranges,
          });
        }
      } catch {}
    }
  }

  if (Array.isArray(collab.items)) {
    for (const item of collab.items) {
      const matched = findMatchingGroup(groups, { name: item.title || item.name || '', path: item.path || '', text: item.text || '' });
      if (!matched) continue;
      const snip = snippetFromText(item.text || item.title || item.name || '', matched);
      results.push({ type: 'shared', kind: item.kind || 'note', projectId: item.projectId || '', projectName: item.projectName || '', path: item.path || '', title: item.title || item.name || 'Sans titre', snippet: snip.snippet, ranges: snip.ranges });
    }
  }

  return results.slice(0, limit);
}

async function resolveList(source, vault) {
  if (!source) return [];
  try {
    if (Array.isArray(source)) return source;
    if (typeof source.list === 'function') {
      const res = await source.list(vault);
      return Array.isArray(res) ? res : (Array.isArray(res?.items) ? res.items : []);
    }
    if (Array.isArray(source.items)) return source.items;
  } catch {}
  return [];
}

async function searchTools(ctx, groups, parsedTypes, scope, limit) {
  const results = [];

  if (ctx.quickAccess && typeAllowed('quick', scope, parsedTypes.includedTypes, parsedTypes.excludedTypes)) {
    const items = await resolveList(ctx.quickAccess, ctx.vault);
    for (const item of items) {
      const title = String(item.label || item.name || item.target || 'Accès rapide');
      const target = String(item.target || '');
      const matched = findMatchingGroup(groups, { name: title, path: target, text: `${item.group || ''} ${item.kind || ''} ${target}` });
      if (!matched) continue;
      const snip = snippetFromText(target || item.group || title, matched);
      results.push({
        type: 'quick',
        tool: 'quickAccess',
        id: String(item.id || ''),
        kind: item.kind || 'file',
        target,
        url: /^https?:\/\//i.test(target) ? target : '',
        title,
        snippet: snip.snippet,
        ranges: snip.ranges,
      });
    }
  }

  if (ctx.clipboard && typeAllowed('clip', scope, parsedTypes.includedTypes, parsedTypes.excludedTypes)) {
    const items = await resolveList(ctx.clipboard, ctx.vault);
    for (const item of items) {
      const kind = item.type || item.kind || 'text';
      const rawText = String(item.text || item.content || item.label || '');
      const preview = String(item.preview || '');
      const searchText = [rawText, preview].filter(Boolean).join(' ');
      const title = (rawText || preview).split(/\r?\n/)[0].slice(0, 80) || 'Presse-papiers';
      const matched = findMatchingGroup(groups, { name: title, path: item.url || '', text: `${kind} ${searchText}` });
      if (!matched) continue;
      const snip = snippetFromText(rawText || preview || title, matched);
      const urlCandidate = String(item.url || (kind === 'link' ? rawText || preview : '')).trim();
      results.push({
        type: 'clip',
        tool: 'clipboard',
        id: String(item.id || ''),
        kind,
        pinned: !!item.pinned,
        title,
        url: kind === 'link' && /^https?:\/\//i.test(urlCandidate) ? urlCandidate : '',
        snippet: snip.snippet,
        ranges: snip.ranges,
      });
    }
  }

  if (ctx.inbox && typeAllowed('inbox', scope, parsedTypes.includedTypes, parsedTypes.excludedTypes)) {
    const items = await resolveList(ctx.inbox, ctx.vault);
    for (const item of items) {
      const title = String(item.title || item.name || item.url || item.path || 'Boîte de réception');
      const body = String(item.text || item.content || item.url || item.path || '');
      const matched = findMatchingGroup(groups, { name: title, path: item.path || item.url || '', text: body });
      if (!matched) continue;
      const snip = snippetFromText(body || title, matched);
      results.push({
        type: 'inbox',
        tool: 'inbox',
        id: String(item.id || ''),
        kind: item.kind || 'note',
        path: item.path || '',
        url: item.url || '',
        title,
        snippet: snip.snippet,
        ranges: snip.ranges,
      });
    }
  }

  return results.slice(0, limit);
}

async function universalSearch(ctx = {}, query = '', options = {}) {
  const scope = UNIVERSAL_SCOPES.has(options.scope) ? options.scope : 'all';
  const limit = Math.max(1, Math.min(Number(options.limit) || 50, 200));
  const emptyGroups = () => ({ notes: [], boards: [], files: [], shared: [], integrations: [], tools: [] });
  const parsedTypes = parseUniversalQuery(query);
  if (options.type) parsedTypes.includedTypes.add(String(options.type).toLowerCase());

  const groups = parseQuery(parsedTypes.textQuery);
  if (!groups.length && !parsedTypes.includedTypes.size) {
    return { query: String(query || ''), total: 0, groups: emptyGroups() };
  }

  const out = emptyGroups();
  const vault = ctx.vault || null;

  // 1. Notes
  if (vault && typeAllowed('note', scope, parsedTypes.includedTypes, parsedTypes.excludedTypes)) {
    if (groups.length) {
      const noteRes = search(vault, parsedTypes.textQuery, { limit, matchesPerFile: options.matchesPerFile || 6 });
      out.notes = noteRes.results.map((r) => ({
        ...r,
        type: 'note',
        title: Meta.stem(r.path),
        snippet: r.matches[0] ? r.matches[0].text : r.path,
        ranges: r.matches[0] ? r.matches[0].ranges : [],
      }));
    } else {
      const allNotes = [...vault.files.values()].filter((e) => e.kind === 'note').sort((a, b) => (b.mtime || 0) - (a.mtime || 0)).slice(0, limit);
      out.notes = allNotes.map((e) => ({ type: 'note', path: e.path, title: Meta.stem(e.path), count: 0, nameHit: false, mtime: e.mtime, matches: [], snippet: e.path, ranges: [] }));
    }
  }

  // 2. Boards (.canvas / .op)
  if (vault && typeAllowed('board', scope, parsedTypes.includedTypes, parsedTypes.excludedTypes)) {
    const boardResults = [];
    for (const entry of vault.files.values()) {
      if (entry.kind !== 'board') continue;
      const title = Meta.stem(entry.path);
      const elements = extractBoardText(readBoardRaw(vault, entry.path));
      const allText = elements.map((el) => el.text).join('\n');
      const matched = findMatchingGroup(groups, { name: title, path: entry.path, text: allText });
      if (!matched) continue;

      const elementMatches = [];
      for (const el of elements) {
        if (!groups.length || findMatchingGroup(groups, { name: title, path: entry.path, text: el.text })) {
          const snip = snippetFromText(el.text, matched);
          if (snip.count > 0 || !groups.length) {
            elementMatches.push({ elementId: el.elementId, kind: el.kind, text: snip.snippet, ranges: snip.ranges });
          }
        }
      }
      const firstHit = elementMatches[0] || null;
      const titleSnip = snippetFromText(title, matched);
      const nameHit = groups.some((clauses) => clauses.some((c) => !c.negate && c.field !== 'content' && testPattern(c.pattern, title)));

      boardResults.push({
        type: 'board',
        path: entry.path,
        title,
        mtime: entry.mtime || 0,
        nameHit,
        elementId: firstHit ? firstHit.elementId : null,
        elementKind: firstHit ? firstHit.kind : null,
        snippet: firstHit ? firstHit.text : (titleSnip.snippet || entry.path),
        ranges: firstHit ? firstHit.ranges : titleSnip.ranges,
        matches: elementMatches.slice(0, 8),
      });
    }
    boardResults.sort((a, b) => (Number(b.nameHit) - Number(a.nameHit)) || (b.matches.length - a.matches.length) || (b.mtime - a.mtime));
    out.boards = boardResults.slice(0, limit);
  }

  // 3. Files (attachments, PDF, images, 3D, etc.)
  if (vault && typeAllowed('file', scope, parsedTypes.includedTypes, parsedTypes.excludedTypes)) {
    const fileResults = [];
    for (const entry of vault.files.values()) {
      if (entry.kind === 'note' || entry.kind === 'board') continue;
      const title = Meta.baseName(entry.path);
      const ext = Meta.extOf(entry.path);
      const matched = findMatchingGroup(groups, { name: title, path: entry.path, text: `${entry.kind} ${ext}` });
      if (!matched) continue;
      const snip = snippetFromText(title, matched);
      fileResults.push({
        type: 'file',
        kind: entry.kind,
        ext,
        path: entry.path,
        title,
        size: entry.size || 0,
        mtime: entry.mtime || 0,
        snippet: snip.ranges.length ? snip.snippet : entry.path,
        ranges: snip.ranges.length ? snip.ranges : snippetFromText(entry.path, matched).ranges,
      });
    }
    fileResults.sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
    out.files = fileResults.slice(0, limit);
  }

  // 4. Shared projects
  if (ctx.collab && typeAllowed('shared', scope, parsedTypes.includedTypes, parsedTypes.excludedTypes)) {
    out.shared = await searchShared(ctx.collab, groups, limit);
  }

  // 5. Integrations (local imports + optional live query)
  const localIntegrations = searchLocalIntegrations(vault, groups, parsedTypes, scope, limit);
  const liveIntegrations = options.live === true
    ? await searchLiveIntegrations(ctx, groups, parsedTypes.textQuery, parsedTypes, scope, limit)
    : [];
  out.integrations = [...localIntegrations, ...liveIntegrations].slice(0, limit);

  // 6. Tools (quickAccess, clipboard, inbox)
  out.tools = await searchTools(ctx, groups, parsedTypes, scope, limit);

  const total = out.notes.length + out.boards.length + out.files.length + out.shared.length + out.integrations.length + out.tools.length;
  return { query: String(query || ''), total, groups: out };
}

module.exports = { search, parseQuery, tokenizeQuery, extractBoardText, universalSearch };
