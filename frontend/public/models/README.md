# Spidey (Jarvis) stage models

The `/jarvis` background is a **comic-book panel**: flat Ben-Day halftone,
radiating action lines and a thick ink border, with Spider-Man standing in the
middle of it. It loads ONE GLB from this folder:

1. **`spidey.glb`** — a low-poly (~1.9k tri, 449 KB) comic Spider-Man. Its
   materials use `KHR_materials_unlit`, so three.js builds them as
   `MeshBasicMaterial`: **the comic shading is painted into the texture**, and
   the stage therefore has **no lights, no IBL, no tone mapping and no shadow
   map at all**. Adding any of those only muddies flat art.

   The model is **static** — no skeleton, no morph targets, no animations. That
   means **no lip sync is possible**. Everything on screen is procedural
   instead (`components/jarvis/holoRenderer.js`): breathing squash/stretch, a
   slow sway, a turn toward the pointer, and — while speaking — an energy value
   that flares the action lines, tightens the halftone screen and gives a
   per-syllable scale pulse. The ink outline is an inverted hull (a second copy
   of each mesh, `BackSide`, normals extruded in **view** space); without it a
   mesh this low-poly reads as flat clip art.

Framing, colors and feel are the `CHAR`/`CAM`/`PANEL` tunables at the top of
`components/jarvis/holoRenderer.js`. The panel palette is copied from the
Spidey Tracker skin tokens in `app/globals.css` — keep them in sync.

Legacy files, no longer loaded: `ice.glb` + `interior.glb` (the v0.103.0 PBR
character stage — a rigged character in an interior-with-cars set, lip-synced
off morph target 36), `spiderman.glb` (the old still-sculpt hologram
head, rebuildable via `scripts/make-spidey-head.mjs`) and `alfred.glb` (*Alfred
Head Stylized* by **Robert Marzullo (Ram Studios Comics)**, CC-BY — keep the
attribution if you ever switch back and share it).

Model binaries in this folder are gitignored (third-party meshes) — they live
only on this machine and are **not** redistributed with the source. The
on-screen credit string is `[face] attribution` in `config/os.toml`.
