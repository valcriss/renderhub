"""Recognises the French speech of one recording with Whisper.

Run by the agent: `python -I runner.py request.json`. It only listens: cutting
the subtitles is the work of the agent. Exit codes: 0 done, 3 out of video
memory, 4 unreadable, too long or silent recording, 1 other.
"""

import json
import sys

RATE = 16000
LONGEST_SECONDS = 3600
# Whisper invents sentences on silence (SP-14): only what is heard is given to it.
SILENT_LEVEL = 0.003  # about -50 dBFS: below, nobody is speaking
SHORTEST_PAUSE = 0.25
CUT_PAUSE = 2.0  # a longer silence is left out of the transcription
MARGIN = 0.2


def listen(audio):
    """The pauses, and the stretches of sound between the long ones, in seconds."""
    import numpy as np

    hop = RATE // 100
    levels = np.array([np.sqrt(np.mean(audio[i:i + hop] ** 2)) for i in range(0, len(audio), hop)])
    speech = float(np.percentile(levels, 95))
    if speech < SILENT_LEVEL:
        return [], []
    quiet = levels < speech * 0.01
    pauses, start = [], None
    for index, value in enumerate(np.append(quiet, False)):
        if value and start is None:
            start = index
        elif not value and start is not None:
            if (index - start) / 100 >= SHORTEST_PAUSE:
                pauses.append((start / 100, index / 100))
            start = None
    total = len(audio) / RATE
    regions, begin = [], 0.0
    for first, last in [p for p in pauses if p[1] - p[0] >= CUT_PAUSE] + [(total, total)]:
        if first - begin > 0.1:
            regions.append((max(0.0, begin - MARGIN), min(total, first + MARGIN)))
        begin = last
    return pauses, regions


def main() -> int:
    with open(sys.argv[1], encoding="utf-8") as handle:
        request = json.load(handle)

    import soundfile as sf
    import soxr
    import torch
    from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor, pipeline

    try:
        with sf.SoundFile(request["audio"]) as source:
            if source.frames > LONGEST_SECONDS * source.samplerate:
                print("the recording is longer than one hour", file=sys.stderr)
                return 4
            samples = source.read(dtype="float32", always_2d=True)
            rate = source.samplerate
        audio = soxr.resample(samples.mean(axis=1), rate, RATE).astype("float32")
    except Exception as error:  # a file the decoder refuses
        print(error, file=sys.stderr)
        return 4
    pauses, regions = listen(audio) if len(audio) >= RATE // 10 else ([], [])
    if not regions:
        print("no speech in the recording", file=sys.stderr)
        return 4

    try:
        model = AutoModelForSpeechSeq2Seq.from_pretrained(
            request["model"], dtype=torch.float16, local_files_only=True
        ).to("cuda:0")
        processor = AutoProcessor.from_pretrained(request["model"], local_files_only=True)
        recognize = pipeline(
            "automatic-speech-recognition", model=model, tokenizer=processor.tokenizer,
            feature_extractor=processor.feature_extractor, device="cuda:0", dtype=torch.float16,
        )
        print("progress 20", flush=True)
        heard = []
        for index, (start, end) in enumerate(regions):
            answer = recognize(
                {"raw": audio[int(start * RATE):int(end * RATE)].copy(), "sampling_rate": RATE},
                return_timestamps="word", generate_kwargs={"language": "french", "task": "transcribe"},
            )
            heard.append({"start": start, "end": end, "chunks": answer["chunks"]})
            print(f"progress {20 + 75 * (index + 1) // len(regions)}", flush=True)
    except torch.cuda.OutOfMemoryError as error:
        print(error, file=sys.stderr)
        return 3

    with open(request["output"], "w", encoding="utf-8") as out:
        json.dump({"durationSeconds": len(audio) / RATE, "pauses": pauses, "regions": heard}, out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
