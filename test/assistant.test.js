'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const { Vault, VaultError } = require('../lib/vault');
const { DesignService } = require('../lib/design/service');
const Board = require('../shared/board');
const {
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
} = require('../lib/assistant');

function createMockDesign({ providers = [], onRun } = {}) {
  return {
    info() {
      return { providers };
    },
    async run(input, options = {}) {
      if (onRun) return onRun(input, options);
      return { text: 'Réponse simulée' };
    },
  };
}

function makeTempVault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opale-assistant-test-'));
  return {
    dir,
    vault: new Vault(dir),
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('listTextProviders ne retient que les fournisseurs configurés avec au moins un modèle texte', () => {
  const design = createMockDesign({
    providers: [
      {
        id: 'unconfigured-text',
        label: 'Non configuré',
        configured: false,
        models: [{ id: 'gpt-5', label: 'GPT-5', modes: ['text'] }],
      },
      {
        id: 'image-only',
        label: 'Images seulement',
        configured: true,
        models: [{ id: 'gpt-image-1', label: 'Image 1', modes: ['image'] }],
      },
      {
        id: 'mixed-configured',
        label: 'Mixte',
        configured: true,
        models: [
          { id: 'img-model', label: 'Img', modes: ['image'] },
          { id: 'text-model', label: 'Text', modes: ['text'] },
        ],
      },
      {
        id: 'ollama',
        label: 'Ollama',
        configured: true,
        models: [{ id: 'llama3.2', label: 'Llama 3.2', modes: ['text'] }],
      },
    ],
  });

  const res = listTextProviders(design);
  assert.equal(res.allProvidersCount, 4);
  assert.deepEqual(
    res.configured.map((p) => p.id),
    ['mixed-configured', 'ollama'],
  );
  assert.deepEqual(
    res.configured[0].models.map((m) => m.id),
    ['text-model'],
  );
});

test('buildPrompt génère un prompt en français pour les 7 actions et borne le contexte à 24 000 caractères', () => {
  const allActions = ['summarize', 'organize', 'tasks', 'explain', 'rewrite', 'project-structure', 'custom'];
  assert.deepEqual(Object.keys(ACTIONS).sort(), [...allActions].sort());

  for (const action of allActions) {
    const out = buildPrompt({
      action,
      prompt: action === 'custom' ? 'Donne 3 exemples' : '',
      context: 'Ceci est le contenu de la note de test.',
    });
    assert.equal(typeof out, 'string');
    assert.ok(out.includes('Ceci est le contenu de la note de test.'), action);
    assert.ok(out.includes('--- CONTEXTE ---'), action);
  }

  assert.match(buildPrompt({ action: 'tasks', context: 'A' }), /- \[ \]/);
  assert.match(buildPrompt({ action: 'project-structure', context: 'A' }), /"stickies"/);

  const huge = 'X'.repeat(40000);
  const bounded = buildPrompt({ action: 'summarize', context: huge });
  assert.ok(bounded.includes('tronqué à 24 000 caractères'));
  assert.ok(bounded.length < MAX_CONTEXT_CHARS + 1000);

  const fromObject = buildPrompt({
    action: 'explain',
    context: { path: 'Cours/Chapitre 1.md', title: 'Chapitre 1', selection: 'Texte sélectionné' },
  });
  assert.ok(fromObject.includes('Cours/Chapitre 1.md'));
  assert.ok(fromObject.includes('Texte sélectionné'));

  assert.throws(() => buildPrompt({ action: 'unknown', context: 'abc' }), VaultError);
  assert.throws(() => buildPrompt({ action: 'custom', prompt: '', context: '' }), VaultError);
});

test('buildPrompt conserve une conversation récente et borne son historique', () => {
  const history = Array.from({ length: MAX_HISTORY_MESSAGES + 3 }, (_, index) => ({
    role: index % 2 ? 'assistant' : 'user',
    text: `Échange ${index + 1}`,
  }));
  history.push({ role: 'system', text: 'ce rôle ne doit pas être repris' });
  const prompt = buildPrompt({ action: 'custom', prompt: 'Continue', history });
  assert.ok(prompt.includes('Échange 5'));
  assert.ok(prompt.includes('Échange 27'));
  assert.ok(!prompt.includes('Échange 1\n'));
  assert.ok(!prompt.includes('ce rôle ne doit pas être repris'));

  const large = buildPrompt({
    action: 'custom',
    prompt: 'Continue',
    history: Array.from({ length: MAX_HISTORY_MESSAGES }, (_, index) => ({
      role: index % 2 ? 'assistant' : 'user',
      text: `${index}:` + 'X'.repeat(8000),
    })),
  });
  assert.ok(large.length < MAX_HISTORY_CHARS + 1200);
  // Trop longue, la conversation perd ses plus vieux échanges, jamais les derniers.
  assert.ok(large.includes(`${MAX_HISTORY_MESSAGES - 1}:XXX`));
  assert.ok(!large.includes('\n0:XXX'));
});

test('runAssistant streame les deltas, gère le modèle par défaut, parse project-structure et supporte AbortController', async () => {
  const streamed = [];
  let capturedInput = null;
  const design = createMockDesign({
    providers: [
      {
        id: 'codex',
        label: 'OpenAI',
        configured: true,
        models: [{ id: 'gpt-5-mini', label: 'GPT-5 Mini', modes: ['text'] }],
      },
    ],
    async onRun(input, { signal, onDelta }) {
      capturedInput = input;
      if (signal?.aborted) {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        throw err;
      }
      onDelta('Bonjour ');
      onDelta('Opale');
      return { text: 'Bonjour Opale' };
    },
  });

  const res = await runAssistant(
    design,
    { action: 'summarize', context: 'Texte source' },
    { onDelta: (d) => streamed.push(d) },
  );
  assert.equal(capturedInput.provider, 'codex');
  assert.equal(capturedInput.model, 'gpt-5-mini');
  assert.equal(capturedInput.kind, 'text');
  assert.deepEqual(streamed, ['Bonjour ', 'Opale']);
  assert.equal(res.text, 'Bonjour Opale');

  const history = await runAssistant(design, {
    action: 'custom',
    prompt: 'Et ensuite ?',
    history: [{ role: 'user', text: 'Première question' }, { role: 'assistant', text: 'Première réponse' }],
  });
  assert.equal(history.text, 'Bonjour Opale');
  assert.match(capturedInput.prompt, /Première réponse/);

  // Annulation via AbortController
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => runAssistant(design, { action: 'summarize', context: 'abc' }, { signal: ac.signal }),
    (err) => err && err.name === 'AbortError',
  );

  // Parsing automatique du plan JSON pour project-structure
  const planDesign = createMockDesign({
    providers: [
      {
        id: 'local',
        label: 'Ollama',
        configured: true,
        models: [{ id: 'qwen2.5', label: 'Qwen 2.5', modes: ['text'] }],
      },
    ],
    async onRun() {
      return {
        text: '```json\n{"folder":"Mon Projet","notes":[{"name":"Intro","content":"# Intro"}],"board":{"name":"Idées","stickies":["A","B"]}}\n```',
      };
    },
  });
  const planRes = await runAssistant(planDesign, { action: 'project-structure', prompt: 'Un projet' });
  assert.equal(planRes.plan.folder, 'Mon Projet');
  assert.equal(planRes.plan.notes.length, 1);

  // Erreur si aucun fournisseur configuré
  const emptyDesign = createMockDesign({ providers: [] });
  await assert.rejects(() => runAssistant(emptyDesign, { action: 'summarize', context: 'x' }), VaultError);
});

test('applyProjectStructure crée dossier, notes .md et moodboard .canvas dans un Vault temporaire', () => {
  const { vault, cleanup } = makeTempVault();
  try {
    const result = applyProjectStructure(vault, {
      folder: 'Projets/Film 3D',
      notes: [
        { name: '01 - Scénario', content: '# Scénario\n\nActe 1.' },
        { name: '02 - Tâches.md', content: '- [ ] Modéliser' },
      ],
      board: {
        name: 'Références',
        stickies: ['Ambiance sombre', 'Palette dorée', 'Caméra grand angle'],
      },
    });

    assert.equal(result.folder, 'Projets/Film 3D');
    assert.deepEqual(result.notes, ['Projets/Film 3D/01 - Scénario.md', 'Projets/Film 3D/02 - Tâches.md']);
    assert.equal(result.board, 'Projets/Film 3D/Références.canvas');

    const note1 = vault.read('Projets/Film 3D/01 - Scénario.md');
    assert.equal(note1.content, '# Scénario\n\nActe 1.');
    const note2 = vault.read('Projets/Film 3D/02 - Tâches.md');
    assert.equal(note2.content, '- [ ] Modéliser');

    const boardRaw = vault.read('Projets/Film 3D/Références.canvas').content;
    const parsed = Board.parse(boardRaw);
    assert.equal(parsed.problem, null);
    assert.equal(parsed.doc.elements.length, 3);
    assert.ok(parsed.doc.elements.every((el) => el.kind === 'sticky'));
    assert.deepEqual(
      parsed.doc.elements.map((el) => el.data.text),
      ['Ambiance sombre', 'Palette dorée', 'Caméra grand angle'],
    );
  } finally {
    cleanup();
  }
});

test('applyProjectStructure rejette les chemins invalides (.. ou .opale ou absolus) sans créer de fichiers', () => {
  const { vault, cleanup } = makeTempVault();
  try {
    const invalidPlans = [
      { folder: '..', notes: [{ name: 'test', content: 'x' }] },
      { folder: 'Projets/../dehors', notes: [{ name: 'test', content: 'x' }] },
      { folder: '.opale', notes: [{ name: 'hack', content: 'x' }] },
      { folder: 'Projet/.opale', notes: [{ name: 'hack', content: 'x' }] },
      { folder: 'ProjetOk', notes: [{ name: '../evade', content: 'x' }] },
      { folder: 'ProjetOk', notes: [{ name: '.opale/secret', content: 'x' }] },
      { folder: 'ProjetOk', notes: [{ name: 'ok', content: 'x' }], board: { name: '../../board', stickies: ['a'] } },
      { folder: 'ProjetOk', notes: [{ name: 'ok', content: 'x' }], board: { name: '.git/board', stickies: ['a'] } },
      { folder: 'C:/Windows', notes: [{ name: 'ok', content: 'x' }] },
    ];

    for (const bad of invalidPlans) {
      assert.throws(() => applyProjectStructure(vault, bad), VaultError);
    }
    assert.equal(vault.files.size, 0);
    assert.equal(vault.folders.size, 0);
  } finally {
    cleanup();
  }
});

test('registerAssistantRoutes branche GET /api/ai/providers, POST /api/ai/run (SSE + annulation) et POST /api/ai/apply-structure', async () => {
  const { vault, cleanup } = makeTempVault();
  try {
    const routes = {};
    const events = [];
    let abortedSeen = false;

    const design = createMockDesign({
      providers: [
        {
          id: 'mistral',
          label: 'Mistral',
          configured: true,
          models: [{ id: 'mistral-large', label: 'Mistral Large', modes: ['text'] }],
        },
      ],
      async onRun(input, { signal, onDelta }) {
        if (input.prompt.includes('ANNULER')) {
          return new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => {
              abortedSeen = true;
              const err = new Error('Aborted');
              err.name = 'AbortError';
              reject(err);
            });
          });
        }
        onDelta('Partie 1 ');
        onDelta('Partie 2');
        return { text: 'Partie 1 Partie 2' };
      },
    });

    registerAssistantRoutes(routes, {
      design,
      needVault: () => vault,
      broadcast: (type, payload) => events.push({ type, payload }),
    });

    assert.equal(typeof routes['GET /api/ai/providers'], 'function');
    assert.equal(typeof routes['POST /api/ai/run'], 'function');
    assert.equal(typeof routes['POST /api/ai/apply-structure'], 'function');

    const providers = routes['GET /api/ai/providers']();
    assert.equal(providers.configured.length, 1);
    assert.equal(providers.configured[0].id, 'mistral');

    const resOk = new EventEmitter();
    resOk.writableEnded = false;
    const runResult = await routes['POST /api/ai/run']({
      req: new EventEmitter(),
      res: resOk,
      json: async () => ({
        runId: 'run-42',
        provider: 'mistral',
        model: 'mistral-large',
        action: 'summarize',
        context: 'Contenu test',
      }),
    });
    assert.equal(runResult.text, 'Partie 1 Partie 2');
    assert.equal(runResult.runId, 'run-42');
    assert.deepEqual(events, [
      { type: 'ai', payload: { runId: 'run-42', delta: 'Partie 1 ' } },
      { type: 'ai', payload: { runId: 'run-42', delta: 'Partie 2' } },
    ]);

    // Annulation lorsque le client ferme la connexion avant fin de réponse
    const resAbort = new EventEmitter();
    resAbort.writableEnded = false;
    const pendingAbort = routes['POST /api/ai/run']({
      req: new EventEmitter(),
      res: resAbort,
      json: async () => ({
        runId: 'run-cancel',
        action: 'custom',
        prompt: 'ANNULER',
      }),
    });
    setTimeout(() => resAbort.emit('close'), 15);
    await assert.rejects(() => pendingAbort, (err) => err && err.name === 'AbortError');
    assert.equal(abortedSeen, true);

    // Création de structure via route
    const applied = await routes['POST /api/ai/apply-structure']({
      json: async () => ({
        folder: 'RouteProjet',
        notes: [{ name: 'Note A', content: 'Contenu A' }],
        board: { name: 'Board A', stickies: ['Sticky 1'] },
      }),
    });
    assert.equal(applied.folder, 'RouteProjet');
    assert.equal(vault.read('RouteProjet/Note A.md').content, 'Contenu A');
    assert.equal(Board.parse(vault.read('RouteProjet/Board A.canvas').content).doc.elements.length, 1);
  } finally {
    cleanup();
  }
});

test('DesignService.run() avec vrai AbortController gère DOMException sans TypeError et masque les secrets si présents', async () => {
  const secretKey = 'sk-test-secret-xyz';
  const service = new DesignService({
    home: os.tmpdir(),
    secrets: {
      load: () => ({ connections: { mistral: { key: secretKey } } }),
      save: () => {},
    },
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      const abortErr = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
      if (init?.signal?.aborted) return abortErr();
      init?.signal?.addEventListener('abort', abortErr, { once: true });
    }),
  });

  const ac = new AbortController();
  setTimeout(() => ac.abort(), 10);
  await assert.rejects(
    () => service.run({ provider: 'mistral', model: 'mistral-large-latest', kind: 'text', prompt: 'Bonjour' }, { signal: ac.signal }),
    (err) => err instanceof DOMException && err.name === 'AbortError',
  );

  // Si un DOMException contient le secret dans .message, il est masqué dans une Error préservant name
  const leakyService = new DesignService({
    home: os.tmpdir(),
    secrets: {
      load: () => ({ connections: { mistral: { key: secretKey } } }),
      save: () => {},
    },
    fetchImpl: async () => {
      throw new DOMException(`Erreur sur ${secretKey}`, 'AbortError');
    },
  });
  await assert.rejects(
    () => leakyService.run({ provider: 'mistral', model: 'mistral-large-latest', kind: 'text', prompt: 'Bonjour' }),
    (err) => err && err.name === 'AbortError' && !err.message.includes(secretKey) && err.message.includes('[identifiant masqué]'),
  );
});

test('parseProjectPlan ignore les blocs non-plan, priorise json et valide les clés; registerAssistantRoutes nettoie onAborted', async () => {
  const mixedText = [
    'Exemple sans rapport :',
    '```text\n{"unrelated": true}\n```',
    'Bloc non-json avec accolades :',
    '```\n{"foo": "bar"}\n```',
    'Voici le plan :',
    '```json\n{"folder":"Architecture","notes":[{"name":"Plan","content":"# Plan"}]}\n```',
  ].join('\n');

  const plan = parseProjectPlan(mixedText);
  assert.equal(plan.folder, 'Architecture');
  assert.equal(plan.notes.length, 1);

  assert.throws(() => parseProjectPlan('```json\n{"foo": "bar"}\n```'), VaultError);

  const routes = {};
  const req = new EventEmitter();
  const res = new EventEmitter();
  res.writableEnded = false;
  registerAssistantRoutes(routes, {
    design: createMockDesign({
      providers: [{ id: 'mistral', label: 'Mistral', configured: true, models: [{ id: 'm1', label: 'M1', modes: ['text'] }] }],
    }),
    needVault: () => null,
  });

  await routes['POST /api/ai/run']({ req, res, json: async () => ({ action: 'summarize', context: 'abc' }) });
  assert.equal(req.listenerCount('aborted'), 0);
  assert.equal(res.listenerCount('close'), 0);
});
