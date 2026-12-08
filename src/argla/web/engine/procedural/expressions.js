// Expressions du visage des humains réalistes. Une expression est un mélange d'« unités » :
// les curseurs du visage (même nom que dans la page de création, -1..1), la fermeture de chaque
// paupière (blinkL / blinkR, 0..1) et les formes MakeHuman importées (t:<id>, 0..1).
// Chaque expression devient une forme (morph target) du modèle, dosable de 0 à 1, animable
// (page « Poses et animations ») et exportée dans le .glb.

/** Unités disponibles hors curseurs du visage. */
export const EXTRA_UNITS = [
  { key: "blinkL", label: "Fermer la paupière gauche", min: 0, max: 1 },
  { key: "blinkR", label: "Fermer la paupière droite", min: 0, max: 1 },
  { key: "jaw", label: "Ouvrir la bouche", min: 0, max: 1 },
];

/** Expressions prêtes à l'emploi (unités). */
export const EXPRESSIONS = {
  sourire: { label: "Sourire", units: { mouthCorners: 1, mouthWidth: 0.5, cheekbones: 0.4, eyeOpen: -0.3, faceFull: 0.15 } },
  rire: { label: "Rire", units: { mouthCorners: 1, mouthWidth: 0.7, cheekbones: 0.5, eyeOpen: -0.6, jaw: 0.55 } },
  tristesse: { label: "Tristesse", units: { mouthCorners: -1, browAngle: 0.9, eyeOpen: -0.25, mouthWidth: -0.2 } },
  colere: { label: "Colère", units: { browAngle: -1, browHeight: -0.7, eyeOpen: -0.35, mouthWidth: -0.3, mouthCorners: -0.4, noseWidth: 0.3 } },
  surprise: { label: "Surprise", units: { browHeight: 1, eyeOpen: 0.9, mouthWidth: -0.35, jaw: 0.45 } },
  peur: { label: "Peur", units: { browHeight: 0.7, browAngle: 0.6, eyeOpen: 0.8, mouthCorners: -0.5, mouthWidth: 0.3, jaw: 0.2 } },
  degout: { label: "Dégoût", units: { nosePoint: 0.6, mouthCorners: -0.7, browHeight: -0.5, eyeOpen: -0.5, lipUpper: 0.4 } },
  mefiance: { label: "Méfiance", units: { browHeight: -0.4, browAngle: -0.4, blinkL: 0.45, blinkR: 0.15, mouthCorners: -0.2 } },
  determination: { label: "Détermination", units: { browAngle: -0.5, browHeight: -0.3, eyeOpen: -0.15, mouthWidth: -0.2, chinForward: 0.2 } },
  timidite: { label: "Timidité", units: { mouthCorners: 0.35, browAngle: 0.4, eyeOpen: -0.35, mouthWidth: -0.25 } },
  clin: { label: "Clin d'œil", units: { blinkL: 1, mouthCorners: 0.6, cheekbones: 0.3 } },
  yeux_fermes: { label: "Yeux fermés", units: { blinkL: 1, blinkR: 1 } },
  parle_a: { label: "Parole « a »", units: { jaw: 0.5, mouthWidth: 0.1 } },
  parle_o: { label: "Parole « o »", units: { jaw: 0.35, mouthWidth: -0.6 } },
};

/** Nom de forme (morph target) d'une expression : préfixé pour ne pas croiser d'autres formes. */
export const morphName = (key) => `expr_${key}`;
