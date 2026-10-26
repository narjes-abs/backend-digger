# draw.io style guide for project diagrams

Influenced by the owner's reference screens: packaged categories (containers), nested parts, labelled arrows,
numbered stage columns, a legend. Files are uncompressed draw.io XML (`<mxfile><diagram><mxGraphModel><root>...`).

## Containers (one per category / package)
- `swimlane;startSize=26;rounded=1;arcSize=6;html=1;fontStyle=1;fontSize=13;` with fill/stroke from the palette.
- Children are placed inside with `parent="<container id>"` and coordinates relative to the container.
- Optional numbered badge above a column: `ellipse;fillColor=<stroke>;fontColor=#ffffff;fontStyle=1;` size 36x36.

## Palette (fill / stroke), one meaning each
- Blue `#dae8fc / #6c8ebf`: user, UI, input
- Purple `#e1d5e7 / #9673a6`: controllers, API, agent / LLM
- Green `#d5e8d4 / #82b366`: processing, workflows, retrieval
- Orange `#ffe6cc / #d79b00`: models and external services (embedding model, LLM provider)
- Yellow `#fff2cc / #d6b656`: prompts, rules, notes
- Red `#f8cecc / #b85450`: errors, guards, safety
- Grey `#f5f5f5 / #666666`: storage, infrastructure, observability (dashed stroke for optional / later)

## Cards (inside containers)
- `rounded=1;whiteSpace=wrap;html=1;arcSize=14;fontSize=12;` with a slightly stronger fill of the container colour.
- Value: `<b>Name</b><br/>detail line<br/><font color="#555">S1</font>` . The last line is the slice tag: S1..S6 or Later.
- Items that are Later: `dashed=1;` and grey text.
- Storage: `shape=cylinder3;boundedLbl=1;size=10;`.

## Edges
- `edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;endArrow=block;endFill=1;strokeWidth=1.5;` coloured like the source category.
- Label edges with what flows: `value="query vector"`, `"top-k chunks"`, `"events"`. Dashed (`dashed=1;`) for optional/async/loop.
- Connect a card only to what it really feeds. No decorative links.

## Page
- Title text at top (`text;fontSize=22;fontStyle=1;`) plus a grey subtitle line.
- A small legend box bottom-right: slice tags S1..S6 / Later meaning; colours meaning.
- Left-to-right reading order. Keep everything inside x 0..1400.
