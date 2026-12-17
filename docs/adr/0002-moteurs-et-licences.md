# ADR 0002 — moteurs vidéo et distribution des tiers

Date : 17 décembre 2026. État : accepté. Éléments relevés dans [SP-12](../31-sp-12-inventaire-dependances.md).

## Décision

1. RenderHub ne redistribue ni moteur, ni poids, ni voix, ni custom node : l'agent les télécharge depuis la source officielle après acceptation de la licence par l'exploitant.
2. FramePack est retiré du MVP : il dérive de HunyuanVideo, dont la licence exclut l'Union européenne, le Royaume-Uni et la Corée du Sud.
3. La vidéo repose sur Wan 2.2 TI2V 5B et LTX-Video 2B 0.9.8 distillé. L'extension `ComfyUI-LTXVideo` n'est pas retenue.
4. Remotion reste désactivé tant que l'exploitant n'a pas déclaré être éligible à sa licence gratuite ou détenir une licence d'entreprise.

## Conséquences

SP-04 est annulé et RH-26 ne porte plus que sur LTX-Video. Les autres choix, moteur par moteur, sont ceux du tableau de SP-12. Les essais réels restent à faire.
