// Ambient types the vendored OSIRIS tree needs.
//
// Upstream never needed these declared because its next.config.ts sets
// `typescript: { ignoreBuildErrors: true }` — it simply shipped with the errors.
// HQ typechecks for real, so the two type packages it leans on are pulled in
// here rather than listed in tsconfig's `types` array (which would switch off
// automatic @types discovery for everything else).
//
//   geojson       — the GeoJSON.* namespace used across OsirisMap/DrawingToolbar
//                   for drawn polygons and satellite footprints.
//   web-bluetooth — components/osiris/WorldRemote.tsx drives a physical BLE
//                   remote; these are the Web Bluetooth DOM types, which are not
//                   part of lib.dom.
// NOTE: no `export {}` here, deliberately. Adding one turns this file into a
// module, and triple-slash references in a module do not contribute globals —
// which is exactly how GeoJSON.* and the Bluetooth* types go missing again.
/// <reference types="geojson" />
/// <reference types="web-bluetooth" />
