// What each field of the Playground means, with an example. No React here.
// A published manifest never changes: these words live in the console, and what a manifest says comes first.
import type { Schema } from './form-schema.ts';

export type Help = { label: string; help: string; example?: string };

const PARAMETERS: Record<string, Help> = {
  prompt: {
    label: 'Description voulue', help: 'Ce que l’image ou la vidéo doit montrer. Les modèles comprennent souvent mieux l’anglais.',
    example: 'a family sorting coins at a kitchen table, soft morning light, flat illustration',
  },
  negativePrompt: { label: 'À éviter', help: 'Ce que le résultat ne doit pas contenir.', example: 'blurry, text, watermark' },
  seed: {
    label: 'Graine', help: 'Point de départ du hasard : la même graine avec les mêmes réglages redonne un résultat proche.',
    example: '7',
  },
  steps: { label: 'Nombre d’étapes', help: 'Passes de calcul : plus il y en a, plus c’est long, pas toujours meilleur.' },
  guidance: {
    label: 'Fidélité à la description', help: 'Plus la valeur est haute, plus le modèle suit la description, au risque de durcir le rendu.',
  },
  strength: {
    label: 'Force de la transformation', help: 'Près de 0, l’image de départ est conservée ; près de 1, elle est presque refaite.',
    example: '0.6',
  },
  width: { label: 'Largeur', help: 'Largeur du résultat, en pixels.' },
  height: { label: 'Hauteur', help: 'Hauteur du résultat, en pixels.' },
  frames: {
    label: 'Longueur de la vidéo (images)', help: 'À 24 images par seconde : divisez par 24 pour obtenir la durée.',
  },
  multiplier: { label: 'Multiplicateur d’images', help: 'Chaque image en donne ce nombre : la vidéo est plus fluide, à durée égale.', example: '2' },
  scaleBy: {
    label: 'Réduction après agrandissement', help: 'Le modèle agrandit quatre fois, puis ce facteur réduit : 0.5 donne une vidéo deux fois plus grande.',
    example: '0.5',
  },
  text: { label: 'Texte à lire', help: 'La phrase ou le paragraphe qui sera prononcé, en français.', example: 'Ce mois-ci, le budget des courses est respecté.' },
  voiceProfileId: {
    label: 'Profil de voix', help: 'Identifiant d’une voix créée pour l’application du Playground, affiché sous son nom dans l’écran Voix.',
    example: '3f2b8c1e-5a4d-4e8f-9b21-7c6d0a1e2f34',
  },
  format: { label: 'Format de sortie', help: 'Type de fichier produit.' },
  everySeconds: { label: 'Intervalle (secondes)', help: 'Temps entre deux images extraites.', example: '1' },
  maxFrames: { label: 'Images au plus', help: 'Nombre maximal d’images extraites.', example: '10' },
  fps: { label: 'Images par seconde', help: 'Cadence de la vidéo produite.', example: '30' },
  quality: { label: 'Qualité', help: '« high » garde plus de détails et produit un fichier plus gros.', example: 'standard' },
  encoder: { label: 'Encodeur', help: '« cpu » utilise le processeur ; « auto » laisse l’agent utiliser la carte graphique s’il le peut.', example: 'auto' },
  fit: { label: 'Cadrage', help: '« contain » ajoute des bandes, « cover » recadre pour remplir l’image.', example: 'contain' },
  profile: { label: 'Profil de rendu', help: '« preview » est rapide et léger, « high » est le plus détaillé.', example: 'standard' },
  acceptCost: { label: 'J’accepte la facturation', help: 'Choisir Oui autorise la dépense.', example: 'Oui' },
};

// Where an operation needs another example or another sentence than the general one.
const BY_OPERATION: Record<string, Record<string, Partial<Help>>> = {
  'comfyui.text-to-image': { steps: { example: '25' }, guidance: { example: '7' }, width: { example: '1024' }, height: { example: '1024' } },
  'comfyui.image-to-image': { steps: { example: '25' }, guidance: { example: '7' }, prompt: { example: 'the same scene as a watercolour painting' } },
  'comfyui.image-inpaint': {
    steps: { example: '25' }, guidance: { example: '7' },
    prompt: { help: 'Ce qui doit apparaître dans la zone repeinte.', example: 'a small green plant in a pot' },
  },
  'comfyui.text-to-video': { steps: { example: '20' }, guidance: { example: '5' }, width: { example: '832' }, height: { example: '480' }, frames: { example: '73' } },
  'comfyui.image-to-video': { steps: { example: '20' }, guidance: { example: '5' }, width: { example: '832' }, height: { example: '480' }, frames: { example: '73' } },
  'comfyui.ltx-text-to-video': { steps: { example: '8' }, guidance: { example: '1' }, width: { example: '768' }, height: { example: '512' }, frames: { example: '97' } },
  'comfyui.ltx-image-to-video': { steps: { example: '8' }, guidance: { example: '1' }, width: { example: '768' }, height: { example: '512' }, frames: { example: '97' } },
  'comfyui.minimax-image-to-video': { steps: { example: '8' }, width: { example: '832' }, height: { example: '480' }, frames: { example: '124' } },
  'comfyui.minimax-first-last-to-video': { steps: { example: '8' }, width: { example: '832' }, height: { example: '480' }, frames: { example: '124' } },
  'ffmpeg.video-concat': { width: { example: '1920' }, height: { example: '1080' } },
  'ffmpeg.video-resize': { width: { example: '1280' }, height: { example: '720' } },
  'ffmpeg.audio-convert': { format: { example: 'mp3' } },
  'ffmpeg.extract-audio': { format: { example: 'wav' } },
  'ffmpeg.extract-frames': { format: { example: 'png' } },
};

const INPUTS: Record<string, Help> = {
  sourceImage: { label: 'Image de départ', help: 'L’image à partir de laquelle travailler.', example: 'une illustration PNG de 1344 × 768' },
  lastImage: { label: 'Dernière image', help: 'L’image sur laquelle la vidéo doit se terminer.', example: 'la même scène, les personnages ayant bougé' },
  maskImage: { label: 'Masque', help: 'Image de la taille de la source : le rouge désigne la zone à repeindre.', example: 'un PNG noir avec une tache rouge' },
  sourceVideo: { label: 'Vidéo de départ', help: 'La vidéo à traiter.', example: 'un clip MP4 de quelques secondes' },
  video: { label: 'Vidéo', help: 'La vidéo à traiter.', example: 'un clip MP4' },
  videos: { label: 'Vidéos à assembler', help: 'Elles sont mises bout à bout dans l’ordre choisi.', example: 'une introduction puis le clip principal' },
  audio: { label: 'Enregistrement', help: 'Le son à traiter.', example: 'une narration WAV ou MP3' },
  composition: { label: 'Composition', help: 'Fichier JSON qui décrit le montage : scènes, textes, images et sons.', example: 'un fichier composition.json' },
};

/** The plain name, then the technical one in brackets. */
const labelled = (plain: string | undefined, name: string) => (plain ? `${plain} (${name})` : name);

const bounds = (schema: Schema) => {
  const { minimum, maximum, multipleOf } = schema;
  const range = minimum !== undefined && maximum !== undefined ? `De ${minimum} à ${maximum}` : '';
  return [range, multipleOf && multipleOf > 1 ? `multiple de ${multipleOf}` : ''].filter(Boolean).join(', ');
};

const sentences = (parts: (string | undefined)[]) =>
  parts.filter(Boolean).map((part) => (/[.!?»]$/.test(part!) ? part! : `${part}.`)).join(' ');

/** The label and the help of one parameter of an operation. */
export function parameterHelp(operationId: string, name: string, schema: Schema) {
  const known = { ...PARAMETERS[name], ...BY_OPERATION[operationId]?.[name] } as Partial<Help>;
  // What the manifest says comes first.
  const plain = schema.title ?? known.label;
  const example = known.example ?? (schema.default === undefined ? undefined : String(schema.default));
  return {
    label: labelled(plain, name),
    description: sentences([schema.description ?? known.help, bounds(schema), example && `Exemple : ${example}`]),
  };
}

/** The label and the help of one file asked by an operation. */
export function inputHelp(name: string) {
  const known = INPUTS[name];
  return {
    label: labelled(known?.label, name),
    description: known ? sentences([known.help, known.example && `Exemple : ${known.example}`]) : '',
  };
}
