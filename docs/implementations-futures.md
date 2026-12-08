# Implémentations futures

Idées validées ou repérées pendant le développement, mises de côté pour plus tard.
Chaque entrée dit ce qu'il faudrait faire, pourquoi, et ce qui existe déjà pour s'appuyer dessus.

---

## Peinture fine en haute résolution (textures peintes)

**Besoin.** La peinture actuelle est stockée par sommet (`web/engine/materials/paint.js`) : parfaite
pour les zones, dégradés et salissures, mais trop grossière sur les pièces avec peu de points
(couronne, gemmes, cornes fines) et incapable de motifs fins (liserés, symboles, inscriptions).

**À faire.**
1. **Dépliage automatique (UV atlas)** de chaque partie : un second jeu de coordonnées (`uv1`)
   sans chevauchement, généré à l'ouverture de l'éditeur. Pistes : xatlas compilé en WebAssembly
   (`xatlas-web`), ou côté serveur en Python ; mettre le résultat en cache dans le `.glb`.
2. **Texture de peinture par partie** (ex. 2048×2048) : le pinceau projette le point touché dans
   l'atlas (`hit.uv1`) et dessine dans un canvas ; gestion des coutures (dilatation des bords).
3. **Calques** : peinture couleur, masque de relief, rugosité, émission ; opacité par calque.
4. **Pinceaux** : tampon d'image (pochoirs, motifs), ligne droite, symétrie gauche/droite.
5. **Stockage** : PNG par partie dans `models/<asset>-paint/`, à côté du `.bin` actuel (garder
   la peinture par sommet comme couche « grossière »).

**Point d'appui.** Shader déjà patché (`patchMaterial`) : y ajouter l'échantillonnage de la texture
peinte sur `uv1`.

---

## Humains plus réalistes

**Besoin.** Le générateur d'humains (`web/engine/procedural/human.js`) donne des mannequins
stylisés (formes lisses, visage simplifié) ; le squelette est rigide (pièces articulées, pas de
peau déformée) et les animations sont faites à la main (4 pour l'instant).

**Fait.** Corps paramétrique MakeHuman (CC0) à curseurs, avec skinning
(`web/engine/procedural/realhuman.js`, données préparées par `uv run argla makehuman`).

Curseurs du visage faits (19 curseurs + forme de tête, cibles MakeHuman CC0). Vraies tenues,
chaussures, coiffures en mèches, peaux, yeux, sourcils et cils MakeHuman (pack CC0) ; rendu photo
(diffusion sous la peau, cornée vitrée, studio, occlusion ambiante dans l'atelier).

**Pistes.** Plus de cibles du visage (narines, paupières, coins des yeux, mâchoire, asymétries) ;
expressions (bouche, sourcils) animables ; plus de vêtements (packs CC0 « Shirts 01 »,
« Pants 01 », « Dress 01 », « Shoes 01 ») et superposition libre haut / bas ; cartes de normales
de la peau (pores) et rugosité variable (front, nez plus brillants) ; reflets de cheveux
anisotropes ; occlusion ambiante dans les scènes 3D (elle assombrit aujourd'hui le dôme du décor
et cerne les cartes 2D : à limiter aux modèles) ; squelette standard (Mixamo) pour réutiliser des
bibliothèques d'animations ; plus d'animations (s'asseoir, combattre, sauter) ; lecture des
animations dans l'aperçu 2D. Pour aller au-delà (vrai photoréalisme) : Meshy à partir d'une
image originale ou de la photo d'une personne qui a donné son accord (jamais d'une personne
réelle sans consentement).

## Profondeur du décor : améliorations

- Rebouchage des trous plus intelligent (inpainting par IA plutôt que prolongement vertical).
- Ombres des personnages projetées sur le relief (aujourd'hui sur le sol plat seulement).
- Profondeur aussi pour les décors plus grands que le champ (panoramas).

## Générateur à pièces : suite

- **Pièces importées** : une bibliothèque où l'on ajoute ses propres pièces (planches 3 × 4 en
  niveaux de gris, recolorées par le générateur), comme les générateurs de RPG Maker.
- Plus de pièces (barbes, oreilles pointues, armes en main), d'autres gabarits (adulte élancé,
  enfant), d'autres animations (attaque, saut).

## Animation et mise en scène : suite

- **Courbes d'animation éditables** (graph editor de Blender) : choix douce / linéaire / palier
  par clé (le moteur sait déjà interpoler les trois), poignées de vitesse.
- **Clés sur la lumière et l'atmosphère** (lever de soleil animé, orage qui arrive).
- **Plusieurs plans dans une séquence** : enchaîner les scènes (montage, fondus) et exporter une
  vidéo ou un script Ren'Py complet (labels, `with dissolve`, choix `menu`).
- **Ren'Py : expressions** (un sprite par expression, `show perso sourire`), musiques et sons.
- **Répliques en 3D dans la vidéo** (aujourd'hui en 2D seulement) et sous-titres WebVTT exportés.
- **Caméra libre au clavier** (accessibilité : touches pour orbiter et zoomer en 3D).
- **Détourage au clavier** (accessibilité) : sélection par seuil de couleur sans pointeur.

## Autres pistes

- **Premier vrai essai Meshy** (image → 3D + squelette) quand une clé sera disponible : le code
  est écrit d'après la doc v2 et testé avec un faux serveur, un ajustement est possible.
- **Masques de texture par zone** : deux textures procédurales sur une même partie, mélangées par
  un masque peint (écailles sur le dos, plaques lisses sur le ventre).
- **Sprites depuis la 3D : suite** : tester avec un vrai personnage animé (Meshy), rendu à la
  demande pendant l'édition (sans passer par des fichiers), ombres et contours « dessinés ».
- **Ombres de contact améliorées en 3D** (occlusion ambiante type GTAO) pour mieux ancrer les
  modèles dans le sol : essayé, assombrissait le ciel projeté ; à refaire en excluant le dôme.
- **Autres créatures procédurales** : quadrupède, oiseau, golem, en réutilisant les briques du
  dragon (`variableTube`, `limb`, `hornCurve`).
- **Sculpture** : à faire dans un logiciel dédié (Blender) puis importer en `.glb`, plutôt que de
  la recoder dans l'éditeur.
- **Reprendre la v1** (`archive/v1/`) une fois le moteur stable : texte → graphe de scène avec
  Claude, coffre façon Obsidian, chronologie, projets, puis le sens inverse (scène → texte).
