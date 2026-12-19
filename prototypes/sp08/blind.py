"""SP-08 : égalise le volume et anonymise les échantillons pour l'écoute.

Usage : python blind.py <dossier de travail>   (demande numpy et soundfile)
La correspondance lettres/moteurs est écrite dans out/correspondance.json, à n'ouvrir qu'après les notes.
"""

import json
import random
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

out = Path(sys.argv[1]) / "out"
(out / "aveugle").mkdir(parents=True, exist_ok=True)
engines = ["chatterbox", "qwen", "xtts", "f5"]
random.SystemRandom().shuffle(engines)
for letter, engine in zip("ABCD", engines):
    for name in ("commun", "montants"):
        audio, rate = sf.read(out / engine / f"{name}.wav")
        size = rate // 50
        frames = audio[: len(audio) // size * size].reshape(-1, size)
        rms = np.sqrt((frames**2).mean(1))
        voiced = rms[rms > 0.01]
        level = float(np.sqrt((voiced**2).mean())) if len(voiced) else 1e-3
        gain = min(0.09 / max(level, 1e-3), 0.97 / max(float(np.abs(audio).max()), 1e-6))
        sf.write(out / "aveugle" / f"voix-{letter}-{name}.wav", audio * gain, rate, subtype="PCM_16")
(out / "correspondance.json").write_text(json.dumps(dict(zip("ABCD", engines))), encoding="utf-8")
