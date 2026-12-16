'use strict';

const crypto = require('crypto');
const { VaultError, cleanRelative } = require('./vault');
const Meta = require('../shared/meta');
const Board = require('../shared/board');

const MAX_CONTEXT_CHARS = 24000;
const MAX_PROMPT_CHARS = 8000;
const MAX_HISTORY_CHARS = 16000;
const MAX_HISTORY_MESSAGES = 24;
const MAX_PLAN_NOTES = 50;
const MAX_PLAN_STICKIES = 100;

const ACTIONS = Object.freeze({
  summarize: {
    id: 'summarize',
    label: 'Résumer',
    instruction:
      'Résume fidèlement le contenu fourni en points clés clairs, structurés et concis en français (sauf si le texte est rédigé dans une autre langue qui doit être conservée). Mets en avant les idées essentielles sans inventer d’informations.',
  },
  organize: {
    id: 'organize',
    label: 'Structurer',
    instruction:
      'Réorganise et structure le contenu fourni en Markdown propre, clair et hiérarchisé (titres, sous-titres, listes à puces, mise en valeur), sans perdre aucune information importante ni déformer le sens d’origine.',
  },
  tasks: {
    id: 'tasks',
    label: 'Extraire tâches',
    instruction:
      'Extrais toutes les actions concrètes, tâches à effectuer et prochaines étapes présentes dans le contenu fourni sous forme d’une liste de tâches Markdown au format strict `- [ ] ...` (une action claire par ligne). Ne rajoute pas de commentaire superflu.',
  },
  explain: {
    id: 'explain',
    label: 'Expliquer',
    instruction:
      'Explique clairement, simplement et de manière pédagogique le passage ou le contenu fourni. Décompose les notions techniques et donne des repères concrets si utile.',
  },
  rewrite: {
    id: 'rewrite',
    label: 'Réécrire',
    instruction:
      'Réécris et améliore le style, la clarté, l’orthographe et la fluidité du passage fourni tout en conservant exactement le sens, les faits et le ton d’origine. Renvoie uniquement le texte réécrit.',
  },
  'project-structure': {
    id: 'project-structure',
    label: 'Structure projet',
    instruction: [
      'Génère une structure de projet prête à être créée dans un coffre Opale.',
      'Réponds UNIQUEMENT avec un objet JSON strictement valide (sans texte explicatif avant ou après), respectant exactement ce schéma :',
      '{',
      '  "folder": "Nom du dossier",',
      '  "notes": [',
      '    { "name": "01 - Vue d\'ensemble", "content": "# Vue d\'ensemble\\n..." }',
      '  ],',
      '  "board": {',
      '    "name": "Moodboard",',
      '    "stickies": ["Idée clé 1", "Idée clé 2"]',
      '  }',
      '}',
      'Contraintes de nommage : uniquement des noms relatifs simples sans `..`, sans préfixe `.` caché, et sans caractères spéciaux interdits (`< > : " | ? *`).',
    ].join('\n'),
  },
  custom: {
    id: 'custom',
    label: 'Instruction libre',
    instruction:
      'Réponds avec précision et clarté à la demande de l’utilisateur en t’appuyant sur le contexte fourni.',
  },
});

function formatContext(rawContext) {
  let text = '';
  if (typeof rawContext === 'string') {
    text = rawContext;
  } else if (rawContext && typeof rawContext === 'object') {
    const parts = [];
    if (rawContext.path) parts.push(`Chemin : ${String(rawContext.path)}`);
    if (rawContext.title) parts.push(`Titre : ${String(rawContext.title)}`);
    const body = rawContext.selection ?? rawContext.text ?? rawContext.content ?? '';
    if (body) parts.push(String(body));
    text = parts.join('\n\n');
  } else if (rawContext !== undefined && rawContext !== null) {
    text = String(rawContext);
  }
  text = text.replace(/\r\n?/g, '\n');
  if (text.length <= MAX_CONTEXT_CHARS) return { text, truncated: false };
  const notice = '\n\n[… contexte tronqué à 24 000 caractères]';
  return {
    text: text.slice(0, MAX_CONTEXT_CHARS - notice.length) + notice,
    truncated: true,
  };
}

function listTextProviders(design) {
  const info = design && typeof design.info === 'function' ? design.info() : { providers: [] };
  const all = Array.isArray(info?.providers) ? info.providers : [];
  const configured = [];
  for (const provider of all) {
    if (!provider || !provider.configured) continue;
    const textModels = (Array.isArray(provider.models) ? provider.models : []).filter(
      (model) => Array.isArray(model?.modes) && model.modes.includes('text'),
    );
    if (!textModels.length) continue;
    configured.push({
      ...provider,
      models: textModels,
    });
  }
  return { configured, allProvidersCount: all.length };
}

function formatHistory(history) {
  if (!Array.isArray(history)) return [];
  const output = [];
  let total = 0;
  // Newest first: when the budget runs out, the oldest turns are forgotten.
  for (const item of history.slice(-MAX_HISTORY_MESSAGES).reverse()) {
    if (!item || !['user', 'assistant'].includes(item.role)) continue;
    const text = String(item.text ?? item.content ?? '').replace(/\r\n?/g, '\n').trim();
    if (!text) continue;
    const remaining = MAX_HISTORY_CHARS - total;
    if (remaining <= 0) break;
    const bounded = text.slice(0, Math.min(8000, remaining));
    output.unshift({ role: item.role, text: bounded });
    total += bounded.length;
  }
  return output;
}

function buildPrompt({ action = 'custom', prompt = '', context = '', history = [] } = {}) {
  const key = action || 'custom';
  const spec = ACTIONS[key];
  if (!spec) throw new VaultError(`Action IA inconnue : ${String(action)}.`, 400, 'invalid-action');

  const userPrompt = String(prompt == null ? '' : prompt).trim().slice(0, MAX_PROMPT_CHARS);
  const ctx = formatContext(context);
  const prior = formatHistory(history);

  if (key === 'custom' && !userPrompt && !ctx.text.trim()) {
    throw new VaultError('Indiquez une instruction ou fournissez un contexte.', 400, 'empty-prompt');
  }

  const sections = [spec.instruction];
  if (prior.length) {
    sections.push(`--- CONVERSATION PRÉCÉDENTE ---\n${prior.map((item) => `${item.role === 'user' ? 'Utilisateur' : 'Assistant'} :\n${item.text}`).join('\n\n')}\n--- FIN DE LA CONVERSATION ---`);
  }
  if (userPrompt) {
    sections.push(`Message actuel de l’utilisateur :\n${userPrompt}`);
  } else if (key === 'custom') {
    sections.push('Consigne utilisateur :\nAnalyse et réponds de façon utile au contexte ci-dessous.');
  }

  if (ctx.text.trim()) {
    sections.push(`--- CONTEXTE ---\n${ctx.text}\n--- FIN DU CONTEXTE ---`);
  }

  return sections.join('\n\n');
}

function isValidProjectPlan(plan) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return false;
  const hasFolder = typeof plan.folder === 'string' && plan.folder.trim().length > 0;
  const hasNotes = Array.isArray(plan.notes) && plan.notes.length > 0;
  const hasBoard = !!(plan.board && typeof plan.board === 'object' && !Array.isArray(plan.board));
  return hasFolder || hasNotes || hasBoard;
}

function parseProjectPlan(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    if (!isValidProjectPlan(raw)) {
      throw new VaultError('Le plan de structure ne contient aucun élément à créer.', 400, 'empty-plan');
    }
    return raw;
  }
  const text = String(raw == null ? '' : raw).trim();
  if (!text) throw new VaultError('Le plan de structure est vide.', 400, 'invalid-plan');

  const jsonBlocks = [];
  const otherBlocks = [];
  for (const match of text.matchAll(/```([a-z0-9_-]*)\s*([\s\S]*?)```/gi)) {
    const lang = (match[1] || '').toLowerCase();
    const block = (match[2] || '').trim();
    if (!block) continue;
    if (lang === 'json') jsonBlocks.push(block);
    else otherBlocks.push(block);
  }

  const candidates = [text, ...jsonBlocks, ...otherBlocks];
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(text.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (isValidProjectPlan(parsed)) return parsed;
    } catch {}
  }
  throw new VaultError('Le plan généré n’est pas un JSON valide.', 400, 'invalid-plan');
}

function resolveProviderAndModel(design, wantedProvider, wantedModel) {
  const { configured } = listTextProviders(design);
  if (!configured.length) {
    throw new VaultError(
      'Aucun fournisseur IA texte n’est configuré. Ouvrez Paramètres → Opal Design pour en ajouter un.',
      400,
      'no-provider',
    );
  }
  const provider = wantedProvider
    ? configured.find((item) => item.id === wantedProvider)
    : configured[0];
  if (!provider) {
    throw new VaultError(
      `Le fournisseur « ${wantedProvider} » n’est pas configuré ou ne propose aucun modèle texte.`,
      400,
      'provider-unavailable',
    );
  }
  const model = wantedModel
    ? provider.models.find((item) => item.id === wantedModel)
    : provider.models[0];
  if (!model) {
    throw new VaultError(
      `Le modèle « ${wantedModel} » n’est pas disponible en mode texte pour ${provider.label || provider.id}.`,
      400,
      'model-unavailable',
    );
  }
  return { provider, model };
}

async function runAssistant(design, input = {}, { signal, onDelta } = {}) {
  if (signal?.aborted) {
    const err = new Error('Génération annulée.');
    err.name = 'AbortError';
    throw err;
  }

  const action = input.action || 'custom';
  const { provider, model } = resolveProviderAndModel(design, input.provider, input.model);
  const builtPrompt = buildPrompt({
    action,
    prompt: input.prompt,
    context: input.context,
    history: input.history,
  });

  let streamed = false;
  const emitDelta = typeof onDelta === 'function' ? onDelta : () => {};
  const result = await design.run(
    {
      provider: provider.id,
      model: model.id,
      kind: 'text',
      prompt: builtPrompt,
    },
    {
      signal,
      onDelta: (delta) => {
        if (typeof delta === 'string' && delta) {
          streamed = true;
          emitDelta(delta);
        }
      },
    },
  );

  const text = String(result?.text || '');
  if (!streamed && text) {
    emitDelta(text);
  }

  let plan = null;
  if (action === 'project-structure' && text) {
    try {
      plan = parseProjectPlan(text);
    } catch {}
  }

  return {
    text,
    provider: provider.id,
    model: model.id,
    action,
    ...(plan ? { plan } : {}),
  };
}

function validateRelativeFile(rawName, folder, ext) {
  const trimmed = String(rawName == null ? '' : rawName).trim();
  if (!trimmed) throw new VaultError('Un nom de fichier dans le plan est vide.', 400, 'invalid-plan');
  const validatedName = cleanRelative(trimmed);
  const suffix = `.${ext}`;
  const withExt = validatedName.toLowerCase().endsWith(suffix)
    ? validatedName
    : `${validatedName.replace(/\.(md|markdown|canvas|op)$/i, '')}${suffix}`;
  const joined = Meta.joinPath(folder, withExt);
  return cleanRelative(joined);
}

function applyProjectStructure(vault, rawPlan) {
  if (!vault) throw new VaultError('Aucun coffre ouvert.', 409, 'no-vault');
  const plan = parseProjectPlan(rawPlan);

  const rawFolder = plan.folder === undefined || plan.folder === null ? '' : String(plan.folder);
  const folder = cleanRelative(rawFolder, { allowRoot: true });

  const notesInput = Array.isArray(plan.notes) ? plan.notes.slice(0, MAX_PLAN_NOTES) : [];
  const hasBoard = !!(plan.board && typeof plan.board === 'object');
  if (!folder && !notesInput.length && !hasBoard) {
    throw new VaultError('Le plan de structure ne contient aucun élément à créer.', 400, 'empty-plan');
  }

  const seenPaths = new Set();
  const plannedNotes = notesInput.map((item) => {
    if (!item || typeof item !== 'object') {
      throw new VaultError('Chaque note du plan doit être un objet { name, content }.', 400, 'invalid-plan');
    }
    const rel = validateRelativeFile(item.name, folder, 'md');
    const key = rel.toLowerCase();
    if (seenPaths.has(key)) throw new VaultError(`Chemin en double dans le plan : « ${rel} ».`, 400, 'duplicate-path');
    seenPaths.add(key);
    vault.abs(rel);
    if (vault.exists(vault.canonical(rel))) {
      throw new VaultError(`« ${rel} » existe déjà.`, 409, 'exists');
    }
    return { path: rel, content: String(item.content == null ? '' : item.content) };
  });

  let plannedBoard = null;
  if (hasBoard) {
    const boardRel = validateRelativeFile(plan.board.name || 'Moodboard', folder, 'canvas');
    const key = boardRel.toLowerCase();
    if (seenPaths.has(key)) throw new VaultError(`Chemin en double dans le plan : « ${boardRel} ».`, 400, 'duplicate-path');
    seenPaths.add(key);
    vault.abs(boardRel);
    if (vault.exists(vault.canonical(boardRel))) {
      throw new VaultError(`« ${boardRel} » existe déjà.`, 409, 'exists');
    }

    const doc = Board.emptyDoc();
    const stickies = Array.isArray(plan.board.stickies) ? plan.board.stickies.slice(0, MAX_PLAN_STICKIES) : [];
    const colors = Array.isArray(Board.STICKY_COLORS) && Board.STICKY_COLORS.length
      ? Board.STICKY_COLORS
      : ['#fff59d', '#ffd59e', '#ffb3c1', '#c5f0a4', '#a8e6ff', '#d4c2ff'];
    stickies.forEach((text, index) => {
      const col = index % 4;
      const row = Math.floor(index / 4);
      doc.elements.push(
        Board.create('sticky', {
          x: col * 230,
          y: row * 230,
          style: { fill: colors[index % colors.length] },
          data: { text: String(text == null ? '' : text) },
        }),
      );
    });
    plannedBoard = {
      path: boardRel,
      content: Board.serialize(doc),
      stickiesCount: stickies.length,
    };
  }

  let createdFolder = '';
  if (folder) {
    createdFolder = vault.createFolder(folder);
  }

  const createdNotes = [];
  for (const note of plannedNotes) {
    const entry = vault.write(note.path, note.content, { createOnly: true });
    createdNotes.push(entry.path);
  }

  let createdBoard = null;
  if (plannedBoard) {
    const entry = vault.write(plannedBoard.path, plannedBoard.content, { createOnly: true });
    createdBoard = entry.path;
  }

  return {
    folder: createdFolder,
    notes: createdNotes,
    board: createdBoard,
    created: [...createdNotes, ...(createdBoard ? [createdBoard] : [])],
  };
}

function registerAssistantRoutes(routes, { design, needVault, broadcast } = {}) {
  const emit = typeof broadcast === 'function' ? broadcast : () => {};

  routes['GET /api/ai/providers'] = () => listTextProviders(design);

  routes['POST /api/ai/run'] = async (ctx) => {
    const body = await ctx.json();
    const runId = String(body.runId || crypto.randomUUID());
    const controller = new AbortController();
    const onClose = () => {
      if (ctx.res && !ctx.res.writableEnded) controller.abort();
    };
    const onAborted = () => controller.abort();
    ctx.res?.on?.('close', onClose);
    ctx.req?.on?.('aborted', onAborted);

    try {
      const result = await runAssistant(
        design,
        {
          provider: body.provider,
          model: body.model,
          action: body.action || 'custom',
          prompt: body.prompt || '',
          context: body.context ?? '',
          history: body.history,
        },
        {
          signal: controller.signal,
          onDelta: (delta) => emit('ai', { runId, delta }),
        },
      );
      return { ...result, runId };
    } finally {
      ctx.res?.off?.('close', onClose);
      ctx.req?.off?.('aborted', onAborted);
    }
  };

  routes['POST /api/ai/apply-structure'] = async (ctx) => {
    const vault = needVault();
    const body = await ctx.json();
    const plan =
      body && body.plan && typeof body.plan === 'object' && !body.folder && !body.notes && !body.board
        ? body.plan
        : body;
    return applyProjectStructure(vault, plan);
  };
}

module.exports = {
  ACTIONS,
  MAX_CONTEXT_CHARS,
  MAX_HISTORY_CHARS,
  MAX_HISTORY_MESSAGES,
  listTextProviders,
  buildPrompt,
  parseProjectPlan,
  runAssistant,
  applyProjectStructure,
  registerAssistantRoutes,
};
