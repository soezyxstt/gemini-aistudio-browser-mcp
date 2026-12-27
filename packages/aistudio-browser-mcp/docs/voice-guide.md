# Voice and expression guide (AI Studio, Audio page)

Checked on 23 December 2026. Each statement is marked with one of two sources:

- **[docs]** Google's official documentation: https://aistudio.google.com/docs/speech-generation (redirected from https://ai.google.dev/gemini-api/docs/speech-generation), https://aistudio.google.com/docs/models/gemini-3.8-flash-tts, https://aistudio.google.com/docs/models/gemini-3.8-flash-lite-tts
- **[page]** read directly from the speech editor at https://aistudio.google.com/generate-speech

## model

| Model | Tag format | Style per turn | Scene, Sample Context | Voices |
| --- | --- | --- | --- | --- |
| `gemini-3.8-flash-tts` | `<laugh>` | yes | no | 2,000+ with search |
| `gemini-3.8-flash-lite-tts` | `<laugh>` | yes | no | 2,000+ with search |
| `gemini-3.1-flash-tts-preview` | `[laughs]` | no | yes | 30 |
| `gemini-2.5-pro-preview-tts` | `[laughs]` | no | yes | not counted |

The table comes from [page]. All models above support one or two speakers [docs]. The 3.8 models accept 8,192 input tokens and 16,384 output tokens, at 25 tokens per second of audio [docs]. The language is detected from the text [docs].

## tags

Write tags inside the text, exactly where they should happen. Write them in English even when the text is in another language [docs].

**3.8 models, 40 tags from the "+ Expression" button [page], the same as the recommended list in [docs]:**

- Pauses: `<short pause>` `<long pause>`
- Laughter: `<laugh>` `<laughter>` `<chuckle>` `<chuckles>` `<giggle>` `<cackle>` `<snicker>`
- Breath: `<breath>` `<heavy breath>` `<exhales>` `<pant>` `<gasp>` `<sigh>` `<sighs>` `<phew>` `<yawn>`
- Sadness or pain: `<cry>` `<sob>` `<whimper>` `<moan>` `<groan>`
- Anger or annoyance: `<argh>` `<growl>` `<grr>` `<grunt>` `<hiss>` `<tsk>` `<pff>` `<snort>`
- Loud: `<shout>` `<scream>` `<shriek>` `<cheer>`
- Quiet: `<whispers>` `<whispering>`
- Body: `<cough>` `<throat-clearing>` `<sneeze>`

The grouping is ours, not Google's.

**3.1 and 2.5 models, 23 tags [page, read on 3.1]:** `[admiration]` `[adoration]` `[aggression]` `[agitation]` `[amusement]` `[anger]` `[annoyance]` `[awe]` `[confusion]` `[curiosity]` `[determination]` `[enthusiasm]` `[excitement]` `[frustration]` `[hope]` `[interest]` `[laughs]` `[negative]` `[nervousness]` `[neutral]` `[positive]` `[tension]` `[whispers]`

The sample text for these models also uses `[amused]`, which is not among the 23.

Tags outside the lists are not guaranteed. For 3.8, Google advises against tags for non-human sound effects such as applause [docs]. Tags in the wrong brackets for the model may be read aloud.

## style

Only available on the 3.8 models. A style covers a whole turn; a tag covers one point.

- Presets [page]: Whisper (soft whisper), Friendly (warm and neutral, small pauses), Narration (authoritative, rich modulation, dramatic pauses), Promote (high energy, stretched vowels), Podcast (calm and measured). Free text also works.
- Examples from [docs]: `cheerful and friendly`, `calm and relaxed`, `whispered urgently`, `out of breath`, `warm and enthusiastic`, `speaking rapidly`, `sarcastic`.
- The text is read as written. Put directions such as "say it sadly" in `style`, not in `text` [docs].
- Start without a style, then add a short phrase if needed. Long "Director's Notes" are not recommended for 3.8 [docs].

## pacing

- Speed: use style, for example `speaking slowly` or `speaking rapidly` [docs].
- Pauses: `<short pause>`, `<long pause>`; commas, `--` and `...` add natural hesitation [docs].
- Emphasis: write the key word in CAPITALS [docs].
- Accent, age and gender: choose a voice for it, do not write it in style [docs]. Search with `aistudio_list_voices` using the language, gender and pitch filters. A voice can read text in languages the page's filter does not list.

## voices

The 30 built-in studio voices and their character [docs]:

| Voice | Character | Voice | Character | Voice | Character |
| --- | --- | --- | --- | --- | --- |
| Zephyr | Bright | Puck | Upbeat | Charon | Informative |
| Kore | Firm | Fenrir | Excitable | Leda | Youthful |
| Orus | Firm | Aoede | Breezy | Callirrhoe | Easy-going |
| Autonoe | Bright | Enceladus | Breathy | Iapetus | Clear |
| Umbriel | Easy-going | Algieba | Smooth | Despina | Smooth |
| Erinome | Clear | Algenib | Gravelly | Rasalgethi | Informative |
| Laomedeia | Upbeat | Achernar | Soft | Alnilam | Firm |
| Schedar | Even | Gacrux | Mature | Pulcherrima | Forward |
| Achird | Friendly | Zubenelgenubi | Casual | Vindemiatrix | Gentle |
| Sadachbia | Lively | Sadaltager | Knowledgeable | Sulafat | Warm |

Both 3.8 models add a library of 2,000+ voices, for example Fola and Rami. Filters [page]: Language, Gender, Pitch, Style, Use case.

## two-speakers

- At most two speakers. Each turn becomes one block, and the page alternates speakers automatically [page].
- Do not write `Name:` inside the text [docs]. Set `speaker` on each turn.
- This tool merges consecutive turns from the same speaker, so they must share a style.
- The "Filler words" setting only appears with two speakers [page].

## examples

One voice:

```json
{ "turns": [{ "text": "Good morning. <short pause> Today we START from the basics.", "style": "warm and enthusiastic" }],
  "speakers": [{ "voice": "Sulafat" }] }
```

Two speakers:

```json
{ "speakers": [{ "name": "Ana", "voice": "Kore" }, { "name": "Ben", "voice": "Puck" }],
  "turns": [
    { "speaker": "Ana", "text": "Have you heard the news?", "style": "whispered urgently" },
    { "speaker": "Ben", "text": "<gasp> No! What happened?" }
  ],
  "settings": { "Temperature": 1.2 } }
```

Older model:

```json
{ "model": "gemini-3.1-flash-tts-preview", "scene": "Late-night radio studio",
  "turns": [{ "text": "[whispers] Keep it down. [laughs] Just kidding." }], "speakers": [{ "voice": "Charon" }] }
```

## music

Music uses `aistudio_generate_music`, not voice tags. According to https://aistudio.google.com/docs/music-generation: name the genre, instruments, tempo, mood and length ("a 2-minute song"); structure sections with `[Verse]`, `[Chorus]`, `[Bridge]`; timestamps such as `[0:00 - 0:10] Intro: ...` also work. `lyria-4` produces roughly 45 seconds to 5 minutes and, per the docs, is only available on the paid tier.
