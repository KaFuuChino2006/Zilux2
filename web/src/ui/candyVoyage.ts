// Persisted IDs are one-based. Composition IDs are zero-based and skip
// the shuffle buttons between groups.
export const BALLOON = 46,
  LAGOON = 47,
  SUNSET = 48;
export const UPDRAFT = 41,
  CURRENT = 42,
  EXPRESS = 43,
  VOYAGE_MIX = 44;
export const voyageLayouts = ['棉花糖云海', '水母汽水湾', '霓虹落日道'];
export const voyageRoutes = ['乘风越云', '潜游回旋', '弯道加速', '奇旅混剪'];
export const isVoyage = (mode: number) => mode >= BALLOON && mode <= SUNSET;
export const voyageRoute = (mode: number) => (isVoyage(mode) ? UPDRAFT + mode - BALLOON : 0);
