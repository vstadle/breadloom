# BreadLoom

An editor for electronic circuits that runs in the browser (React, TypeScript, SVG). It shows two views of the same circuit:
the schematic, with standard IEC symbols, and the wiring, with real parts on a breadboard. A change in one is carried over
to the other.

There is no account and no server: schematics are saved in the browser. To move one to another computer, export it as a
`.json` backup and open it there. The interface is in French.

## Features

- **Two views in sync:** « Schéma » for the symbols, « Câblage » for the breadboard.
- **Over 2,300 illustrated parts**, plus boards and modules drawn for this project: Raspberry Pi 5 and Pico, ESP32, Arduino
  Uno, sensors, an OLED screen, a servo…
- **Circuit checks as you draw:** short circuits, 5 V on a 3.3 V pin even through a resistor, reversed supplies, grounds that
  aren't joined, two devices at the same I2C address, modules without power… Click an alert to see where it is, or ignore it
  for good. No alert means that nothing known is wrong, not that everything is right: check your circuit before you power it.
- **Simulation (« Simuler »):** steady-state voltages and currents. LEDs light up, and the current runs in the wires in its
  real direction, faster when it is stronger. Set each GPIO to high, low or input, press the buttons, and when a LED stays
  off, the panel says why and offers to light it. Values are typical ones; parts without an electrical model are listed.
- **Layers and groups:** show one part of a circuit alone or with the rest faintly behind, and move grouped wires together.
- **Export (« Exporter »):** A4 PDF, PNG or SVG of the current view, a `.kicad_sch` schematic for KiCad 8 or later with its
  symbols, and a `.json` backup that can be opened again.
- **Keyboard only, if you like:** everything can be drawn without a mouse. Press `?` for the shortcuts.
- **Light and dark themes, and animations,** follow the settings of your system. Animations can be turned off in the help.

## Getting started

```bash
pnpm install
pnpm dev        # http://localhost:5173
```

Keep port 5173: browsers store data per address, so your schematics would not show up on another port.

| Command | What it does |
| :--- | :--- |
| `pnpm build`, then `pnpm preview` | Builds the production version in `dist/` and serves it. Animations are smoother than with `pnpm dev` |
| `pnpm typecheck`, `pnpm lint` | Types and code rules |
| `pnpm test` | Unit tests. The simulation is compared with ngspice and the export with KiCad, when they are installed |
| `pnpm e2e`, `pnpm e2e:firefox` | Browser tests, in the Chrome or Firefox installed on your machine |

`pnpm e2e:built` runs the browser tests on the application as it is put online: built, with the security policy of its page.

Before a push to `main`, Git checks the types, the rules, the calculations and the build, and sends nothing if one of them fails
(`.githooks/pre-push`, put in place by `pnpm install`). GitHub then runs all the checks, those in the browser too
(`.github/workflows/`).

## Putting it online

It is a set of plain files: `pnpm build` writes them in `dist/`. `vercel.json` holds what Vercel needs to know, so that importing
the repository there is enough: no setting to change. Each push to `main` is then built, and goes online once the `Code` and
`Application` checks of GitHub have passed, if they are required in the Deployment Checks of the project.

- **Don't change the address once people use it.** Their schematics are saved by their browser for that address only.
- **Never remove nor redraw a file of `public/library/`:** saved schematics refer to them.
- **On another host,** send the headers of `vercel.json` too, and `404.html` for what doesn't exist. `pnpm preview` answers the same way.

Found a flaw? [SECURITY.md](SECURITY.md) says how to report it in private.

## Code layout

- `src/core/`: model and calculations, without React. `nets.ts` is the only definition of "connected".
- `src/catalog/`: parts and their symbols, described as data.
- `src/parts/`: every part, each described in one place: the basic ones (`basics.ts`), boards and modules (ESP32, Pico,
  RC522…) with their sources.
- `src/editor/`, `src/ui/`: drawing sheets and interface. `useGestures.ts` holds the gestures of both sheets, `cursor.ts` runs
  them from the keyboard.
- `src/wiring/`: breadboard view. `footprints.ts` (legs of a part, wherever it comes from), `nets.ts` (what the breadboard
  and the wires join), `sync.ts` (keeps both views in agreement), `art.tsx` (drawings).
- `src/layers/`: layers and groups of wires (`groups.ts`). `seen.ts` tells what is visible, hidden or faint; the circuit
  itself stays whole.
- `src/checks/`: circuit checks. `circuit.ts` (what the pins and the names say of the voltages), `issues.ts` (one function per
  family of rules), `computed.ts` (those that take a calculation).
- `src/simulation/`: voltages and currents. `solver.ts` (calculation), `models.ts` (electrical values of the parts),
  `bench.ts` and `simulate.ts` (from the schematic to the calculation), `explain.ts` (why a LED is off), `flow.ts` (current in
  each wire).
- `src/motion/`: animations. The rules and rhythms are in `motion.ts`; everything is immediate when they are turned off.
- `src/store/`: state, history, saving.
- `src/export/`: PDF, PNG and SVG files. `drawing.tsx` reuses the drawing of the screen, `page.ts` lays out the page and the
  credits, `kicad.ts` writes the KiCad schematic.
- `src/library/`: search in the parts library, reading of Fritzing parts (`convert.ts`), import of `.fzpz` files.
- `src/sensorNode.testing.ts`: a whole circuit that the tests begin with. The application has no example to show.

## Parts library

`public/library/` holds over 2,300 illustrated parts taken from the Fritzing and Adafruit libraries, under CC BY-SA 3.0 (see
[`public/library/README.md`](public/library/README.md)). To update it, download both repositories, then run:

```bash
node tools/build-library.ts <fritzing-parts folder> <Fritzing-Library folder>   # about a minute, needs Chrome
```

The basic parts and the modules of `src/catalog/` and `src/parts/` are drawn for this project and are not covered by that
license.

## License

- Code: MIT, see [`LICENSE`](LICENSE).
- Barlow font in `src/export/fonts/`: SIL Open Font License, see [`OFL.txt`](src/export/fonts/OFL.txt).
- Drawings in `public/library/`: CC BY-SA 3.0, see [`public/library/README.md`](public/library/README.md). The MIT license
  does not cover them.
