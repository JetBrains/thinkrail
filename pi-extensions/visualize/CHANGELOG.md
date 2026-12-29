# @thinkrail/pi-visualize

## 0.3.1

### Patch Changes

- [#1856](https://github.com/thinkrail/thinkrail/pull/1856) [`cd9be56`](https://github.com/thinkrail/thinkrail/commit/cd9be56fc31fe50b39382805be312c61faac624c) Thanks [@Mark-Life](https://github.com/Mark-Life)! - The source repository moved to https://github.com/thinkrail/thinkrail. The package's repository and issue
  links now point there.

## 0.3.0

### Minor Changes

- [#1358](https://github.com/thinkrail/thinkrail/pull/1358) [`048f833`](https://github.com/thinkrail/thinkrail/commit/048f83344d2ea16e1d89c754b7d8783cc7c2cd0e) Thanks [@danyaberezun](https://github.com/danyaberezun)! - Hosts can keep what the tool draws: `createVisualizeExtension({ saveVisualization })` receives each diagram
  or comparison's markdown with the session's `cwd` and returns where it saved it, and the tool result then
  names that path for the model. Saving is best effort — a saver that throws never fails the tool — and file
  previews are never saved, since they already are files.

## 0.2.1

### Patch Changes

- [#1162](https://github.com/thinkrail/thinkrail/pull/1162) [`c469b72`](https://github.com/thinkrail/thinkrail/commit/c469b724025b4e3f0719a701ffa74b4d2fe60812) Thanks [@rsolmano](https://github.com/rsolmano)! - The pi.dev gallery now shows a short terminal demo of each package, and the package description names
  ThinkRail as an example host.

- [#1160](https://github.com/thinkrail/thinkrail/pull/1160) [`28afe77`](https://github.com/thinkrail/thinkrail/commit/28afe774249030fc2df23c7d367f58fc0135ac55) Thanks [@rsolmano](https://github.com/rsolmano)! - Builds the `type` parameter's string enum with TypeBox instead of pi-ai's `StringEnum`, which is a
  pi-schema schema since pi 1.5.0, and drops the `@earendil-works/pi-ai` peer dependency the package no
  longer imports.

## 0.2.0

### Minor Changes

- [#784](https://github.com/thinkrail/thinkrail/pull/784) [`bbb0e30`](https://github.com/thinkrail/thinkrail/commit/bbb0e3079a1b92080af5c87557a05125e3aafcfb) Thanks [@rsolmano](https://github.com/rsolmano)! - Add `type: "file"` to `visualize`: show an existing workspace file rendered by its type, or a
  before/after diff of two files via `before` — the way to put a UI mockup in front of the user. Hosts can
  inject a `checkFile` validator and a `scratchDir` that the tool's prompt guideline points mockups to; the
  terminal prints the paths.

## 0.1.0

### Minor Changes

- [#597](https://github.com/thinkrail/thinkrail/pull/597) [`a9d8eba`](https://github.com/thinkrail/thinkrail/commit/a9d8eba344de04d2f03058c38599a2971733e1ec) Thanks [@rsolmano](https://github.com/rsolmano)! - First release: the `visualize` tool for vanilla pi — mermaid diagrams and option comparisons with
  box-drawing rendering in the terminal and a pluggable `validateMermaid` seam.
