"""SP-14 : conversions, images, assemblage et sous-titres avec FFmpeg, vérifiés avec ffprobe.

Usage : python media.py <dossier de travail>
Le dossier contient ffmpeg/*/bin, et out/ avec corpus.wav et cuda.srt|vtt (transcribe.py).
Tous les fichiers sont désignés par des noms relatifs à out/.
"""

import json
import re
import subprocess
import sys
import time
from pathlib import Path

work = Path(sys.argv[1]).resolve()
out = work / "out"
BIN = next(work.glob("ffmpeg/*/bin"))


def run(tool, *args, check=True):
    done = subprocess.run([str(BIN / f"{tool}.exe"), *args], cwd=out, capture_output=True, encoding="utf-8", errors="replace")
    if check and done.returncode:
        raise RuntimeError(f"{tool} {' '.join(args)}\n{done.stderr[-800:]}")
    return done


def ffmpeg(*args, check=True):
    return run("ffmpeg", "-hide_banner", "-nostdin", "-v", "error", "-y", *args, check=check)


def probe(name):
    data = json.loads(run("ffprobe", "-v", "error", "-count_frames", "-show_format", "-show_streams", "-of", "json", name).stdout)
    streams = []
    for s in data["streams"]:
        if s["codec_type"] == "video":
            streams.append(f"{s['codec_name']} {s['width']}x{s['height']} {s.get('r_frame_rate')} {s.get('nb_read_frames')} images")
        elif s["codec_type"] == "audio":
            streams.append(f"{s['codec_name']} {s['sample_rate']} Hz {s['channels']} canal(aux)")
        else:
            streams.append(f"{s['codec_type']} {s['codec_name']}")
    return {"seconds": round(float(data["format"].get("duration", 0)), 2), "streams": streams}


version = run("ffmpeg", "-version").stdout
report = {"version": version.split("\n")[0], "gpl": "--enable-gpl" in version, "nonfree": "--enable-nonfree" in version}

# Audio
report["audio"] = {}
for name, codec in (("a.mp3", ["-c:a", "libmp3lame", "-q:a", "2"]), ("a.m4a", ["-c:a", "aac", "-b:a", "160k"]),
                    ("a.ogg", ["-c:a", "libopus", "-b:a", "96k"]), ("a.flac", ["-c:a", "flac"])):
    ffmpeg("-i", "corpus.wav", *codec, name)
    report["audio"][name] = probe(name)

# Deux sources vidéo volontairement différentes.
H264 = ["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p"]
ffmpeg("-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=30", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
       "-t", "5", *H264, "-c:a", "aac", "-ac", "2", "un.mp4")
ffmpeg("-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25", "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=44100",
       "-t", "4", *H264, "-c:a", "aac", "-ac", "1", "deux.mp4")
report["sources"] = {n: probe(n) for n in ("un.mp4", "deux.mp4")}

# Redimensionner, recadrer, extraire
video = report["video"] = {}
ffmpeg("-i", "un.mp4", "-vf", "scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1",
       *H264, "-c:a", "copy", "portrait.mp4")
ffmpeg("-i", "un.mp4", "-vf", "crop=ih:ih", *H264, "-c:a", "copy", "carre.mp4")
ffmpeg("-i", "un.mp4", "-vn", "-c:a", "copy", "extrait.m4a")
for name in ("portrait.mp4", "carre.mp4", "extrait.m4a"):
    video[name] = probe(name)
ffmpeg("-i", "un.mp4", "-vf", "fps=1", "image-%03d.png")
ffmpeg("-ss", "2.5", "-i", "un.mp4", "-frames:v", "1", "a-2500ms.png")
video["imagesParSeconde"] = len(list(out.glob("image-*.png")))
video["imageA2500ms"] = probe("a-2500ms.png")["streams"]

# Assembler : sans réencoder, puis en normalisant chaque entrée.
(out / "liste.txt").write_text("file 'un.mp4'\nfile 'deux.mp4'\n", encoding="utf-8")
copied = ffmpeg("-f", "concat", "-safe", "1", "-i", "liste.txt", "-c", "copy", "colle.mp4", check=False)
chain = "".join(f"[{i}:v]scale=1920:1080,fps=30,setsar=1[v{i}];[{i}:a]aresample=48000,aformat=channel_layouts=stereo[a{i}];" for i in (0, 1))
ffmpeg("-i", "un.mp4", "-i", "deux.mp4", "-filter_complex", chain + "[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]",
       "-map", "[v]", "-map", "[a]", *H264, "-c:a", "aac", "assemble.mp4")
report["concat"] = {"attenduSecondes": 9, "attenduImages": 270,
                    "copie": {"exitCode": copied.returncode, **probe("colle.mp4")}, "normalise": probe("assemble.mp4")}

# NVENC, après l'essai d'une image (SP-10)
started = time.perf_counter()
usable = ffmpeg("-f", "lavfi", "-i", "color=black:size=256x256", "-frames:v", "1", "-c:v", "h264_nvenc", "-f", "null", "-", check=False).returncode == 0
report["nvenc"] = {"probe": usable, "probeSeconds": round(time.perf_counter() - started, 1)}
if usable:
    ffmpeg("-i", "un.mp4", "-c:v", "h264_nvenc", "-preset", "p5", "-rc", "vbr", "-cq", "28", "-b:v", "0", "-c:a", "copy", "nvenc.mp4")
    report["nvenc"]["output"] = probe("nvenc.mp4")

# Sous-titres : conversion, piste dans le conteneur, incrustation.
subtitles = report["subtitles"] = {}


def texts(name):
    blocks = (out / name).read_text(encoding="utf-8").replace("\r\n", "\n").strip().split("\n\n")
    return [re.sub(r"^.*?-->[^\n]*\n", "", b, flags=re.S) for b in blocks if "-->" in b]


ffmpeg("-i", "cuda.srt", "converti.vtt")
ffmpeg("-i", "cuda.vtt", "converti.srt")
subtitles["srtVersVtt"] = texts("converti.vtt") == texts("cuda.srt")
subtitles["vttVersSrt"] = texts("converti.srt") == texts("cuda.vtt")
ffmpeg("-f", "lavfi", "-i", "color=0x1d3557:size=1920x1080:rate=30", "-i", "corpus.wav", "-shortest", *H264, "-c:a", "aac", "voix.mp4")
ffmpeg("-i", "voix.mp4", "-i", "cuda.srt", "-map", "0", "-map", "1", "-c", "copy", "-c:s", "mov_text",
       "-metadata:s:s:0", "language=fra", "piste.mp4")
ffmpeg("-i", "voix.mp4", "-i", "cuda.vtt", "-map", "0", "-map", "1", "-c:v", "libvpx-vp9", "-deadline", "realtime",
       "-cpu-used", "8", "-c:a", "libopus", "-c:s", "webvtt", "piste.webm")
ffmpeg("-i", "voix.mp4", "-vf", "subtitles=cuda.srt", *H264, "-c:a", "copy", "incruste.mp4")
for name in ("piste.mp4", "piste.webm", "incruste.mp4"):
    subtitles[name] = probe(name)
ffmpeg("-ss", "3", "-i", "incruste.mp4", "-frames:v", "1", "incruste.png")

# Une liste de lecture déguisée en vidéo fait-elle lire un autre fichier ?
disguise = report["disguisedInput"] = {}
(out / "deguise-hls.mp4").write_text("#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5,\nsecret.ts\n#EXT-X-ENDLIST\n", encoding="utf-8")
(out / "deguise-concat.mp4").write_text("ffconcat version 1.0\nfile 'un.mp4'\n", encoding="utf-8")
ffmpeg("-i", "un.mp4", "-c", "copy", "-f", "mpegts", "secret.ts")
for name in ("deguise-hls.mp4", "deguise-concat.mp4"):
    free = ffmpeg("-i", name, "-t", "1", "-f", "null", "-", check=False)
    forced = ffmpeg("-protocol_whitelist", "file", "-f", "mov", "-i", name, "-f", "null", "-", check=False)
    disguise[name] = {"formatDevine": "lu" if free.returncode == 0 else "refusé", "formatImpose": "lu" if forced.returncode == 0 else "refusé"}

(out / "media.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
print(json.dumps(report, ensure_ascii=False, indent=1))
