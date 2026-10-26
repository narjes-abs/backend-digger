# UI exploration notes

## Tooling used

- The **taste-skill** Claude Code skill (`design-taste-frontend`, from `github.com/Leonxlnx/taste-skill`).
  Install: `npx skills add https://github.com/Leonxlnx/taste-skill --skill "design-taste-frontend"`, then link it
  into `~/.claude/skills/` (the installer puts it in `~/.agents/skills/`). Needs Node 22+ and Chrome/Edge/Chromium.
- It deals style directions, builds pages, and checks them with a linter and a browser inspector.

## Themes tried for the login page

| Theme | Mood | Notes |
| --- | --- | --- |
| Framed sheet (light) | Calm, friendly | Tinted frame, white sheet, teal button |
| Data terminal (dark) | Focused, long sessions | Near-black, one thin accent line for selections |
| Achromatic ledger (light) | Neutral, serious | Black, white, grey, one small blue mark |

Working choice: Data terminal. Reason: the product is used for hours reading logs, reports and pipeline stages.

## Dashboard demo (overview screen)

The one question it answers: *can the index answer today, and where are the gaps?*

Blocks: index-run stages (import, parse, chunk, embed, index), "Ask the docs" with three purposes,
sources, logs, feature requests (APIs needed vs existing), queries per day, and a developer menu in the rail.

Checks run: linter 0 fail; inspector 0 fail, 1 warning (a blank band in the search card).

## Not done

- Only the overview screen exists; rail items are placeholders.
- Tablet layout measured but not reviewed by eye.
- Failure, loading and empty states are not built.
