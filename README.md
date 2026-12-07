# SOLO Virtus

*Strength. Discipline. Excellence.*

A personal hybrid-athlete performance app: workouts, nutrition, recovery check-ins, running, bodyweight and progress tracking. Built for one user, mobile and desktop.

**Live:** https://clutchsolo.github.io/solo-virtus/

## Current status

The live app is a single-file prototype (`index.html`). All data stays in your browser's local storage — **export a backup regularly** (Settings → Export all data). Nothing is sent to a server. A phased upgrade is planned; see [`docs/ROADMAP.md`](docs/ROADMAP.md).

## Run locally

Open `index.html` in a browser, or:

```
python -m http.server 8000
```

then visit http://localhost:8000.

## Documentation

- [`AGENTS.md`](AGENTS.md) — rules for AI assistants working on this repo
- [`docs/MASTER_SPEC.md`](docs/MASTER_SPEC.md) — requirements
- [`docs/HANDOFF.md`](docs/HANDOFF.md) — current progress and next steps
- Other specs in [`docs/`](docs/)

## Privacy

This repository is public. Personal records, photos and backup files must never be committed.
