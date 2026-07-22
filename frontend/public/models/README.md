# Jarvis face model

Drop the **Alfred head** here as `alfred.obj` **or `alfred.glb`** and the
holographic Jarvis face (at `/jarvis`) swaps from the built-in stand-in to the
real sculpt automatically — it inherits all the coloring and animation.
(`.glb` is tried first; use whichever format the download gives you.)

## How to get it (one-time, ~2 min)

1. Go to the model page:
   https://sketchfab.com/3d-models/alfred-head-stylized-b8b7d7e10a99465880c06fdd6d16e1a2
2. Click **Download 3D Model** (Sketchfab requires a free account — sign in).
3. Choose the **OBJ** format (source) or **glTF (.glb)** — both work.
4. From the download, put the file here and rename it **`alfred.obj`** (or
   **`alfred.glb`**): `hq/frontend/public/models/`
5. Reload `/jarvis`. If the head faces away or sits sideways, adjust the
   orientation constant in `components/jarvis/holoRenderer.js`.

**License:** *Alfred Head Stylized* by **Robert Marzullo (Ram Studios Comics)**,
Creative Commons Attribution (CC-BY). The app credits him on the Jarvis screen;
keep that attribution if you share it.

The `.obj` is gitignored (it's a large mesh) — it lives only on your machine.
