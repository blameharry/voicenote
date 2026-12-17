# VoiceNote landing page Implementation Plan

**Goal:** static showcase page at blameharry.github.io/voicenote/ plus an agent-facing SETUP.md.
**Architecture:** `site/index.html` (inline CSS/JS, no build), deployed by `.github/workflows/pages.yml`, which copies `docs/demo.gif` into the artifact.
**Spec:** `docs/superpowers/specs/2026-12-17-landing-page-design.md`

## Global Constraints
- No em/en dashes anywhere. No backend, no dependencies.
- Palette: orange `#e4532b`, ink `#1c1b17`, cream `#faf8f2`, rule `#dad5c8`, muted `#6b665c`.
- Prompt text: `Set up VoiceNote on my Mac by following https://github.com/blameharry/voicenote/blob/main/SETUP.md`

## Review Focus
- Copy button works on file:// and https (fallback: select text if clipboard API fails).
- Page readable at 375px wide.
- GIF path resolves under `/voicenote/` subpath (relative `demo.gif`).
- SETUP.md never asks the agent to write the Groq key to a file.
- Hotkey described as hold to record, release to transcribe.

### Task 1: SETUP.md + README links
- [ ] Write `SETUP.md` (prereqs, clone, Keychain key, build, launch, verify `curl -sf localhost:3898`, permissions, hotkey test).
- [ ] README: link page and SETUP.md near the top.

### Task 2: Page + workflow
- [ ] `site/index.html` per spec layout.
- [ ] `.github/workflows/pages.yml`: checkout, `cp docs/demo.gif site/`, configure-pages, upload `site`, deploy.
- [ ] Verify: open locally, check copy button and 375px layout; push; one `gh run list` check; curl the live URL.
