# Opal Design — maquettes interactives (.op)

Dans un atelier à nœuds personnel, ouvrez le menu sous « Opal Design », puis choisissez « Nouvelle maquette interactive (.op) ». Un nouveau fichier est créé dans le même dossier du coffre. Pour revenir à l'atelier précédent, utilisez le menu de la maquette ou la navigation arrière.

Ajoutez un écran avec le bouton dédié ou l'outil Cadre. Les outils du moodboard permettent ensuite d'ajouter du texte, des formes et des images. Double-cliquez sur le titre d'un cadre pour le renommer. Sélectionnez un élément et choisissez un écran dans « Destination de l’interaction » pour créer un lien au clic. L'aperçu démarre sur le premier écran ; cliquer sur un élément lié ouvre sa destination. Retour et Recommencer permettent de parcourir le prototype.

Les éléments dont le centre est dans le cadre sont affichés dans l'aperçu. Les cadres sont des éléments indépendants : déplacer un cadre ne déplace pas automatiquement son contenu. Les cadres superposés peuvent montrer les mêmes éléments ; évitez leur chevauchement. L'enregistrement automatique, l'annulation et les conflits utilisent le système du moodboard. Le fichier `.op` utilise une représentation JSON Canvas avec métadonnées Opale. Les images restent des pièces jointes du coffre : le fichier `.op` seul ne les embarque pas.

Cette première version ne propose pas la parité avec Figma : pas de hiérarchie de calques dans les cadres, d'auto-layout, de composants, de vecteurs éditables avancés, de transitions, de déclencheurs autres que le clic, ni d'import `.fig`. Les liens se choisissent dans le panneau et ne sont pas dessinés entre les écrans. Les projets partagés `.op` ne sont pas pris en charge. L'aperçu est limité aux éléments déjà rendus par le moodboard et n'exécute pas de widgets ou de code embarqué.

Références fonctionnelles : [frames Figma](https://help.figma.com/hc/en-us/articles/360041539473-Frames-in-Figma-Design), [liaisons de prototype](https://help.figma.com/hc/en-us/articles/360040315773-Connect-your-prototype) et [lecture des prototypes](https://help.figma.com/hc/en-us/articles/360040318013-Play-your-prototypes).
