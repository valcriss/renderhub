"""Says the segments of one job with Qwen3-TTS or Chatterbox, in the voice of a recording.

Run by the agent: `python -I runner.py request.json`. Everything comes from that
file: nothing of the text of a client is ever part of a command line.
Exit codes: 0 done, 3 out of video memory, 4 unreadable recording, 1 other.
"""

import json
import random
import sys
from pathlib import Path
import types
import wave

# Imported by qwen_tts for a tokenizer this model does not use. The package is
# only published as sources, which the installer never builds.
sys.modules["sox"] = types.ModuleType("sox")

PAUSE_SECONDS = 0.25


def main() -> int:
    with open(sys.argv[1], encoding="utf-8") as handle:
        request = json.load(handle)

    import librosa
    import numpy as np
    import torch

    try:
        audio, rate = librosa.load(request["reference"], sr=None, mono=True, duration=30)
    except Exception as error:  # a file the decoder refuses
        print(error, file=sys.stderr)
        return 4
    if len(audio) < rate:
        print("the recording is shorter than one second", file=sys.stderr)
        return 4

    try:
        seed = request["seed"]
        random.seed(seed)
        np.random.seed(seed)
        torch.manual_seed(seed)
        if request["provider"] == "chatterbox":
            from chatterbox.mtl_tts import ChatterboxMultilingualTTS
            import soundfile

            model = ChatterboxMultilingualTTS.from_local(request["model"], "cuda")
            # Use only the bounded mono recording decoded above, never a default voice.
            reference = Path(sys.argv[1]).with_name("bounded.wav")
            soundfile.write(reference, audio, rate, subtype="FLOAT")
            model.prepare_conditionals(str(reference))

            def generate(text):
                return model.generate(text, language_id="fr")[0].cpu().numpy(), model.sr

        elif request["provider"] == "qwen3tts":
            from qwen_tts import Qwen3TTSModel

            model = Qwen3TTSModel.from_pretrained(
                request["model"], device_map="cuda:0", dtype=torch.bfloat16, attn_implementation="sdpa"
            )
            voice = model.create_voice_clone_prompt(ref_audio=(audio, rate), ref_text=request["referenceText"])

            def generate(text):
                waves, frequency = model.generate_voice_clone(
                    text=text, language=request["language"], voice_clone_prompt=voice
                )
                return waves[0], frequency
        else:
            return 4

        print("progress 20", flush=True)
        parts, output_rate = [], 0
        segments = request["segments"]
        for index, text in enumerate(segments):
            torch.manual_seed(seed + index)
            samples, output_rate = generate(text)
            if parts:
                parts.append(np.zeros(int(PAUSE_SECONDS * output_rate), dtype=np.float32))
            parts.append(np.asarray(samples, dtype=np.float32))
            print(f"progress {20 + 75 * (index + 1) // len(segments)}", flush=True)
    except torch.cuda.OutOfMemoryError as error:
        print(error, file=sys.stderr)
        return 3

    samples = (np.clip(np.concatenate(parts), -1.0, 1.0) * 32767).astype("<i2")
    with wave.open(request["output"], "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(output_rate)
        out.writeframes(samples.tobytes())
    return 0


if __name__ == "__main__":
    sys.exit(main())
