# Process: stages, skills and stage reports

The project is worked in stages. Each stage may use several skills from different providers. Before moving
to the next stage we (1) sum up the findings of every skill used, and (2) write one stage report that
compares what each skill added. Only then do we start the next stage.

## Stages and candidate skills

Only skills that are installed are listed. "Try" means we run it in that stage and compare.

| # | Stage | Question it answers | Candidate skills (provider) |
| --- | --- | --- | --- |
| 1 | Explore | What does the project need? What are its leaves (the details under the main idea)? | `bmad-brainstorming`, `bmad-forge-idea`, `bmad-party-mode` (BMAD); `superpowers:brainstorming`; `mattpocock-skills:grilling`; `graphify` (concept graph of the course material) |
| 2 | Research | What do the course parts and outside sources say about each leaf? | `bmad-deep-recon` (BMAD); `mattpocock-skills:research`; `context7` docs lookup (LangChain, Streamlit) |
| 3 | Define | What exactly do we build, and what is out of scope? | `bmad-product-brief`, `bmad-prd`, `bmad-prfaq` (BMAD); `mattpocock-skills:domain-modeling` |
| 4 | Design | Architecture, data flow, UI | `bmad-architecture`, `bmad-ux` (BMAD); `mattpocock-skills:codebase-design`; `design-taste-frontend` (UI) |
| 5 | Plan | Ordered tasks sized for 20-25 hours | `bmad-agent-po` (BMAD, disabled) |
| 6 | Build | Working code with tests | `bmad-build` (BMAD); `superpowers:test-driven-development` |
| 7 | Review | Does it meet the course checklist? | `bmad-review`, `bmad-code-review` (BMAD); `superpowers:requesting-code-review`; `mattpocock-skills:code-review` |

## Gate between stages

A stage is finished only when:

1. Each skill's output is summed up in `docs/stages/NN-name/findings-<skill>.md` (3-10 lines each).
2. `docs/stages/NN-name/report.md` exists, using the template below.
3. The owner has read the report and chosen what carries into the next stage.

## Stage report template

```
# Stage N report: <name>

Goal of the stage: <one line>
Date: <date>   Skills used: <list>

## Findings that carry forward
<the decisions and ideas we keep, each with the skill that produced it>

## What each skill added
| Skill (provider) | New ideas / decisions it added | What others missed | Overlap with others | Time / effort | Verdict |
| --- | --- | --- | --- | --- | --- |

## Compared
<which skill was most useful for this stage and why; which was redundant>

## Open questions and risks

## Decision
<what goes into the next stage, and which skills to use there>
```

## Skill-set log

- Stage 1 started with BMAD (`bmad-brainstorming`, SCAMPER). It did not match the owner's taste, so BMAD was
  disabled (moved to `.claude/skills-disabled/`, restore by moving the folders back) and **pstack** was
  installed. Record why in the Stage 1 report: what BMAD added, and why it was dropped.
- **"vstack" = vertical slicing for implementation** (owner's term; a method, not an installable package). Stages 5-6
  build in thin end-to-end slices instead of layer by layer. Each slice works from the user's question to the
  answer in the UI, and is tested before the next one. Stage 5 (Plan) writes the slices; Stage 6 (Build) delivers one
  at a time. Skills that may support it (to compare, not yet tried): `principle-sequence-verifiable-units`
  (pstack), `bmad-agent-po` story slicing (BMAD, disabled).
- Disabled for this project (`.claude/settings.json`, `skillOverrides`): `superpowers:writing-plans`, `mattpocock-skills:tdd`.
