// Lazy entry for the 3D globe view of the World map. ClientGameRunner loads
// it with import() only when the player opted in on that map, so the globe's
// code and shader stay out of the game chunk everyone else downloads.

export { GlobeController } from "./GlobeController";
export { poleFrameRows, seamWidths } from "./GlobeMath";
export { globePassFactory } from "./GlobePass";
