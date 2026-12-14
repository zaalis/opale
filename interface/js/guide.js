// Opale — Quick interactive guide modal explaining all core & advanced features.
import { app, bus, h, icon, openModal } from './core.js';
import { ensureWorkspaceStyles, uiIcon } from './widgets/registry.js';

const GUIDE_SECTIONS = [
  {
    icon: 'template',
    title: 'Fenêtre de référence flottante',
    hint: 'Ctrl+Alt+T pour déverrouiller',
    text: 'Ouvrez un moodboard dans une fenêtre sans bordure, toujours au-dessus de vos logiciels 3D ou de design. Réglez son opacité (Ctrl+Molette), passez en niveaux de gris (G), inversez l’image (H/V) ou activez le mode traversant pour dessiner par-dessus.',
    actionLabel: 'Ouvrir le moodboard actif',
    run: () => {
      const view = app.workspace?.activeView;
      if (view?.type === 'board' && view.path) return app.workspace.openPureRef(view.path);
      const board = app.workspace?.tabs?.find((tab) => tab.view?.type === 'board' && tab.view.path)?.view;
      if (board?.path) return app.workspace.openPureRef(board.path);
      app.explorer?.setTab?.('files');
      app.layout?.show?.('left', 'files');
      app.commands?.run?.('board:new');
    },
  },
  {
    icon: 'pencil',
    title: 'Notes flottantes',
    hint: 'Ctrl+Alt+N',
    text: 'Créez des post-its bureau en 6 couleurs synchronisés en temps réel avec de vraies notes Markdown du coffre. Épinglez-les au-dessus de vos fenêtres et cochez vos tâches directement.',
    actionLabel: 'Créer une note flottante',
    run: () => {
      if (app.createFloatingNote) app.createFloatingNote();
      else import('./floating-note.js').then((m) => m.createFloatingNote?.()).catch(() => app.commands?.run?.('note:new'));
    },
  },
  {
    icon: 'split-right',
    title: 'Multi-vues & Volets scindés',
    hint: 'Glisser sur les bords',
    text: 'Scindez l’espace horizontalement ou verticalement pour travailler sur plusieurs notes, un moodboard et une page web côte à côte. Glissez un onglet vers un bord d’un volet pour créer une nouvelle vue.',
    actionLabel: 'Scinder à droite',
    run: () => app.workspace?.splitActive?.('row'),
  },
  {
    icon: 'command',
    title: 'Palette universelle',
    hint: 'Ctrl+K',
    text: 'Un seul raccourci pour tout lancer : tapez un nom de note, ou utilisez les préfixes > (commandes), # (étiquettes), / (workspaces), ! (accès rapide) et : (Assistant IA).',
    actionLabel: 'Ouvrir Ctrl+K',
    run: () => (app.commands?.openUniversal ? app.commands.openUniversal() : app.commands?.run?.('palette:open')),
  },
  {
    icon: 'dashboard',
    title: 'Workspaces personnalisables',
    hint: 'Menu Workspaces',
    text: 'Passez en un clic d’un espace Création 3D à Développement, Études ou Défaut. Chaque workspace sauvegarde ses volets scindés, panneaux latéraux et widgets.',
    actionLabel: 'Nouvel onglet Tableau de bord',
    run: () => app.workspace?.openDashboard?.({ newTab: true }),
  },
  {
    icon: 'inbox',
    title: 'Drop Zone & Accès rapide',
    hint: 'Ctrl+Alt+D',
    text: 'Glissez des images, fichiers 3D (.blend, .fbx, .glb), PDF ou URLs dans la Boîte de réception pour les trier plus tard, et épinglez vos dossiers, logiciels et sites favoris dans Accès rapide.',
    actionLabel: 'Ouvrir Drop Zone',
    run: () => app.workspace?.openWidget?.('inbox', {}, { newTab: true }),
  },
  {
    icon: 'clipboard',
    title: 'Presse-papiers intelligent',
    hint: 'Historique auto',
    text: 'Retrouvez automatiquement vos derniers textes, liens, extraits de code, couleurs et images copiés, classés par type et prêts à être collés dans vos notes ou moodboards.',
    actionLabel: 'Ouvrir Presse-papiers',
    run: () => {
      if (app.clipboard?.openModal) app.clipboard.openModal();
      else import('./clipboard.js').then((m) => m.clipboardUi?.openModal?.()).catch(() => {});
    },
  },
  {
    icon: 'pipette',
    title: 'Pipette écran & Palettes',
    hint: 'Ctrl+Alt+C',
    text: 'Capturez n’importe quelle couleur sur votre écran, vérifiez son contraste WCAG et exportez vos palettes en CSS, Tailwind, JSON, GPL (Blender/GIMP/Krita) ou ASE (Adobe).',
    actionLabel: 'Ouvrir Pipette',
    run: () => {
      if (app.colorPicker?.open) app.colorPicker.open();
      else app.workspace?.openWidget?.('palette', {}, { newTab: true });
    },
  },
  {
    icon: 'refresh',
    title: 'Historique & Restauration',
    hint: 'Clic droit sur onglet',
    text: 'Opale compresse des instantanés de vos notes et moodboards. Comparez deux versions avec un diff visuel ligne par ligne et restaurez n’importe quel état ou élément supprimé.',
    actionLabel: 'Voir l’historique actif',
    run: () => {
      const path = app.workspace?.activeView?.path;
      if (path && app.history?.openFor) app.history.openFor(path);
      else if (path) import('./history.js').then((m) => m.historyUi?.openFor?.(path)).catch(() => {});
    },
  },
  {
    icon: 'sparkles',
    title: 'Assistant IA Contextuel',
    hint: 'Préfixe : dans Ctrl+K',
    text: 'Résumez, réorganisez, extrayez des tâches ou générez toute une structure de projet (dossier + notes + moodboard) directement à partir de vos modèles locaux ou configurés dans Opal Design.',
    actionLabel: 'Ouvrir Assistant IA',
    run: () => {
      if (app.assistant?.open) app.assistant.open();
      else import('./assistant.js').then((m) => m.assistantUi?.open?.()).catch(() => {});
    },
  },
];

export function openQuickGuide() {
  ensureWorkspaceStyles();
  let modal;
  const cards = GUIDE_SECTIONS.map((sec) =>
    h('div.guide-card',
      h('div.guide-card-head',
        h('span.guide-card-icon', { html: uiIcon(sec.icon, 18) }),
        h('div.guide-card-titles',
          h('strong', sec.title),
          sec.hint ? h('kbd', sec.hint) : null)),
      h('p.guide-card-text', sec.text),
      sec.actionLabel ? h('button.btn.small.guide-card-btn', {
        type: 'button',
        onClick: () => { modal.close(); sec.run(); },
      }, sec.actionLabel) : null)
  );

  const tipsPref = localStorage.getItem('opale.showQuickTips') !== 'false' && app.settings?.showQuickTips !== false;
  const tipsCheckbox = h('input', {
    type: 'checkbox',
    checked: tipsPref,
    onChange: () => {
      const val = tipsCheckbox.checked;
      localStorage.setItem('opale.showQuickTips', String(val));
      app.settings.showQuickTips = val;
      bus.emit('quick-tips-changed', val);
    },
  });

  const body = h('div.guide-wrap',
    h('p.guide-intro', 'Découvrez les outils intégrés d’Opale pour prendre des notes, organiser vos références visuelles et travailler plus vite sans quitter votre coffre.'),
    h('div.guide-grid', ...cards),
    h('label.guide-tips-toggle', tipsCheckbox, h('span', 'Afficher le bandeau « Bien démarrer » sur le tableau de bord')));

  modal = openModal({
    title: 'Guide rapide d’Opale',
    className: 'modal-guide',
    body,
    footer: [
      h('button.btn.primary', { type: 'button', onClick: () => modal.close() }, 'Compris'),
    ],
  });
  return modal;
}
