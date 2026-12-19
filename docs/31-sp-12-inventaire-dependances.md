# SP-12 — licences et provenance des dépendances

État : inventaire relevé le 17 décembre 2026, **décisions validées le 17 décembre 2026** ([ADR 0002](adr/0002-moteurs-et-licences.md)). Ce n'est pas un avis juridique : les textes ont été lus par un développeur, et certains seulement par recherche de clauses. Aucun poids n'a été téléchargé, aucun moteur essayé.

## Règle de distribution

RenderHub ne redistribue ni moteur, ni poids, ni voix, ni custom node. L'agent les télécharge depuis la source officielle, à la révision figée ci-dessous, sur la machine de l'exploitant, après que celui-ci a accepté la licence. Le code de RenderHub reste sous Apache-2.0.

## Décisions

| Élément | Licence relevée | Décision |
|---|---|---|
| ComfyUI | GPL-3.0 | Retenu, processus séparé, non redistribué |
| Wan 2.2 TI2V 5B (+ encodeur umT5, VAE) | Apache-2.0 | Retenu |
| LTX-Video 2B 0.9.6 et 0.9.8 | LTXV Open Weights 0.X : usage gratuit, restrictions d'usage (annexe A) | Retenu en **0.9.8 distillé** ; l'exploitant accepte les restrictions |
| LTX-Video 2B 0.9 et 0.9.1 | RAIL-M, recherche et enseignement seulement | **Exclu** |
| LTX-Video 2B 0.9.5 | Open RAIL-M, limité à un « Permitted Purpose » dont la définition n'a pas été trouvée dans le texte | **Exclu** |
| Extension `ComfyUI-LTXVideo` | LTX-2 Community License, licence payante à partir de 10 M$ de revenus | **Non retenue** ; vérifier en SP-03 que les nœuds natifs de ComfyUI suffisent |
| FramePack | Code Apache-2.0, mais modèle dérivé de HunyuanVideo (Tencent Hunyuan Community) | **Retiré du MVP** (voir ci-dessous) |
| SDXL base 1.0 | OpenRAIL++-M, restrictions d'usage | Retenu |
| RIFE (`Practical-RIFE`) | MIT, poids annoncés sous la même licence | Retenu ; figer le fichier de poids |
| Real-ESRGAN | BSD-3-Clause ; pas de mention distincte relevée pour les poids | Retenu pour usage, pas de redistribution |
| `ComfyUI-VideoHelperSuite` | GPL-3.0 | Retenu si nécessaire, non redistribué |
| Kokoro 82M | Apache-2.0 ; voix française entraînée sur SIWIS (CC BY 4.0) | Retenu, avec attribution SIWIS |
| espeak-ng (phonétisation française de Kokoro) | GPL-3.0 | Installé sur le worker, non redistribué |
| Chatterbox Multilingual | MIT ; filigrane inaudible Perth (MIT) dans chaque audio | Retenu ; clonage seulement avec consentement enregistré |
| Whisper large-v3-turbo | MIT | Retenu |
| FFmpeg | LGPL ou GPL selon la compilation | Compilation BtbN à version figée ; GPL si le repli CPU x264 est requis (SP-10), jamais redistribuée |
| Remotion | Licence propre : gratuite pour un particulier, une entreprise de 3 employés au plus ou un non lucratif ; sinon licence d'entreprise | Retenu, **désactivé par défaut** tant que l'exploitant n'a pas déclaré son éligibilité |
| ElevenLabs | Service en ligne, conditions du compte | Non examiné ; reste optionnel et désactivé |

### FramePack

La [licence HunyuanVideo](https://huggingface.co/tencent/HunyuanVideo/blob/main/LICENSE) dit ne pas s'appliquer dans l'Union européenne, au Royaume-Uni et en Corée du Sud, et interdit d'y utiliser le modèle et ses sorties. FramePack charge l'encodeur de texte et le VAE de HunyuanVideo, et ses poids (`lllyasviel/FramePackI2V_HY`, sans licence déclarée) en sont dérivés. Son encodeur d'image vient en outre d'un miroir de `FLUX.1-Redux-dev`, dont la licence n'a pas été examinée. Un exploitant situé dans ces territoires n'a donc, à notre lecture, aucun droit de l'utiliser. D30 est modifiée en conséquence et SP-04 est annulé.

## Ce que l'exploitant doit savoir

- Remotion : l'exploitant du MVP a déclaré être éligible à la licence gratuite. Tout autre exploitant doit faire sa propre déclaration.
- La voix française de Kokoro est unique (`ff_siwis`), avec moins de 11 heures de données d'entraînement annoncées. À l'écoute, sa qualité est jugée insuffisante pour une voix par défaut ([SP-07](69-sp-07-kokoro.md)).
- Les licences RAIL et LTXV imposent des restrictions d'usage (usurpation, désinformation, contenu non signalé comme généré, etc.) qui s'appliquent aux utilisateurs de RenderHub.
- La licence Remotion annonce des changements en version 5.0.

## Versions de code relevées

Révision de la branche principale au jour du relevé. La licence indiquée est celle détectée par GitHub, corrigée dans le tableau des décisions.

| Dépôt | Dernière release | Révision | Licence détectée |
| --- | --- | --- | --- |
| `Comfy-Org/ComfyUI` | v0.49.0 | `a9d0f809a72b3987c2eb14592d2d8911493578fa` | GPL-3.0 |
| `Wan-Video/Wan2.2` | — | `1ea34ff48f87168174e12956e200b1d908b1c5ff` | Apache-2.0 |
| `Lightricks/LTX-Video` | — | `50f0aef1297574a4b29acbdb874e3a363a6d5f2e` | Apache-2.0 |
| `Lightricks/ComfyUI-LTXVideo` | v1.1.1 | `ced6bad92b82f90028e1e1fd5a37527302550fc5` | NOASSERTION |
| `lllyasviel/FramePack` | windows | `97fe5dbe06ac1f337ece08935b1076a35eefeeb9` | Apache-2.0 |
| `kijai/ComfyUI-FramePackWrapper` | — | `a0eeaa6993e835e158062cfa1c436a19ab332b2c` | Apache-2.0 |
| `Kosinkadink/ComfyUI-VideoHelperSuite` | — | `079c7abc852394afeec2f516696b13372e23fb35` | GPL-3.0 |
| `Fannovel16/ComfyUI-Frame-Interpolation` | models | `1dc610da0a3785753c8746eea1ffda77db1b2665` | MIT |
| `hzwer/Practical-RIFE` | — | `bbfd2ea90910789a860ea3e2b32a240cd577b75e` | MIT |
| `xinntao/Real-ESRGAN` | v0.3.0 | `a4abfb2979a7bbff3f69f58f58ae324608821e27` | BSD-3-Clause |
| `hexgrad/kokoro` | — | `dfb907a02bba8152ca444717ca5d78747ccb4bec` | Apache-2.0 |
| `resemble-ai/chatterbox` | v0.1.2 | `ab55923c27757c90cfcc407baa57dc25a7d25217` | MIT |
| `openai/whisper` | v20250625 | `86098128c0b4f24f0e2aa2994de830614b474227` | MIT |
| `FFmpeg/FFmpeg` | — | `19ca7cf527d020a5bc985e867a190fd695ab9020` | NOASSERTION |
| `BtbN/FFmpeg-Builds` | latest | `0b392d468c422feddf541738819e53fcc5a857c4` | MIT |
| `remotion-dev/remotion` | v4.0.550 | `0edbe7478ceeb44f3248d7702889f2332ff4418f` | NOASSERTION |
| `espeak-ng/espeak-ng` | 1.52.0 | `fe4ad0aa63a91d1ba3b90bb634e6aead00cd8aba` | GPL-3.0 |
| `resemble-ai/Perth` | v1.0.1 | `ff1c8ac55a976971245cdd53c18d6131ca00d993` | MIT |

## Révisions des dépôts de modèles

| Modèle | Révision | Licence déclarée |
| --- | --- | --- |
| `Wan-AI/Wan2.2-TI2V-5B` | `921dbaf3f1674a56f47e83fb80a34bac8a8f203e` | apache-2.0 |
| `Comfy-Org/Wan_2.2_ComfyUI_Repackaged` | `5df3a4a3ed0628002308022198249dbbbd045d09` | apache-2.0 |
| `Lightricks/LTX-Video` | `8984fa25007f376c1a299016d0957a37a2f797bb` | other |
| `lllyasviel/FramePackI2V_HY` | `86cef4396041b6002c957852daac4c91aaa47c79` | non déclarée |
| `hunyuanvideo-community/HunyuanVideo` | `e8c2aaa66fe3742a32c11a6766aecbf07c56e773` | non déclarée |
| `Comfy-Org/HunyuanVideo_repackaged` | `533a43813f01517d9e624f9e824a85bb94094120` | other |
| `lllyasviel/flux_redux_bfl` | `45b801affc54ff2af4e5daf1b282e0921901db87` | non déclarée |
| `stabilityai/stable-diffusion-xl-base-1.0` | `462165984030d82259a11f4367a4eed129e94a7b` | openrail++ |
| `hexgrad/Kokoro-82M` | `f3ff3571791e39611d31c381e3a41a3af07b4987` | apache-2.0 |
| `ResembleAI/chatterbox` | `5bb1f6ee58e50c3b8d408bc82a6d3740c2db6e18` | mit |
| `openai/whisper-large-v3-turbo` | `41f01f3fe87f28c78e2fbf8b568835947dd65ed9` | mit |
| `google/umt5-xxl` | `66cb9e7e85526fe440a945569e42c72fb6cbc0ad` | apache-2.0 |

## Fichiers de poids candidats

Empreintes publiées par Hugging Face, **non recalculées** sur un fichier téléchargé. Le choix exact des fichiers et des quantifications se confirme en SP-02, SP-03, SP-07, SP-08 et SP-14.

| Modèle | Fichier | Octets | SHA-256 |
| --- | --- | --- | --- |
| `Comfy-Org/Wan_2.2_ComfyUI_Repackaged` | `split_files/diffusion_models/wan2.2_ti2v_5B_fp16.safetensors` | 9999658848 | `456f901338bd9eadbded3828b819109a9b68e8a525ca5cf8d0049a69fcfeca1e` |
| `Comfy-Org/Wan_2.2_ComfyUI_Repackaged` | `split_files/vae/wan2.2_vae.safetensors` | 1409400960 | `e40321bd36b9709991dae2530eb4ac303dd168276980d3e9bc4b6e2b75fed156` |
| `Comfy-Org/Wan_2.2_ComfyUI_Repackaged` | `split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors` | 6735906897 | `c3355d30191f1f066b26d93fba017ae9809dce6c627dda5f6a66eaa651204f68` |
| `Lightricks/LTX-Video` | `ltxv-2b-0.9.8-distilled.safetensors` | 6340744492 | `76aa8c4786af752fa6f951947129d5290c3c6c0b2fadcadea6b5e114ae2cad8f` |
| `Lightricks/LTX-Video` | `ltxv-2b-0.9.8-distilled-fp8.safetensors` | 4461695684 | `d6d8fa8ed3a98346787c2503ac80fb5d7cebcf80e356b79a2ba361fbadf97e15` |
| `stabilityai/stable-diffusion-xl-base-1.0` | `sd_xl_base_1.0.safetensors` | 6938078334 | `31e35c80fc4829d14f90153f4c74cd59c90b779f6afe05a74cd6120b893f7e5b` |
| `hexgrad/Kokoro-82M` | `kokoro-v1_0.pth` | 327212226 | `496dba118d1a58f5f3db2efc88dbdc216e0483fc89fe6e47ee1f2c53f18ad1e4` |
| `hexgrad/Kokoro-82M` | `voices/ff_siwis.pt` | 523425 | `8073bf2d2c4b9543a90f2f0fd2144de4ed157e2d4b79ddeb0d5123066171fbc9` |
| `ResembleAI/chatterbox` | `t3_mtl23ls_v3.safetensors` | 2143989928 | `5abca8321ede76f8e61f1cc0d19aea6c946b28871017ce8726f8a69203f05953` |
| `ResembleAI/chatterbox` | `s3gen_v3.safetensors` | 1056381804 | `4a46190f3dccc2230fbb3488a930bccc925862ee68f2662433dfcfe93ce6c2cb` |
| `ResembleAI/chatterbox` | `ve.safetensors` | 5695784 | `f0921cab452fa278bc25cd23ffd59d36f816d7dc5181dd1bef9751a7fb61f63c` |
| `openai/whisper-large-v3-turbo` | `model.safetensors` | 1617824864 | `542566a422ae4f3fd23f1ba11add198fca01bbf82e66e6a2857b3f608b1eb9d1` |

## Code du dépôt

- `package-lock.json` : 247 paquets tiers, dont 126 hors développement. MIT (181), Apache-2.0 (41), ISC (11), BSD-3-Clause (6), BSD-2-Clause (5), BlueOak-1.0.0 (2), 0BSD (1). Aucune licence copyleft.
- `Cargo.lock`, pour Windows x64 : 125 crates sous licences permissives (MIT, Apache-2.0, Zlib, Unlicense, Unicode-3.0).
- `npm run audit:dependencies` vérifie à chaque `npm run check` la présence de la version, de la source, de l'empreinte et, pour npm, de la licence. Il ne contrôle pas les licences des crates.
- Images : PostgreSQL 18.6, Redis 7.2.12 (BSD-3-Clause, dernière branche sous cette licence), RustFS 1.0.7 (Apache-2.0, [ADR 0001](adr/0001-stockage-s3.md)), Node 26.13.0, toutes figées par digest.

## Avant toute publication (hors de ce ticket)

- Aucun fichier `NOTICE` ni liste des licences tierces n'accompagne encore les binaires et images.
- Publier l'image serveur redistribue les composants de la base Alpine, dont certains sous GPL : produire un SBOM et les sources ou leurs références.
- Les couches de l'image RustFS n'ont pas été revues.
