# Folad · 3D Model Viewer

A focused WebGL viewer for the `model-light.glb` asset, built with [three.js](https://threejs.org) and Vite.

## Features

- **Physically based rendering** — ACES filmic tone mapping, studio HDRI environment (PMREM), soft shadow catcher plane.
- **Camera framing** — the model is measured at load time and the camera, orbit limits, ground plane and shadow frustum are fitted automatically.
- **Controls** — orbit, zoom and pan (mouse, touch and trackpad), with damped motion and an optional auto-rotate turntable.
- **Inspection tools** — wireframe overlay, ground grid toggle, three lighting themes (Midnight / Steel / Studio), reset view.
- **Model report** — live counts for meshes, triangles, vertices, materials and textures, plus world-space bounds.
- **Export** — saves the current frame as a PNG.
- **Keyboard shortcuts** — `R` reset view, `Space` auto-rotate, `W` wireframe, `G` grid, `T` theme, `S` screenshot, `F` fullscreen.
- **Resilient** — progress overlay while loading, retry on fetch failure, WebGL availability and context-loss messaging, responsive down to phone widths.

## Development

```bash
npm install
npm run dev     # http://localhost:3000
```

## Production

```bash
npm run build   # bundles the client into dist/
npm start       # serves dist/ on 0.0.0.0:$PORT (default 3000)
```

`server.js` is a dependency-free static server: hashed assets get long-lived caching, `model-light.glb` is served as `model/gltf-binary`, unknown extension-less paths fall back to `index.html`, and `GET /healthz` returns `{"status":"ok"}`.

## Project layout

```
index.html            viewer shell and interface markup
src/main.js           scene, lighting themes, model loading, controls, UI wiring
src/style.css         interface styling (glass panels, light-theme overrides)
public/model-light.glb  the 3D asset served at /model-light.glb
server.js             production static file server
```

## Asset

`public/model-light.glb` — glTF 2.0 binary (2.1 MB), single mesh, one material with a baked texture map, no animation clips. Replace the file (keeping the name) to view a different model; the stats panel and camera framing adapt automatically.
