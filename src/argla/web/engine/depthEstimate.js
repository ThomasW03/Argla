// Estimation de la profondeur d'une image, dans le navigateur (aucune clé, aucun envoi d'image).
// Modèle : Depth Anything V2 Small (ONNX), via Transformers.js. Le premier appel télécharge le
// modèle depuis Hugging Face (quelques dizaines de Mo), puis il reste en cache du navigateur.

const LIB = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3";
const MODEL = "onnx-community/depth-anything-v2-small";
let estimator = null;

/** Renvoie un PNG en niveaux de gris (clair = proche) de la taille de l'image. */
export async function estimateDepth(imageUrl, onStatus = () => {}) {
  if (!estimator) {
    onStatus("Chargement du modèle de profondeur (première fois : téléchargement)…");
    const { pipeline } = await import(LIB);
    estimator = await pipeline("depth-estimation", MODEL, {
      device: navigator.gpu ? "webgpu" : "wasm",
      progress_callback: (p) => { if (p.status === "progress" && p.total) onStatus(`Téléchargement du modèle… ${Math.round((p.loaded / p.total) * 100)} %`); },
    });
  }
  onStatus("Calcul de la profondeur…");
  const { depth } = await estimator(new URL(imageUrl, location.href).href);
  // depth : RawImage 1 canal ; on l'écrit dans un canvas pour l'envoyer en PNG
  const c = document.createElement("canvas");
  c.width = depth.width;
  c.height = depth.height;
  const g = c.getContext("2d");
  const img = g.createImageData(depth.width, depth.height);
  const ch = depth.channels || 1;
  for (let i = 0; i < depth.width * depth.height; i++) {
    const v = depth.data[i * ch];
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return new Promise((r) => c.toBlob(r, "image/png"));
}
