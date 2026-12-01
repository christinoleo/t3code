---
name: show-proof
description: Capture, show, and publish UI proof (screenshots or video of the tested UI) tied to acceptance criteria. Use when verification involves a visible UI change, or when full-send, full-stop, or verify reaches UI proof.
---

# Show proof

Proof is media of the real tested UI showing the action and the observed result against an accepted criterion. Mockups, generated images, staged shots, and `html_render` are not proof.

## Capture

- A static visual change gets before and after screenshots. Behavior that depends on order, timing, or interaction gets a short video.
- Use T3 Code's `preview_*` tools first (see [verify](../verify/SKILL.md#which-browser)), or the current harness browser tools with task-owned tabs. Start the app with the repo's documented local runtime. Record video only with a supported tool; otherwise report the temporal proof missing, name the fallback, and ask only if it changes the verdict.
- Take the before view from real pre-change UI, or mark it unavailable.
- Keep failing captures.
- Capture narrowly; mask secrets and private data without hiding the evidence. Strip auth query strings and tokens from URLs.

Keep originals in a scratch or evidence folder outside the repo, uncommitted and kept past cleanup. Record per artifact the criterion, tested head (after merge: merge commit and artifact source), environment, sanitized URL, and result. Reuse a capture only while its head and source still match.

## Show

Embed each image and video in the reply with Markdown and its absolute path. A path alone does not show it. Images posted elsewhere are PNG files.

## Publish

Only the caller with publication authority writes to the PR; helpers and reviewers return artifacts. Upload through a supported path, such as the PR page's file input in the browser, or a repo-accepted accessible location; never local paths or guessed URLs. Edit one evidence comment in place, and leave the PR body, approvals, labels, and merge state alone. Confirm each link renders on the PR. Without a working upload path, show the media locally and report the attachment pending.

A mismatch between proof and criterion is a finding for the caller's review or fix flow.
