"""SP-07 : synthèse française avec Kokoro, mesures et phonèmes.

Usage : python kokoro_fr.py <dossier du modèle> <dossier de sortie>
Le dossier du modèle contient config.json, kokoro-v1_0.pth et voices/ff_siwis.pt.
Aucun téléchargement : Hugging Face est mis hors ligne.
"""

import hashlib
import json
import os
import platform
import sys
import time
import wave
from pathlib import Path

os.environ["HF_HUB_OFFLINE"] = "1"

import numpy as np
import torch
from kokoro import KModel, KPipeline

RATE = 24000
REPO = "hexgrad/Kokoro-82M"
# Texte commun du protocole (docs/26-phase-0-prototypes.md).
COMMON = (
    "Vous gagnez 2 850 euros par mois. Vous mettez de côté 150 euros pour vos vacances "
    "et 75 euros pour les imprévus. Cela représente près de 8 % de vos revenus. "
    "Mais est-ce vraiment suffisant ? Tout dépend de vos objectifs."
)
# Écritures à comparer pour la prononciation des montants, pourcentages et dates.
PROBES = [
    "2 850 euros",
    "2\u00a0850 euros",
    "2\u202f850 euros",
    "2850 euros",
    "2 850 €",
    "12,50 €",
    "8 %",
    "8 pour cent",
    "le 1er mars 2026",
    "le 15/03/2026",
    "1 250 000 euros",
    "-75 €",
    # Écritures de remplacement proposées pour la normalisation.
    "12 euros 50",
    "moins 75 euros",
    "le 15 mars 2026",
]


def write_wav(path: Path, audio: np.ndarray) -> str:
    pcm = (np.clip(audio, -1.0, 1.0) * 32767).astype("<i2").tobytes()
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(RATE)
        out.writeframes(pcm)
    return hashlib.sha256(path.read_bytes()).hexdigest()


def synthesize(pipeline: KPipeline, text: str, voice: str, speed: float) -> tuple[np.ndarray, str]:
    parts, phonemes = [], []
    for result in pipeline(text, voice=voice, speed=speed):
        parts.append(result.audio.cpu().numpy())
        phonemes.append(result.phonemes)
    return np.concatenate(parts), " ".join(phonemes)


def run(device: str, model_dir: Path, out_dir: Path) -> dict:
    voice = str(model_dir / "voices" / "ff_siwis.pt")
    started = time.perf_counter()
    model = KModel(
        repo_id=REPO,
        config=str(model_dir / "config.json"),
        model=str(model_dir / "kokoro-v1_0.pth"),
    ).to(device).eval()
    pipeline = KPipeline(lang_code="f", repo_id=REPO, model=model)
    load_seconds = time.perf_counter() - started
    if device == "cuda":
        torch.cuda.reset_peak_memory_stats()

    runs = []
    for index in range(1, 4):
        started = time.perf_counter()
        audio, phonemes = synthesize(pipeline, COMMON, voice, 1.0)
        seconds = time.perf_counter() - started
        digest = write_wav(out_dir / f"commun-{device}-{index}.wav", audio)
        runs.append({
            "seconds": round(seconds, 3),
            "audioSeconds": round(len(audio) / RATE, 3),
            "sha256": digest,
            "samples": audio,
        })
    first = runs[0]["samples"]
    for item in runs:
        samples = item.pop("samples")
        same_length = len(samples) == len(first)
        item["maxSampleDiff"] = float(np.abs(samples - first).max()) if same_length else None

    seeded = []
    for _ in range(2):
        torch.manual_seed(1234)
        audio, _phonemes = synthesize(pipeline, COMMON, voice, 1.0)
        seeded.append(audio)
    # Texte long : la durée doit suivre la longueur, sinon une partie est tronquée.
    long_audio, _phonemes = synthesize(pipeline, " ".join([COMMON] * 8), voice, 1.0)

    result = {
        "seededIdentical": bool(np.array_equal(seeded[0], seeded[1])),
        "longText": {"repeats": 8, "audioSeconds": round(len(long_audio) / RATE, 1)},
        "device": device,
        "loadSeconds": round(load_seconds, 2),
        "runs": runs,
        "phonemes": phonemes,
    }
    if device == "cuda":
        result["peakVramMiB"] = round(torch.cuda.max_memory_allocated() / 2**20)
    else:
        for speed in (0.9, 1.1):
            audio, _ = synthesize(pipeline, COMMON, voice, speed)
            write_wav(out_dir / f"commun-vitesse-{speed}.wav", audio)
        probes = []
        for number, text in enumerate(PROBES, 1):
            audio, phonemes = synthesize(pipeline, text, voice, 1.0)
            write_wav(out_dir / f"prononciation-{number:02d}.wav", audio)
            probes.append({"text": text, "phonemes": phonemes})
        result["probes"] = probes
    return result


def main() -> None:
    model_dir, out_dir = Path(sys.argv[1]), Path(sys.argv[2])
    out_dir.mkdir(parents=True, exist_ok=True)
    devices = ["cpu"] + (["cuda"] if torch.cuda.is_available() else [])
    report = {
        "python": platform.python_version(),
        "torch": torch.__version__,
        "cpu": platform.processor(),
        "gpu": torch.cuda.get_device_name() if torch.cuda.is_available() else None,
        "text": COMMON,
        "results": [run(device, model_dir, out_dir) for device in devices],
    }
    (out_dir / "mesures.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
