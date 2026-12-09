# Argla — moteur de scènes

Un moteur graphique qui assemble de belles scènes 2D (puis 3D) à partir de briques :
l'IA fabrique les assets une seule fois (sprites détourés, décors), le moteur fait la
mise en scène, la lumière et le rendu.

## Démarrer

```powershell
uv sync --all-extras
uv run argla demo     # une scène d'exemple, sans clé API
uv run argla serve    # http://127.0.0.1:8765
```

Pour générer de vrais assets : ⚙ → OpenAI ou Gemini, et la clé dans `.env` (voir `.env.example`).

## Les pages

| Page | Contenu |
|---|---|
| `/` **Scènes** | Bibliothèque (personnages, objets, décors), vue 2D/3D, timeline, réglages de la scène ou de l'élément choisi |
| `/creer` **Créer un personnage 3D** | Humain réaliste (MakeHuman), humain stylisé ou dragon : formulaire à gauche, aperçu 3D en direct (vues, cadrage, animations) à droite ; `?asset=<id>` pour modifier |
| `/poses` **Poses et animations** | Animer un personnage 3D os par os (façon mode Pose de Blender) : curseurs ou anneaux de rotation, bassin déplaçable, clés interpolées, miroir et symétrie, reprise d'une image d'une animation existante, expressions du visage animées (pistes de formes `expr_*`), postures prêtes à l'emploi ou de la bibliothèque (import / export JSON) ; enregistré dans le `.glb` et dans `custom_clips` (réappliqué si le personnage est reconstruit). Code : `web/poses.js`, `web/engine/poseClips.js`, `web/engine/postures.js` |
| `/aide` **Aide et accessibilité** | Prise en main, styles, animation, exports, raccourcis, équivalences Blender / Ren'Py, déclaration d'accessibilité |

## Animer et faire parler

- **Timeline** (sous l'image, façon Blender) : curseur de temps, lecture (Espace), durée, boucle,
  clé sur la sélection (K), clé caméra (focale, hauteur, horizon), saut de clé en clé. Une fois
  qu'un élément a des clés, le modifier à un autre instant pose une clé automatiquement.
  Interpolation douce entre les clés (rotation par le plus court chemin) ; « s'oriente dans le
  sens du déplacement » tourne le personnage tout seul. Code : `web/engine/timeline.js`.
- **Mouvement** (marche, course, salut…), instant de départ et vitesse par élément.
- **Répliques** (`scene.lines`) : qui, quand, combien de temps ; boîte de visual novel façon
  Ren'Py ou bulle de BD, effet machine à écrire pendant la lecture. Code : `web/engine/dialogue.js`.
- **Composition** : plans types (large, ensemble, américain, rapproché, plongée, contre-plongée),
  formats (3:2, 16:9, vertical, carré, cinémascope), guides des tiers et cadre sûr.
- **Liste des éléments** (outliner) et panneaux repliables (mémorisés) dans l'inspecteur ;
  « Dupliquer la scène (plan suivant) » pour enchaîner les plans.
- **Vidéo** : 2D (sprites, répliques comprises) ou 3D (modèles animés), suivant la timeline,
  un balayage, un tour ou une caméra fixe.
- **Export Ren'Py** (Exporter → Projet Ren'Py) : `game/script.rpy` + `game/images/` (décor
  sans personnages, un sprite par personnage placé par `Transform`, `define Character`, répliques).

## Personnaliser un personnage

- **Garde-robe** (`web/engine/procedural/wardrobe.js`) : 14 motifs procéduraux (ou une image
  importée), 11 matières physiques (coton, laine, soie, velours, jean, cuir, métal, or, verre…),
  deux couleurs par pièce. **Calques** empilables (`LAYER_TYPES` dans `realhuman.js`) : vestes,
  manteau, cape, écharpe, gants, bottes, plastron, épaulières, chapeaux, lunettes, sac… et
  accessoires `.glb` importés (rigides sous un os, ou liés au squelette par nom d'os).
- **Expressions** (`web/engine/procedural/expressions.js`) : formes `expr_*` rangées dans le
  `.glb`, construites à partir des cibles MakeHuman du visage, des paupières et de la mâchoire
  (procédurales) et des `.target` importées ; expressions personnalisées.
- **Bibliothèque** (`data/library/<type>/`, API `/api/library/{type}`) : motifs, accessoires,
  formes `.target`, expressions, postures, fiches de personnage (JSON).
- **Depuis une image** : pipettes de couleurs ; analyse IA facultative (`POST /api/analyze-character`,
  traits généraux seulement, jamais d'identification).

## Physique et forces

`web/engine/physics.js` : corps dynamiques ou fixes (masse, rebond, frottement, largeur, élan),
gravité, résistance de l'air, vent avec rafales, explosions, poussées, attracteurs / répulseurs,
tourbillons, rafales locales ; collisions entre éléments et avec le sol. « Simuler et poser les
clés » cuit le résultat en clés de timeline (interpolation linéaire, immobilités allégées). Le
vent fait onduler cheveux, capes et écharpes dans le rendu 3D (déformation dans le shader).

## Accessibilité

Visée : EN 301 549 v3.2.1 / WCAG 2.1 AA (détail et limites sur `/aide`). Navigation au clavier
complète avec focus visible et liens d'évitement, titres et régions, noms accessibles sur toutes
les commandes, valeurs des curseurs annoncées, messages d'état annoncés, description textuelle de
la scène, alternatives au glisser-déposer, contrastes ≥ 4,5:1, « réduire les animations » et
contraste élevé respectés. Limites : peinture sur modèle, détourage et caméra libre demandent un
pointeur.

## Le moteur

Une scène est décrite en **mètres** (`web/engine/scene.js`) : caméra (champ, hauteur des
yeux, horizon), lumière (couleur, intensité, direction, hauteur du soleil, ambiante),
atmosphère, objectif (mise au point, flou), post-traitement, et des entités posées au sol
en (x, z) avec une taille réelle. Le même format servira au rendu 3D.

Le rendu 2D (`web/engine/render2d.js`), du fond vers l'avant :

- **Perspective** : une caméra sténopé place et dimensionne chaque entité selon sa
  profondeur ; glisser un personnage vers le bas le rapproche et l'agrandit.
- **Ombres** : ombre de contact + ombre portée (la silhouette projetée au sol selon le soleil).
- **Éclairage des sprites** : teinte de la lumière, modelé directionnel, contre-jour qui
  assombrit la face et allume un liseré, occlusion aux pieds.
- **Atmosphère et objectif** : brume selon la distance, flou de profondeur.
- **Post-traitement** : étalonnage (chaud, froid, cinéma, nuit, rêve, sépia), exposition,
  contraste, saturation, halo, vignettage, grain.
- **Ambiances** : jour, aube, crépuscule, nuit, intérieur, orage.

Le rendu 3D (`web/engine/render3d.js`, three.js) lit le **même fichier de scène** :

- Avec la caméra de la scène, l'image 3D se superpose au 2D ; la **caméra libre** permet de
  tourner autour (clic-glisser, molette, clic droit pour se déplacer).
- Le décor est projeté depuis la caméra d'origine sur le sol et sur un dôme ; hors de l'image,
  un ciel en dégradé et un sol tirés de ses couleurs prennent le relais.
- Personnages et objets : **modèle 3D `.glb`** si l'asset en a un (bouton « Importer un modèle
  3D »), sinon une carte debout tournée vers la caméra. Les ombres gardent la silhouette entière
  quelle que soit la direction du soleil.
- **Génération du modèle 3D** depuis le sprite (bouton « Générer le modèle 3D ») :
  - *Découpe papier* (local, gratuit) : le sprite sur une plaque, pour tester ;
  - *Meshy* (`MESHY_API_KEY`, ⚙) : image → 3D en A-pose, puis squelette avec animations de
    marche et de course. Dure quelques minutes, en arrière-plan, avec la progression affichée.
- **Poses** : pour un personnage animé, choisir l'animation et l'instant fige une pose dans
  la scène ; « Lire les animations » les joue dans l'aperçu.
- **Créatures procédurales** (page « Créer un personnage 3D » → Dragon) : le moteur construit lui-même un
  modèle 3D original (pour l'instant un dragon oriental en armure : couleurs, taille, socle de
  figurine), l'exporte en `.glb` et en tire un sprite pour la 2D. Aperçu isolé :
  `/static/atelier.html` (`?az=…` angle, `&base=1` socle). Code : `web/engine/procedural/`.
- **Matériaux et textures** (bouton « Matériaux et textures… » d'un asset qui a un modèle) :
  le modèle est découpé en parties (ses matériaux) ; pour chacune : couleur, rugosité, métal,
  luminosité, et une texture procédurale raccordable (écailles, gravures, métal martelé, pierre,
  cuir, stries, mèches, tissu) avec taille, relief et salissure des creux. Clic sur le modèle =
  choisir la partie. Les réglages sont stockés dans l'asset et appliqués au chargement : le
  `.glb` d'origine n'est jamais modifié. Le sprite 2D est re-rendu à l'enregistrement.
  Code : `web/engine/materials/`.
- **Peinture sur le modèle** (onglet « Peinture » de l'éditeur de matériaux) : pinceaux
  Peindre, Gommer, Lisser le relief, Remettre le relief ; couleur, taille, force, dureté du bord,
  peinture limitée à une partie, annuler (Ctrl+Z). La peinture est stockée par sommet
  (`models/<asset>-paint.bin`) : elle marche sur n'importe quel modèle, et sa finesse dépend
  du nombre de points du modèle (zones, dégradés, salissures plutôt que détails fins).
- **Sprites depuis la 3D** (« Sprites depuis la 3D… » d'un asset qui a un modèle) : le modèle
  (matériaux, peinture, animations compris) est rendu sous 1, 3, 4 ou 8 angles, à hauteur du
  personnage, légèrement au-dessus ou en plongée, et, s'il est animé, en plusieurs images par
  animation ; aperçu avant ajout, même échelle pour toutes les vues. En 2D, avec « angle et pose
  automatiques », la rotation de l'entité choisit la vue et l'animation choisit l'image.
  **Styles** : Rendu 3D, **Réaliste** (matériaux physiques — peau, tissu, cheveux —, éclairage
  studio 3 points, ombres douces ; option « Finition IA photoréaliste » : chaque vue est repeinte
  par le générateur d'images de ⚙ en gardant la pose, la première vue servant de référence aux
  suivantes), **Anime** (aplats en 2 à 4 tons, contour et traits intérieurs tirés
  de la profondeur et des normales) ou **Pixel art** (rendu en 32 à 128 px de haut, palette de
  8 à 32 couleurs, contour d'un pixel, agrandi sans flou). En 2D, ces sprites ne reçoivent que la
  teinte de la lumière (pas de dégradés) et le pixel art reste net ; l'inspecteur choisit le style
  quand plusieurs séries existent. Code : `web/engine/spriteBake.js`, `web/engine/styles.js`.
- **Personnage à pièces** (« + Personnage à pièces (pixel, façon RPG Maker) ») : pièces originales
  dessinées en code et empilées — 6 coiffures, 5 hauts, 3 bas, 3 chaussures, 4 couvre-chefs,
  4 accessoires — et 7 couleurs (peau, cheveux, yeux, haut, bas, chaussures, accessoire) avec
  nuanciers ; bouton Aléatoire ; aperçu de la marche dans les 4 directions. Crée une planche 3 × 4
  (téléchargeable) importée comme 20 sprites pixel (repos + marche). « Modifier (générateur à
  pièces) » rouvre le personnage avec ses réglages. Code : `web/engine/charGen.js`.
- **Importer une planche de sprites** (« Importer une planche de sprites… ») : grille d'images,
  une ligne par direction, une colonne par image. Préréglages RPG Maker MV/MZ (un personnage 3 × 4,
  ou planche de 8 personnages), LPC marche (9 × 4), grille libre ; choix du personnage, direction
  de chaque ligne, ordre des images (ex. 1,2,1,0), image de repos, images par seconde, type (pixel
  net, dessin en aplats, rendu éclairé), agrandissement, fond par couleur du coin. Toutes les
  images sont recadrées avec la même boîte (pas de saut d'échelle). En 2D : rotation = direction,
  instant = image. Code : `web/engine/sheetImport.js`.
- **Importer une image comme sprite** (« Importer une image… » dans la fiche d'un personnage ou
  d'un objet) : éditeur de détourage avec fond uni automatique (tolérance), baguette magique
  (Maj : remettre), gomme et restaurer au pinceau, lasso, ligne des pieds, bord adouci, annuler,
  fonds d'aperçu ; bouton « Détourage IA » optionnel (MODNet dans le navigateur, retouchable).
  Code : `web/engine/spriteEditor.js`.
- **Profondeur du décor** (bouton « Calculer la profondeur » d'un décor) : une IA d'estimation
  de profondeur (Depth Anything V2, exécutée dans le navigateur via Transformers.js, sans clé)
  produit une carte recalée sur le sol de la scène (`web/engine/depth.js`). En 3D, le décor devient
  un relief : parallaxe quand la caméra bouge, entités cachées derrière les rochers, trous derrière
  les objets rebouchés avec le sol qui continue. En 2D, les entités placées derrière un relief sont
  masquées. Case « Relief » dans les réglages de la scène.
- **Humains génériques** (page « Créer un personnage 3D » → Humain stylisé) : personnages fictifs réglables
  (taille, morphologie, corpulence, teint, coiffure, tenue, couleurs). Style mannequin articulé,
  pas photoréaliste. **Squelette** (bassin, buste, tête, bras, avant-bras, mains, cuisses, jambes,
  pieds) et **4 animations** livrées dans le `.glb` : Attente, Marche, Course, Salut — utilisables
  en 3D (pose figée ou lecture) et pour les séries de sprites animés dans les trois styles.
  « Modifier dans l'atelier de création 3D » rouvre ses réglages ; « Reconstruire le modèle procédural » le met à jour avec la version actuelle du générateur.
- **Humain réaliste à curseurs** (page « Créer un personnage 3D » → Humain réaliste) : corps de
  référence MakeHuman (licence CC0) déformé par des curseurs — taille, genre, âge, musculature,
  corpulence, origines — et **visage** (forme et largeur de la tête, joues, pommettes, yeux,
  sourcils, nez, bouche, lèvres, menton, oreilles) — avec peau déformée par le squelette
  (skinning) et rendu « photo » : **peau texturée** (20 peaux selon âge, genre et origine ; ou
  teintée, ou unie), diffusion sous la peau, **yeux** à iris texturé et cornée vitrée, **sourcils**
  (12) et **cils** texturés, **vraies coiffures** en mèches (courts, bob, longs, queue de cheval,
  tresse, afro, rasés ; couleur exacte quelle que soit la texture d'origine) et tenue : soit une
  tenue simple colorable (haut + pantalon, haut + jupe, robe), soit une **vraie tenue MakeHuman**
  texturée (12 tenues : décontractées, élégantes, sport, travail ; teinte réglable ; logos
  MakeHuman retirés) et **6 paires de chaussures** (rentrées sous l'ourlet du pantalon), ajustées
  à la morphologie et déformées par le squelette. Les personnages sont toujours habillés : la
  peau sous les vêtements n'est pas dessinée et le tissu est lissé. L'atelier
  (`/static/atelier.html?kind=realiste`) les montre en studio photo : lumière principale douce,
  contre-jour, occlusion ambiante, courbe neutre, grain léger (`?photo=0` pour l'éclairage
  simple, `?exposure=0.8` pour l'exposition). Même squelette et mêmes 4 animations que les
  humains génériques. À préparer une fois (dans `data/vendor/makehuman/` : ~12 Mo depuis le
  dépôt MakeHuman, plus ~155 Mo lus dans le pack « system assets » CC0 pour vêtements,
  coiffures, peaux, yeux, sourcils et cils, textures réduites, ~110 Mo sur le disque) :

  ```powershell
  uv run argla makehuman
  ```
- **Relief automatique des cartes** : la silhouette du sprite est « gonflée » en carte de
  normales, donc une carte plate s'éclaire comme un volume (bords arrondis, côté à l'ombre).
- **Vidéo** (bouton « Vidéo… ») : timeline, balayage lent, tour complet ou caméra fixe,
  animations jouées, WebM 1280 px.
- Ombres douces, lumière ambiante, brume, flou de profondeur, halo, même étalonnage que le 2D.
- three.js se charge depuis Internet ; le mode 2D marche hors ligne.

Sorties : **Rendu PNG** (pleine résolution, calculé dans le navigateur), **Passe IA**
(l'IA repeint le rendu en gardant la mise en place), **Vidéo** WebM, **Exporter** → paquet
Argla `.zip` (`scene.json` + assets + images) ou projet **Ren'Py**.

## Structure

| Fichier | Rôle |
|---|---|
| `src/argla/web/engine/scene.js` | Format de scène, caméra, ambiances |
| `src/argla/web/engine/render2d.js` | Rendu 2D |
| `src/argla/web/engine/render3d.js` | Rendu 3D (three.js) |
| `src/argla/web/app.js` | Éditeur de scènes (bibliothèque, viewport, timeline, inspecteur) |
| `src/argla/web/creer.js` | Page de création de personnages 3D |
| `src/argla/web/engine/timeline.js` | Images clés, interpolation, temps de la scène |
| `src/argla/web/engine/dialogue.js` | Boîte de dialogue et bulles |
| `src/argla/web/engine/physics.js` | Physique et forces, cuisson en clés |
| `src/argla/web/engine/postures.js` | Postures prêtes à l'emploi |
| `src/argla/web/engine/poseClips.js` | Animations faites à la main (os + expressions) |
| `src/argla/web/creerExtras.js` | Calques, expressions, imports, fiches, personnage depuis une image |
| `src/argla/web/aide.html` | Aide, raccourcis, déclaration d'accessibilité |
| `src/argla/imagegen.py` | Sprites détourés, décors, passe IA |
| `src/argla/model3d.py` | Modèles 3D : Meshy (image → 3D, squelette), découpe papier |
| `src/argla/web/engine/procedural/` | Modèles procéduraux : humains, humain réaliste (MakeHuman), dragon |
| `src/argla/makehuman.py` | Téléchargement et préparation du corps MakeHuman (CC0) |
| `src/argla/store.py` | Assets et scènes (JSON + images dans `data/`) |
| `src/argla/server.py` | API, pages, export Ren'Py |
| `archive/v1/` | Ancienne version (texte → graphe façon Obsidian), mise de côté |
| `docs/implementations-futures.md` | Idées et chantiers mis de côté (peinture fine, Meshy, profondeur du décor…) |
