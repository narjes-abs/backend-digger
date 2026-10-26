# Graph view: design language (from the owner's reference screens)

Reference images: `design/reference/graph-ui-1.webp` (overview), `graph-ui-2.webp` (focus), `graph-ui-3.webp` (detail).
They show a policy-analysis product. We borrow the interaction pattern and the visual language, not its content,
and re-colour it blue. Covers spec to-do item 1 (`spec-todo.md`).

## What the three screens show

1. **Overview: a galaxy of nodes.** One large hub node with radial rays, category nodes as glowing spheres with a
   name and a percentage badge, small numbered satellites (counts) joined by dotted lines. Node size = weight.
2. **Focus: one node opened.** The selected node moves left as a focal orb with a small status line ("GAPS 12" and a
   health bar). Its related groups fan out as 5 count cards (icon, big number, label) on curved connectors; the
   active group is highlighted.
3. **Detail: the next level fans out.** The active group's items spread along an arc, each with a truncated name,
   a gaps count and a 3-segment status meter. A right panel shows the selected item: title, status tag, last
   update, "Explore details", one headline metric with a small bar histogram, a 2x2 grid of count tiles, and an
   insight card.

Shared frame on all three: top-left brand; a centred toolbar (switch network/hierarchy view, zoom in/out, filter
with a badge count, sort with a badge count, add); top-right primary action, theme toggle, search, avatar;
bottom: a metric strip, then a rounded ask bar ("Ask a question...") with send button and two chips under it
(agent, analysis); a floating insight panel ("RI Analysis") with severity-coloured cards, a collapse control and
close; a thin playback/progress bar at the very bottom (video-demo artefact, ignore).

## Mapping to our product

| Reference | Our meaning |
| --- | --- |
| Hub node | The domain or the selected feature/question |
| Category spheres with % | Sources, documents, APIs, features; % = coverage or freshness |
| Numbered satellites | Chunk or endpoint counts |
| Focal orb with GAPS | A feature with missing APIs; gaps = needed minus existing |
| 5 count cards | Groups for the selected node: Endpoints, Services, Docs, Missing APIs, Sources |
| Fan-out arc of items | Endpoints / passages with a 3-segment meter (exists, partial, missing) |
| Right detail panel | Selected item, its sources, the RAG answer with citations |
| Metric strip | Index health: coverage, documents, answer time, answers with a source |
| Ask bar + chips | The chat input; chips for mode (APIs a feature uses / needs) |
| "RI Analysis" cards | Insights: failed sources, stale repos, critical gaps |

## Visual language, in blue

Dark, deep blue instead of the reference's teal-green. Glass panels over a soft radial glow, thin glowing lines,
spheres with a light core and a halo. Status colours stay red / amber / green, used only for status.

```css
:root {
  --ground:   #050b16;                 /* page */
  --glow:     #0b2545;                 /* radial light behind the graph */
  --panel:    rgba(13, 27, 46, .72);   /* glass panels, with blur */
  --panel-edge: rgba(92, 200, 255, .18);
  --text:     #eaf4ff;
  --muted:    #8aa4c0;
  --accent:   #3aa0ff;                 /* selection, links, buttons */
  --accent-2: #5cc8ff;                 /* highlights, active card edge */
  --hub:      #cfe9ff;                 /* hub core */
  --node-a:   #5cc8ff;                 /* node families: size and ring style carry meaning, hue stays in blue */
  --node-b:   #2f7de0;
  --node-c:   #9bb8d6;
  --ok: #3fc07a;  --warn: #e0ae4b;  --bad: #ef6b82;
}
```

No violet or indigo. Category differences come from size, ring style and icon, not from many hues.

## Behaviour to copy

- Click a node: it slides left as the focal orb, its groups fan out (animated curved connectors).
- Click a group: its items fan out along an arc; the right panel fills with the selected item.
- Filter and sort show a count badge when active.
- The ask bar is always at the bottom and keeps the current node as context ("asking about: X").
- Insight panel is collapsible and dismissible; severity colours the card edge.

## Conflicts and decisions to make

⚠️ This look (glow, glass, gradients) breaks the `design-taste-frontend` house rules used for the dashboard demo
(no glow, no glass, no gradients). Proposed split, owner to confirm:

- **Graph canvas and its overlays:** this reference style.
- **Everything else (tables, logs, reports, settings):** the calmer Data terminal style from `design/dashboard/`,
  recoloured to the same blue tokens so the two feel related.

⚠️ Performance and library are unverified. Candidates to compare when the stage starts: d3-force with canvas
(custom, full control of the glow look), React Flow (node cards and curved edges), Sigma.js (large graphs).

## Where it fits in the plan

Not part of the first slice. Backlog item after stage 3 (core runs): the graph view reads the same event contract
plus one new data shape, `graph` (nodes, edges, groups), to be added to `contract.md` when the stage is planned.
