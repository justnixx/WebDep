# Sketchbook site: design note

**Intent.** Show visitors what WebDep is by letting them watch a site being sketched, designed, coded and put live on their own server as they scroll. The page must make them want to install the panel.

**Goals**
- Every scroll step builds something, and scrolling back undoes it.
- All claims match the panel (`develop`). Panel drawings follow the current panel look: charcoal, top navigation, colour-washed cards.
- Install command and live demo are always one click away.

**Not goals.** An agency site, invented customers, a contact form (GitHub Pages is static), or changes to the demo panel itself.

**Approaches**
1. *Agency site from the brief.* Rejected: WebDep is a server panel.
2. *Restyle the old page.* Cheap, but it has no story.
3. *New sections on the same stack, demo kept.* **Chosen.** Adds only GSAP and fonts.

**How it works**
- Scroll scenes use GSAP ScrollTrigger with `scrub`. Long scenes use `position: sticky`, so there are no pin spacers to break on resize.
- The markup is always the finished page. Animations run *from* the rough state, so reduced motion simply shows the result.
- Drawings are SVG. `src/lib/rough.ts` makes the wobbly lines from a seed, so they never change between renders.
- The live coding preview renders the lines typed so far inside a shadow root. It is not a recording.

- In the hero the pencil draws the panel, crayons colour it in and cut-out pieces (`PIECES`) drop into place. A paintbrush then reveals the panel through an SVG mask (`PaintMask`).
- `src/lib/pencil.ts` moves a tool along each line as it is drawn, in both directions.
- In the doodle story, every typed line of code puts one real part of the page in place (`data-part`).
- Dark theme: the desk goes dark, drawings stay on lit paper (`.lit` in `index.css`). It follows the computer until the visitor picks one.

- Every finished line (or file, in the live deploy section) leaves the editor as a small sheet (`FileChip`) and lands on the board, where its piece appears.

- Cartoon people are plain SVG (`Gamer`). The block world (`BlockWorld`) is made up and uses no game's artwork.

- The globe (`Globe`) is a canvas drawn with `d3-geo` and the public-domain Natural Earth coastlines from `world-atlas`. It is loaded on demand and rests when out of view.

- The page shows the panel, it does not teach web design. `Doodle`, `Deploy`, `Roadmap` and `GameNight` are kept in `src/sections/` but are not on the page.
- `src/components/panel/` holds the panel's screens as live HTML, in the words and colours of `develop`. Every screen gets `p`, its own share of the scroll, and has no timers.
- `Reach` has one pinned scene per access setting. `ReachDiagram` draws them all from `p`, side by side or stacked for phones, and matches the panel's "Who can reach the port".
- `Install` shows one command and its menu. `InstallerTerminal` plays one install (option 1) from `p`, the other options only show in the menu; the words live in `data/installer.ts` and must match `install.sh` and `start.sh`.
- Pinned scenes run through `useScene`: it smooths fast scrolls, glides the stage in and out, and gives a value that goes on past 1 during the hold, for what never stops moving.
- Pinned scenes end at `SCENE_END`, so the finished picture stays for `HOLD` screens of scroll before the page moves on. Make a track that much longer.
- Sections out of view get `data-offscreen` (`useSections`), which pauses their endless animations.
- `src/lib/motion.ts` decides if the page moves: the device's setting, or the visitor's choice from the button in the hero or footer.

**Sections:** hero, the panel, isolation, access, passkeys, hosted apps, network access (localhost only, chosen IPs, everyone), many servers, also in the box, install.
