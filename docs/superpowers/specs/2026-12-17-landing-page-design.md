# VoiceNote landing page (short design)

**Intent:** a page that shows VoiceNote off (shareable on X). It is a showcase, not an installer. Setup happens through the repo, via a prompt the visitor hands to their AI agent.

**Goals:** demo GIF up top; explain hold ⌥⌘R, voice inbox, outbox; "give this prompt to your AI agent" block with a copy button; links to GitHub and X.
**Non-goals:** downloadable app, signing, install steps on the page.
**Anti-goals:** anything that looks like a product/business pitch; any backend.

**Approaches:**
1. Static `site/index.html` in the voicenote repo, deployed by a Pages workflow to `blameharry.github.io/voicenote/` (picked: ships with the app, matches resume-builder's setup).
2. A `voicenote/` folder in the blameharry.github.io repo (no settings change, but the page drifts from the app).

**Decided:**
- Style matches blameharry.github.io (cream/ink/orange, card shadows).
- `SETUP.md` at repo root, written as instructions for an AI agent: check prereqs (macOS 14+, Node 20+, Xcode CLT), clone, ask the user for the Groq key and store it in Keychain (never in a file), build, launch, verify `localhost:3898`, walk the user through mic/accessibility permissions and a hotkey test.
- The prompt: "Set up VoiceNote on my Mac by following https://github.com/blameharry/voicenote/blob/main/SETUP.md".
- README links to the page and SETUP.md.
- No build step; workflow copies `docs/demo.gif` into the artifact.
