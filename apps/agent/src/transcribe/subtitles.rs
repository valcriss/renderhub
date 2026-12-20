//! From what Whisper heard to words, sentences and subtitles. The rules come
//! from SP-14: time each word, then bring it back to the edge of the silence it
//! overflows into.
use serde_json::Value;

const LINE: usize = 42;
const LONGEST: f64 = 6.0;
const PAUSE: f64 = 0.6;

#[derive(Debug, Clone, PartialEq)]
pub struct Timed {
    pub text: String,
    pub start: f64,
    pub end: f64,
}

/// The words of every stretch, on the clock of the recording.
pub fn words(heard: &Value) -> Vec<Timed> {
    let mut words: Vec<Timed> = Vec::new();
    for region in heard["regions"].as_array().into_iter().flatten() {
        let offset = region["start"].as_f64().unwrap_or(0.0);
        let close = region["end"].as_f64().unwrap_or(offset) - offset;
        let chunks = region["chunks"].as_array().map_or(&[][..], Vec::as_slice);
        let first = words.len();
        for (index, chunk) in chunks.iter().enumerate() {
            let text = chunk["text"].as_str().unwrap_or_default();
            let start = chunk["timestamp"][0].as_f64().unwrap_or(0.0);
            // Whisper may give no end: the next start then, or that of the stretch.
            let end = chunk["timestamp"][1]
                .as_f64()
                .or_else(|| chunks.get(index + 1)?["timestamp"][0].as_f64())
                .unwrap_or(close)
                .clamp(start, close.max(start));
            let trimmed = text.trim();
            if trimmed.is_empty() {
                continue;
            }
            let punctuation = trimmed.chars().all(|c| "?!:;»…".contains(c));
            // Without a space in front, a chunk goes on with the word: « Aujourd » « 'hui ».
            if words.len() > first && (!text.starts_with(' ') || punctuation) {
                if let Some(last) = words.last_mut() {
                    if text.starts_with(' ') {
                        last.text.push('\u{a0}');
                    }
                    last.text.push_str(trimmed);
                    last.end = offset + end;
                }
            } else {
                words.push(Timed {
                    text: trimmed.to_owned(),
                    start: offset + start,
                    end: offset + end,
                });
            }
        }
    }
    words
}

/// Brings back to the edge of a silence a word Whisper starts or ends inside it.
pub fn snap(words: &mut [Timed], heard: &Value) {
    for pause in heard["pauses"].as_array().into_iter().flatten() {
        let (Some(begin), Some(stop)) = (pause[0].as_f64(), pause[1].as_f64()) else {
            continue;
        };
        for word in words.iter_mut() {
            if begin <= word.start && word.start < stop && stop < word.end {
                word.start = stop;
            }
            if word.start < begin && begin < word.end && word.end <= stop {
                word.end = begin;
            }
            // A word over the whole silence keeps the side it overflows the most.
            if word.start < begin && stop < word.end {
                if word.end - stop >= begin - word.start {
                    word.start = stop;
                } else {
                    word.end = begin;
                }
            }
        }
    }
}

fn sentence_ends(word: &str) -> bool {
    word.ends_with(['.', '?', '!', '…'])
}

/// Two balanced lines, without parting the thousands of a number.
fn wrap(text: &str) -> Vec<&str> {
    if text.chars().count() <= LINE {
        return vec![text];
    }
    let digit = |c: Option<char>| c.is_some_and(|c| c.is_ascii_digit());
    text.match_indices(' ')
        .map(|(at, _)| (&text[..at], &text[at + 1..]))
        .filter(|(left, right)| !(digit(left.chars().last()) && digit(right.chars().next())))
        .min_by_key(|(left, right)| left.chars().count().max(right.chars().count()))
        .map_or_else(|| vec![text], |(left, right)| vec![left, right])
}

fn joined(words: &[Timed]) -> String {
    let texts: Vec<&str> = words.iter().map(|word| word.text.as_str()).collect();
    texts.join(" ")
}

fn split(words: &[Timed], ends: impl Fn(&[Timed], &Timed) -> bool) -> Vec<&[Timed]> {
    let mut groups = Vec::new();
    let mut first = 0;
    for index in 1..words.len() {
        if ends(&words[first..index], &words[index]) {
            groups.push(&words[first..index]);
            first = index;
        }
    }
    if !words.is_empty() {
        groups.push(&words[first..]);
    }
    groups
}

/// The sentences, also parted by the long pauses.
pub fn segments(words: &[Timed]) -> Vec<Timed> {
    split(words, |current, next| {
        let last = &current[current.len() - 1];
        sentence_ends(&last.text) || next.start - last.end >= PAUSE
    })
    .into_iter()
    .map(|group| Timed {
        text: joined(group),
        start: group[0].start,
        end: group[group.len() - 1].end,
    })
    .collect()
}

/// Subtitles of two lines at most, their lines parted by a line feed.
pub fn cues(words: &[Timed]) -> Vec<Timed> {
    let groups = split(words, |current, next| {
        let last = &current[current.len() - 1];
        let text = format!("{} {}", joined(current), next.text);
        next.start - last.end >= PAUSE
            || sentence_ends(&last.text)
            || next.end - current[0].start > LONGEST
            || wrap(&text).iter().any(|line| line.chars().count() > LINE)
    });
    groups
        .iter()
        .enumerate()
        .map(|(index, group)| {
            let start = group[0].start;
            let end = group[group.len() - 1].end;
            let following = groups.get(index + 1).map_or(f64::MAX, |next| next[0].start);
            Timed {
                text: wrap(&joined(group)).join("\n"),
                start,
                // One second on screen at least, without overlapping the next.
                end: end.max(start + 1.0).min(following.max(end)),
            }
        })
        .collect()
}

fn stamp(seconds: f64, separator: char) -> String {
    let ms = (seconds.max(0.0) * 1000.0).round() as u64;
    format!(
        "{:02}:{:02}:{:02}{separator}{:03}",
        ms / 3_600_000,
        ms / 60_000 % 60,
        ms / 1000 % 60,
        ms % 1000
    )
}

pub fn srt(cues: &[Timed]) -> String {
    cues.iter()
        .enumerate()
        .map(|(index, cue)| {
            let (start, end) = (stamp(cue.start, ','), stamp(cue.end, ','));
            format!("{}\n{start} --> {end}\n{}\n\n", index + 1, cue.text)
        })
        .collect()
}

pub fn vtt(cues: &[Timed]) -> String {
    let body: String = cues
        .iter()
        .map(|cue| {
            let (start, end) = (stamp(cue.start, '.'), stamp(cue.end, '.'));
            // In VTT these three open a tag or an escape.
            let text = cue
                .text
                .replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;");
            format!("{start} --> {end}\n{text}\n\n")
        })
        .collect();
    format!("WEBVTT\n\n{body}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn word(text: &str, start: f64, end: f64) -> Timed {
        Timed {
            text: text.into(),
            start,
            end,
        }
    }

    #[test]
    fn pieces_are_joined_placed_on_the_clock_and_given_an_end() {
        let chunk = |text: &str, start: f64, end: Option<f64>| json!({ "text": text, "timestamp": [start, end] });
        let heard = json!({ "regions": [
            { "start": 0.0, "end": 2.0, "chunks": [chunk(" Aujourd", 0.0, Some(0.5)), chunk("'hui", 0.5, Some(0.75)),
                chunk(" vraiment", 0.75, None), chunk(" ?", 1.25, Some(1.5))] },
            { "start": 10.0, "end": 11.0, "chunks": [chunk(" Oui.", 0.25, None)] },
        ] });
        assert_eq!(
            words(&heard),
            [
                word("Aujourd'hui", 0.0, 0.75),
                word("vraiment\u{a0}?", 0.75, 1.5),
                word("Oui.", 10.25, 11.0)
            ]
        );
    }

    #[test]
    fn a_word_over_a_silence_returns_to_its_edge() {
        let mut list = [
            word("fin", 0.5, 1.4),
            word("Il", 1.5, 3.2),
            word("long", 0.9, 3.5),
        ];
        snap(&mut list, &json!({ "pauses": [[1.0, 3.0]] }));
        assert_eq!(
            list,
            [
                word("fin", 0.5, 1.0),
                word("Il", 3.0, 3.2),
                word("long", 3.0, 3.5)
            ]
        );
    }

    #[test]
    fn cues_stay_readable_and_never_overlap() {
        let text = "Vous gagnez 2 850 euros par mois et vous mettez de côté une partie \
            pour vos vacances et les imprévus de la maison. Bien.";
        let list: Vec<Timed> = text
            .split(' ')
            .enumerate()
            .map(|(index, text)| word(text, index as f64 * 0.3, index as f64 * 0.3 + 0.3))
            .collect();
        let found = cues(&list);
        assert!(found.len() > 2);
        for (index, cue) in found.iter().enumerate() {
            assert!(cue.text.lines().count() <= 2, "{}", cue.text);
            assert!(
                cue.text.lines().all(|line| line.chars().count() <= LINE),
                "{}",
                cue.text
            );
            assert!(cue.end - cue.start <= LONGEST + 0.001);
            assert!(!cue.text.contains("2\n850"));
            if let Some(next) = found.get(index + 1) {
                assert!(cue.end <= next.start + 0.001);
            }
        }
        assert_eq!(found.last().unwrap().text, "Bien.");
        assert_eq!(segments(&list).len(), 2);
        assert!(cues(&[]).is_empty());
    }

    #[test]
    fn srt_and_vtt_differ_as_their_formats_do() {
        let cues = [word("Moins de 5 % <ici> & là", 3661.5, 3662.25)];
        assert_eq!(
            srt(&cues),
            "1\n01:01:01,500 --> 01:01:02,250\nMoins de 5 % <ici> & là\n\n"
        );
        assert_eq!(
            vtt(&cues),
            "WEBVTT\n\n01:01:01.500 --> 01:01:02.250\nMoins de 5 % &lt;ici&gt; &amp; là\n\n"
        );
    }
}
