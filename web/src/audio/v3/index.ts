/**
 * V3 六轨过渡：手法注册表与公开入口。
 *
 * 注册表是唯一真相源：选型器、HUD、离线渲染与验收都从这里取手法。
 * 新增手法只改对应 recipes/*.ts 并在这里 append；不要在别的模块维护第二份列表。
 */

import type { V3Family, V3Recipe, V3Style } from './types';
import { BLEND_RECIPES } from './recipes/blend';
import { STRUCTURAL_RECIPES } from './recipes/structural';
import { RHYTHMIC_RECIPES } from './recipes/rhythmic';
import { SPECTRAL_RECIPES } from './recipes/spectral';
import { SPACE_RECIPES } from './recipes/space';
import { VOICE_RECIPES } from './recipes/voice';

export const V3_RECIPES: readonly V3Recipe[] = [
  ...BLEND_RECIPES,
  ...STRUCTURAL_RECIPES,
  ...RHYTHMIC_RECIPES,
  ...SPECTRAL_RECIPES,
  ...SPACE_RECIPES,
  ...VOICE_RECIPES,
];

export const V3_DAILY_RECIPES: readonly V3Recipe[] = [...BLEND_RECIPES];

export const V3_RECIPE_BY_ID: ReadonlyMap<string, V3Recipe> = new Map(
  V3_RECIPES.map((recipe) => [recipe.id, recipe]),
);

export const V3_FAMILIES: readonly V3Family[] = [
  'structural',
  'rhythmic',
  'spectral',
  'space',
  'voice',
];

export const V3_FAMILY_LABELS: Record<V3Family, string> = {
  structural: '结构',
  rhythmic: '节奏',
  spectral: '频段',
  space: '空间',
  voice: '人声/立体声',
};

export function recipeById(id: string): V3Recipe | undefined {
  return V3_RECIPE_BY_ID.get(id);
}

export function recipesForStyle(style: V3Style): readonly V3Recipe[] {
  return V3_RECIPES.filter((recipe) => recipe.styles.includes(style));
}

export function recipesForFamily(family: V3Family): readonly V3Recipe[] {
  return V3_RECIPES.filter((recipe) => recipe.family === family);
}

export interface RecipeAudit {
  total: number;
  byFamily: Record<V3Family, number>;
  duplicates: string[];
  badSignatures: string[];
}

/** 注册表自检：重复 id、签名不足 3 条、重复签名都会让构建/验收直接失败。 */
export function auditRecipes(recipes: readonly V3Recipe[] = V3_RECIPES): RecipeAudit {
  const ids = new Map<string, number>();
  const signatures = new Map<string, string[]>();
  const byFamily = { structural: 0, rhythmic: 0, spectral: 0, space: 0, voice: 0 };
  const badSignatures: string[] = [];
  for (const recipe of recipes) {
    ids.set(recipe.id, (ids.get(recipe.id) ?? 0) + 1);
    byFamily[recipe.family] += 1;
    const sig = recipe.signature.filter((s) => typeof s === 'string' && s.trim().length > 0);
    if (sig.length < 3) badSignatures.push(recipe.id);
    for (const token of sig) {
      const owners = signatures.get(token) ?? [];
      owners.push(recipe.id);
      signatures.set(token, owners);
    }
  }
  const duplicates = [...ids.entries()].filter(([, count]) => count > 1).map(([id]) => id);
  for (const [token, owners] of signatures) {
    if (owners.length > 1) badSignatures.push(`${token}:${owners.join(',')}`);
  }
  return { total: recipes.length, byFamily, duplicates, badSignatures };
}

/** 运行时启动时调用一次；有问题只 warn，不阻断播放（验收测试会 fail）。 */
export function assertRecipeRegistry(): void {
  const audit = auditRecipes();
  if (audit.duplicates.length > 0) {
    console.warn('[v3] 重复手法 id', audit.duplicates);
  }
  if (audit.badSignatures.length > 0) {
    console.warn('[v3] 手法签名不足或重复', audit.badSignatures);
  }
  if (audit.total < 30) {
    console.warn(`[v3] 手法数量不足：${audit.total}`);
  }
}

export * from './types';
export { selectRecipe, classifyStyle, bpmRelation, signalsFromAnalysis } from './select';
export type { V3SelectionInput, V3SelectionResult, V3TrackSignals } from './select';
