# Film studio: notes for Claude Code

A local video editor. A Flask server (`studio/server.py`) serves a browser app on http://127.0.0.1:4747.
The user starts it with `Start the studio.command`. The user is not a developer: explain in plain words.

## Rules
- `project/project.json` holds the whole edit. Only the server writes it. Change it through the HTTP API below,
  never by editing the file while the studio runs.
- Never commit media or `project/`. `.gitignore` keeps them out.
- A Runway key goes in `.secrets/runway.key` (mode 600). Never print it or commit it.
- Speech to text runs on this Mac (`faster-whisper`). The footage never leaves the machine.

## The API
- `GET /api/project` the whole project. `GET /api/section/<name>` one section with its `rev`.
- `PUT /api/section/<name>` with `{"rev": <rev you read>, "value": ...}`. A stale `rev` gets HTTP 409.
  Sections: film, scenes, cast, clips, sounds, images, cuts, overlays, audio, moments, rulings, inbox, log, aleph.
- `POST /api/log {"who":"claude","text":"..."}` shows in "What happened".
- The inbox: the "Ask Claude" bar writes a request into `inbox`. When the user says "check the inbox",
  read it, do the work, set the item's `status` to `done`, write `reply`, and save `inbox`.
- A proposal is a cut with `"proposed": true`. Generated files go in `generated/` and are listed in a moment's `files`.
- Overlay: `{id, kind: "nametag"|"screen"|"calendar"|"subtitle", title, anchor: {cut}|{line}, offset, dur, file}`.
- Sound: `{id, kind: "music"|"sfx"|"voice", title, anchor: {cut}|{line}|{film:true}, offset, gain, file}`.
- `film.language` is the speech-to-text language (`he` by default). `film.theme` is the editor theme.

## Themes
- Colours: tokens on `:root` in `studio/web/app.css`, one block per `[data-theme="..."]`.
- The list and the progress-row shape: `studio/web/js/themes.js`. To add a theme, add a CSS block and one line there.
- A theme changes the editor only. `studio/web/text.html` draws render text and loads no theme.

## Files
`studio/server.py` routes and the job queue. `studio/store.py` the project file (a blank project on first start).
`studio/media.py` ingest. `studio/render.py` cut list to film. `studio/transcribe.py` speech to text.
`studio/aleph.py` the optional Runway Aleph round trip. `studio/web/` the screen.
