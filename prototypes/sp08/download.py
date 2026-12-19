"""SP-08 : télécharge les modèles à des révisions figées.

Usage : python download.py <dossier de travail>
"""

import hashlib, json, sys
from pathlib import Path
from huggingface_hub import snapshot_download

ROOT = Path(sys.argv[1]) / "models"
MODELS = {
    "chatterbox": ("ResembleAI/chatterbox", "5bb1f6ee58e50c3b8d408bc82a6d3740c2db6e18",
                   ["ve.pt", "t3_mtl23ls_v2.safetensors", "s3gen.pt", "grapheme_mtl_merged_expanded_v1.json", "conds.pt", "Cangjie5_TC.json"]),
    "qwen": ("Qwen/Qwen3-TTS-12Hz-1.7B-Base", "fd4b254389122332181a7c3db7f27e918eec64e3", None),
    "xtts": ("coqui/XTTS-v2", "6c2b0d75eae4b7047358e3b6bd9325f857d43f77",
             ["config.json", "model.pth", "vocab.json", "speakers_xtts.pth", "LICENSE.txt"]),
    "f5": ("RASPIAUDIO/F5-French-MixedSpeakers-reduced", "bcad6ae266c8406dc572b33d1d6ffced4db114fe",
           ["model_last_reduced.pt", "vocab.txt", "README.md"]),
    "vocos": ("charactr/vocos-mel-24khz", "0feb3fdd929bcd6649e0e7c5a688cf7dd012ef21", ["config.yaml", "pytorch_model.bin"]),
}
record = {}
for name, (repo, revision, patterns) in MODELS.items():
    folder = ROOT / name
    snapshot_download(repo, revision=revision, allow_patterns=patterns, local_dir=folder)
    for path in sorted(folder.rglob("*")):
        if path.is_file() and ".cache" not in path.parts:
            with path.open("rb") as handle:
                digest = hashlib.file_digest(handle, "sha256").hexdigest()
            record[f"{name}/{path.relative_to(folder).as_posix()}"] = [path.stat().st_size, digest]
    print(name, "ok", flush=True)
(ROOT / "empreintes.json").write_text(json.dumps(record, indent=2), encoding="utf-8")
