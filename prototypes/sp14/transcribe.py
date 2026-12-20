"""SP-14 : transcription française avec Whisper, alignement et sous-titres SRT/VTT.

Usage : python transcribe.py <dossier de travail> <dossier SP-07> <dossier SP-08>
Le dossier de travail contient model/ (whisper-large-v3-turbo) et reçoit out/.
Les enregistrements de SP-07 et SP-08 servent d'entrée et ne sont pas versés.
"""

import ast
import json
import os
import re
import sys
import time
from pathlib import Path

os.environ["HF_HUB_OFFLINE"] = "1"

import numpy as np
import soundfile as sf
import soxr
import torch
from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor, pipeline

RATE = 16000
GAP = 1.5  # silence ajouté entre deux extraits, en secondes
work, sp07, sp08 = (Path(item) for item in sys.argv[1:4])
out = work / "out"
out.mkdir(exist_ok=True)


def constants(name):
    """Lit les textes prononcés dans le script de SP-08, sans l'exécuter."""
    tree = ast.parse((Path(__file__).parent.parent / "sp08" / "voices.py").read_text(encoding="utf-8"))
    for node in tree.body:
        if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", None) == name:
            return ast.literal_eval(node.value)
    raise KeyError(name)


TEXTS = constants("TEXTS")
CLIPS = [
    ("voix réelle", sp08 / "reference" / "ma-voix.wav", constants("REFERENCE_TEXT")),
    ("Qwen, texte commun", sp08 / "out" / "qwen" / "commun.wav", TEXTS["commun"]),
    ("Qwen, montants", sp08 / "out" / "qwen" / "montants.wav", TEXTS["montants"]),
    ("Kokoro, texte commun", sp07 / "out" / "commun-cuda-1.wav", TEXTS["commun"]),
]


def load(path):
    audio, rate = sf.read(path, dtype="float32", always_2d=True)
    return soxr.resample(audio.mean(axis=1), rate, RATE)


def silences(audio, shortest=0.25):
    """Passages à plus de 40 dB sous le niveau de la parole, en secondes."""
    hop = RATE // 100
    levels = np.array([np.sqrt(np.mean(audio[i:i + hop] ** 2)) for i in range(0, len(audio) - hop, hop)])
    quiet = levels < np.percentile(levels, 95) * 0.01
    found, start = [], None
    for index, value in enumerate(np.append(quiet, False)):
        if value and start is None:
            start = index
        elif not value and start is not None:
            if (index - start) / 100 >= shortest:
                found.append((start / 100, index / 100))
            start = None
    return found


def normalize(text):
    text = text.lower().replace("’", "'").replace("€", " euros ").replace("%", " pour cent ")
    text = re.sub(r"(?<=\d)[\s\u00a0\u202f.](?=\d{3}\b)", "", text)
    return re.sub(r"(?<!\d)[,.]|[,.](?!\d)|[?!;:«»\"…]|(?<!\d)-|-(?!\d)", " ", text).split()


def word_errors(expected, got):
    row = list(range(len(got) + 1))
    for i, word in enumerate(expected, 1):
        previous, row[0] = row[0], i
        for j, other in enumerate(got, 1):
            previous, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, previous + (word != other))
    return row[-1]


def timed(chunks, duration):
    """Whisper peut ne pas donner de fin : on prend alors le début suivant."""
    items = []
    for index, chunk in enumerate(chunks):
        start, end = chunk["timestamp"]
        if end is None:
            end = chunks[index + 1]["timestamp"][0] if index + 1 < len(chunks) else duration
        # Un morceau sans espace devant continue le mot : « Aujourd » puis « 'hui ».
        if items and not chunk["text"].startswith(" "):
            items[-1] = {"text": items[-1]["text"] + chunk["text"].rstrip(), "start": items[-1]["start"], "end": end}
        else:
            items.append({"text": chunk["text"].strip(), "start": start, "end": end})
    return items, sum(c["timestamp"][1] is None for c in chunks)


def snap(words, pauses):
    """Ramène au bord du silence un mot que Whisper y fait commencer ou finir."""
    result = []
    for word in words:
        start, end = word["start"], word["end"]
        for begin, stop in pauses:
            if begin <= start < stop < end:
                start = stop
            if start < begin < end <= stop:
                end = begin
            # Un mot qui enjambe tout le silence garde le côté où il dépasse le plus.
            if start < begin and stop < end:
                if end - stop >= begin - start:
                    start = stop
                else:
                    end = begin
        result.append({**word, "start": start, "end": end})
    return result


def alignment(words, pauses):
    """Écart entre les mots qui encadrent une pause et les bords mesurés de celle-ci."""
    starts, ends = [], []
    for begin, end in pauses:
        middle = (begin + end) / 2
        before = [w for w in words if (w["start"] + w["end"]) / 2 < middle]
        after = [w for w in words if (w["start"] + w["end"]) / 2 >= middle]
        if before:
            ends.append(before[-1]["end"] - begin)
        if after:
            starts.append(after[0]["start"] - end)

    def summary(values):
        absolute = np.abs(values)
        return {"count": len(values), "medianSeconds": round(float(np.median(absolute)), 2),
                "p90Seconds": round(float(np.percentile(absolute, 90)), 2),
                "maxSeconds": round(float(absolute.max()), 2), "meanSigned": round(float(np.mean(values)), 2)}

    return {"wordStartAfterPause": summary(starts), "wordEndBeforePause": summary(ends)}


def wrap(text, line):
    """Deux lignes équilibrées, sans séparer les milliers d'un nombre."""
    if len(text) <= line:
        return text
    spaces = [m.start() for m in re.finditer(" ", text) if not (text[m.start() - 1].isdigit() and text[m.start() + 1].isdigit())]
    if not spaces:
        return text
    cut = min(spaces, key=lambda at: max(at, len(text) - at - 1))
    return text[:cut] + "\n" + text[cut + 1:]


def fits(text, line):
    return all(len(part) <= line for part in wrap(text, line).split("\n"))


def cues(words, line=42, longest=6.0, pause=0.6):
    """Sous-titres de deux lignes au plus, coupés sur les phrases et les pauses."""
    groups, current = [], []
    for word in words:
        text = " ".join(w["text"] for w in current + [word])
        if current and (word["start"] - current[-1]["end"] >= pause or not fits(text, line)
                        or word["end"] - current[0]["start"] > longest or current[-1]["text"].endswith((".", "?", "!"))):
            groups.append(current)
            current = []
        current.append(word)
    groups.append(current)
    result = []
    for index, group in enumerate(groups):
        start, end = group[0]["start"], group[-1]["end"]
        following = groups[index + 1][0]["start"] if index + 1 < len(groups) else end + 1
        end = min(max(end, start + 1.0), following)  # une seconde au moins, sans chevauchement
        text = " ".join(w["text"] for w in group)
        result.append((start, end, wrap(text, line)))
    return result


def stamp(seconds, separator):
    ms = round(seconds * 1000)
    return f"{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02}{separator}{ms % 1000:03}"


def write_subtitles(words, name):
    items = cues(words)
    srt = "".join(f"{n}\n{stamp(a, ',')} --> {stamp(b, ',')}\n{t}\n\n" for n, (a, b, t) in enumerate(items, 1))
    vtt = "WEBVTT\n\n" + "".join(f"{stamp(a, '.')} --> {stamp(b, '.')}\n{t}\n\n" for a, b, t in items)
    (out / f"{name}.srt").write_text(srt, encoding="utf-8")
    (out / f"{name}.vtt").write_text(vtt, encoding="utf-8")
    return {"count": len(items), "longestSeconds": round(max(b - a for a, b, _ in items), 2),
            "longestLine": max(len(part) for _, _, t in items for part in t.split("\n")),
            "mostLines": max(t.count("\n") + 1 for _, _, t in items),
            "overlaps": sum(items[i][1] > items[i + 1][0] for i in range(len(items) - 1))}


# Le corpus : les extraits mis bout à bout, séparés par un silence connu.
parts, placed, offset = [], [], 0.0
for label, path, text in CLIPS:
    audio = load(path)
    placed.append({"label": label, "text": text, "start": offset, "end": offset + len(audio) / RATE, "audio": audio})
    parts += [audio, np.zeros(int(GAP * RATE), dtype="float32")]
    offset += len(audio) / RATE + GAP
corpus = np.concatenate(parts)
sf.write(out / "corpus.wav", corpus, RATE, subtype="PCM_16")
pauses = [p for p in silences(corpus) if p[0] > 0.3 and p[1] < len(corpus) / RATE - GAP]
noise = np.random.default_rng(1).standard_normal(len(corpus)).astype("float32")
speech = np.sqrt(np.mean(np.concatenate([c["audio"] for c in placed]) ** 2))
noisy = corpus + noise * speech / 10 ** (10 / 20)  # bruit blanc, 10 dB sous la parole


def run(device, dtype):
    started = time.perf_counter()
    model = AutoModelForSpeechSeq2Seq.from_pretrained(work / "model", dtype=dtype, local_files_only=True).to(device)
    processor = AutoProcessor.from_pretrained(work / "model", local_files_only=True)
    recognize = pipeline("automatic-speech-recognition", model=model, tokenizer=processor.tokenizer,
                         feature_extractor=processor.feature_extractor, device=device, dtype=dtype)
    result = {"loadSeconds": round(time.perf_counter() - started, 1), "audioSeconds": round(len(corpus) / RATE, 1)}
    if device == "cuda":
        torch.cuda.reset_peak_memory_stats()

    def transcribe(audio, mode):
        began = time.perf_counter()
        answer = recognize({"raw": audio.copy(), "sampling_rate": RATE}, return_timestamps=mode,
                           generate_kwargs={"language": "french", "task": "transcribe"})
        return answer, round(time.perf_counter() - began, 1)

    for name, audio in (("clean", corpus), ("noisy", noisy)):
        answer, seconds = transcribe(audio, "word")
        words, missing = timed(answer["chunks"], len(audio) / RATE)
        clips = []
        for clip in placed:
            heard = " ".join(w["text"] for w in words if clip["start"] - GAP / 2 <= (w["start"] + w["end"]) / 2 < clip["end"] + GAP / 2)
            expected, got = normalize(clip["text"]), normalize(heard)
            clips.append({"label": clip["label"], "words": len(expected), "errors": word_errors(expected, got), "heard": heard})
        result[name] = {"seconds": seconds, "clips": clips, "alignment": alignment(words, pauses),
                        "missingEnds": missing, "monotonic": all(words[i]["start"] <= words[i + 1]["start"] for i in range(len(words) - 1))}
        if name == "clean":
            result["snapped"] = alignment(snap(words, pauses), pauses)
            words = snap(words, pauses)
            result["subtitles"] = write_subtitles(words, device)
            (out / f"words-{device}.json").write_text(json.dumps(words, ensure_ascii=False), encoding="utf-8")
    answer, seconds = transcribe(corpus, True)
    segments, missing = timed(answer["chunks"], len(corpus) / RATE)
    result["segments"] = {"seconds": seconds, "count": len(segments), "missingEnds": missing,
                          "longestSeconds": round(max(s["end"] - s["start"] for s in segments), 1),
                          "alignment": alignment(segments, [(c["end"], c["end"] + GAP) for c in placed[:-1]])}
    # Sans parole, rien ne devrait sortir.
    result["withoutSpeech"] = {
        "silence": transcribe(np.zeros(30 * RATE, dtype="float32"), "word")[0]["text"],
        "noise": transcribe(noise[:30 * RATE] * 0.05, "word")[0]["text"],
    }
    if device == "cuda":
        result["peakVramMiB"] = round(torch.cuda.max_memory_allocated() / 2**20)
    return result


report = {"torch": torch.__version__, "transformers": __import__("transformers").__version__,
          "pauses": len(pauses), "cuda": run("cuda", torch.float16)}
(out / "transcribe.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
report["cpu"] = run("cpu", torch.float32)
(out / "transcribe.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
print(json.dumps(report, ensure_ascii=False))
