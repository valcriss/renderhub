# Moteur vidéo déclaratif Remotion

## Contrat
RenderHub interprète une composition JSON versionnée, jamais du code React client. Un ensemble de composants contrôlés associe types déclaratifs aux composants Remotion. Le schéma proposé dans contracts/composition.schema.json et l'exemple examples/composition.json constituent la baseline. Les ID d'assets sont résolus uniquement dans le périmètre d'application du job.

## Fonctionnalités validées
Résolution et FPS, paysage/portrait/carré ; scènes, calques, images/vidéos, textes, polices autorisées, formes, graphiques animés, zoom/déplacement/fondu, transitions, voix off, musique, effets, sous-titres, volumes/opacité, prévisualisation, MP4. L'admin configure les profils. Pas de CSS/code/JS arbitraire, pas de requêtes externes générées par le JSON.

La validation à la soumission est en place : voir [RH-33](52-rh-33-validation.md). Le rendu aussi : voir [RH-34](73-rh-34-validation.md).

## Sémantique proposée
- Timeline à base de frames entières (évite l'erreur cumulée en flottants). Chaque scène a durationFrames. Calques positionnés en coordonnées pixels de composition (left/top/width/height), zIndex, startFrame/endFrame relatifs à la scène. Ordonner sur zIndex, départager par ordre déclaré.
- Image/vidéo : assetId, objectFit, trimStartFrame pour vidéo, opacité, animation. Les clips trop courts doivent préciser stop/loop/freeze ; défaut freeze proposé.
- Texte : content, fontFamily allowlist, fontSize, couleur, alignement, wrap. Ne jamais convertir en HTML interprété. Formes géométriques simples.
- Graphiques : données numériques, type bar/line/pie, couleurs et labels ; animation déterministe.
- Audio global : assetId, startFrame, trimStartFrame, durationFrames, volume, fadeInFrames/fadeOutFrames. Mix explicite, prévenir clipping ; pas de musique fournie par défaut.
- Sous-titres : cues structurés (startFrame/endFrame/text), style commun ; import de SRT via opération externe/client, ou conversion côté moteur après validation.
- Transition sortante : cut (0), crossfade, slide. Les transitions se chevauchent sur la timeline ; durée totale = somme des scènes moins somme des chevauchements. Dernière scène cut obligatoire. Une transition doit être plus courte que les deux scènes voisines et aucun triple chevauchement.
- Animations prédéfinies : none, fade-in/out, slide-in/out, zoom-in/out ; durationFrames et easing prédéfinis ; pas de JS. Validation sémantique au-delà du JSON Schema.

## Profils
| Profil | Paysage | Portrait | FPS | Usage |
|---|---|---|---|---|
| Preview | 640×360 | 360×640 | 24 | Validation rapide |
| Standard | 1920×1080 | 1080×1920 | 30 | Publication |
| Haute qualité | 3840×2160 | 2160×3840 | jusqu'à 60 | Facultatif selon matériel |

Profils livrés et écarts : [RH-35](77-rh-35-validation.md).

Valeurs proposées. Carré via profil/config personnalisable. Le profil de rendu doit correspondre au canvas de composition ; une preview peut redimensionner/rééchantillonner le rendu tout en conservant la durée/ratio et les positions relatives. Résoudre profil côté serveur, snapshot dans job. Haute qualité n'est pas une garantie sur RTX 4070 ; benchmark et limites avant activation. Sortie H.264 MP4 + audio AAC proposée ; profil CPU fallback si NVENC non disponible ou non validé, sans promesse de vitesse.

## Rendu
Worker télécharge tous les assets, vérifie digest, met en cache, démarre renderer Chromium contrôlé, remonte progression de frames, encode FFmpeg via chemin testé, vérifie avec ffprobe (résolution, FPS, durée, audio). L'accélération dépend de Remotion/configuration ; vérifier la chaîne de bout en bout, possibilité d'encoder après rendu. Une seule tâche worker, mais concurrence interne Chromium configurable, pas d'auto-tuning au MVP. Cache local borné, nettoyage temporaires après commit.

## Benchmark
Composition de 5 min 1080p30 = 9 000 frames ; mesurer FPS effectif, temps rendu/encodage, peak RAM/VRAM, température, poids, exactitude A/V. Tester 30 s puis 5 min, preview et standard, puis HQ si ressources valides. Évaluer différence CPU/NVENC. Pas de SLA temporel non mesuré. Premières mesures : [SP-09](72-sp-09-remotion.md) ; encodage : [SP-10](74-sp-10-nvenc.md).

## Licence
RenderHub Apache-2.0 pour son code original ; Remotion a sa propre licence. Vérifier conditions applicables à la redistribution/intégration open source et à chaque exploitant avant publication. Préférer installation officielle et notice de licence plutôt que redistribution automatique de code tiers non autorisé. Le moteur peut être désactivé si non éligible. Voir phase 0.
