"""SP-08 : même texte, même voix de référence, un moteur par environnement Python.

Usage : python voices.py <chatterbox|qwen|xtts|f5> <dossier de travail>
Le dossier contient models/<moteur>/, reference/ma-voix.(wav|mp3) et reçoit out/.
Les modèles sont lus sur disque : Hugging Face est mis hors ligne.
"""

import json
import os
import sys
import time
import wave
from pathlib import Path

os.environ["HF_HUB_OFFLINE"] = "1"

import numpy as np
import torch

SEED = 1234
REFERENCE_TEXT = (
    "Bonjour et bienvenue. Aujourd'hui, nous allons regarder ensemble comment organiser un budget "
    "simple, sans stress, pour avancer sereinement vers vos projets."
)
TEXTS = {
    # Texte commun du protocole (docs/26-phase-0-prototypes.md).
    "commun": (
        "Vous gagnez 2 850 euros par mois. Vous mettez de côté 150 euros pour vos vacances "
        "et 75 euros pour les imprévus. Cela représente près de 8 % de vos revenus. "
        "Mais est-ce vraiment suffisant ? Tout dépend de vos objectifs."
    ),
    # Écritures qui ont mis Kokoro en défaut (docs/69-sp-07-kokoro.md).
    "montants": "Il vous reste 12,50 €, et non -75 €, au 15/03/2026.",
}


def load(engine: str, models: Path):
    """Renvoie une fonction (texte, référence) -> (échantillons, fréquence)."""
    folder = models / engine
    if engine == "chatterbox":
        from chatterbox.mtl_tts import ChatterboxMultilingualTTS

        model = ChatterboxMultilingualTTS.from_local(folder, "cuda")
        return lambda text, ref: (
            model.generate(text, language_id="fr", audio_prompt_path=str(ref)).squeeze().cpu().numpy(),
            model.sr,
        )
    if engine == "qwen":
        from qwen_tts import Qwen3TTSModel

        model = Qwen3TTSModel.from_pretrained(
            str(folder), device_map="cuda:0", dtype=torch.bfloat16, attn_implementation="sdpa"
        )

        def qwen(text, ref):
            waves, rate = model.generate_voice_clone(
                text=text, language="French", ref_audio=str(ref), ref_text=REFERENCE_TEXT
            )
            return np.asarray(waves[0]), rate

        return qwen
    if engine == "xtts":
        from TTS.tts.configs.xtts_config import XttsConfig
        from TTS.tts.models.xtts import Xtts

        config = XttsConfig()
        config.load_json(str(folder / "config.json"))
        model = Xtts.init_from_config(config)
        model.load_checkpoint(config, checkpoint_dir=str(folder), eval=True)
        model.cuda()

        def xtts(text, ref):
            latent, speaker = model.get_conditioning_latents(audio_path=[str(ref)])
            result = model.inference(text, "fr", latent, speaker, enable_text_splitting=True)
            return np.asarray(result["wav"]), 24000

        return xtts
    if engine == "f5":
        from f5_tts.api import F5TTS

        model = F5TTS(
            model="F5TTS_Base",
            ckpt_file=str(folder / "model_last_reduced.pt"),
            vocab_file=str(folder / "vocab.txt"),
            vocoder_local_path=str(models / "vocos"),
            device="cuda",
        )

        def f5(text, ref):
            audio, rate, _ = model.infer(str(ref), REFERENCE_TEXT, text, seed=SEED)
            return np.asarray(audio), rate

        return f5
    raise SystemExit(f"moteur inconnu : {engine}")


def write_wav(path: Path, audio: np.ndarray, rate: int) -> None:
    pcm = (np.clip(audio, -1.0, 1.0) * 32767).astype("<i2").tobytes()
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(pcm)


def main() -> None:
    engine, work = sys.argv[1], Path(sys.argv[2])
    reference = next(iter(sorted((work / "reference").glob("ma-voix.*"))), None)
    if reference is None:
        raise SystemExit("reference/ma-voix.wav ou .mp3 absent")
    out = work / "out" / engine
    out.mkdir(parents=True, exist_ok=True)

    started = time.perf_counter()
    synthesize = load(engine, work / "models")
    report = {"engine": engine, "torch": torch.__version__, "loadSeconds": round(time.perf_counter() - started, 1), "texts": {}}
    torch.cuda.reset_peak_memory_stats()
    for name, text in TEXTS.items():
        torch.manual_seed(SEED)
        started = time.perf_counter()
        audio, rate = synthesize(text, reference)
        seconds = time.perf_counter() - started
        write_wav(out / f"{name}.wav", audio, rate)
        report["texts"][name] = {"seconds": round(seconds, 2), "audioSeconds": round(len(audio) / rate, 2)}
    report["peakVramMiB"] = round(torch.cuda.max_memory_allocated() / 2**20)
    (out / "mesures.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report))


if __name__ == "__main__":
    main()
