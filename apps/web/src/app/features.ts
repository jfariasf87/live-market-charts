// Finding the features. Vite turns the glob into the list of every `src/features/*/feature.tsx` at
// build time; each module's `feature` is checked against its folder and the others, so a mistake
// in one feature is an error at start, not a missing page later.
import type { Feature } from './feature.ts';

/** The modules the glob found, by path (`../features/chart/feature.tsx`). */
export type FeatureModules = Readonly<Record<string, { readonly feature?: Feature }>>;

/** The folder a feature module sits in. */
function folderOf(path: string): string | null {
  return /\/features\/([^/]+)\/feature\.tsx?$/.exec(path)?.[1] ?? null;
}

/**
 * `features` in navigation order (then by id), each checked: no two share an id, a nav entry leads
 * to one of its own routes. An app that lists its features itself (the online site) starts from
 * this; the personal app finds them with the glob (`readFeatures`).
 */
export function checkFeatures(features: readonly Feature[]): Feature[] {
  const ids = new Set<string>();
  for (const feature of features) {
    if (ids.has(feature.id)) throw new Error(`Two features are called ${feature.id}.`);
    ids.add(feature.id);
    const nav = feature.nav;
    if (nav !== undefined) {
      const paths = (feature.routes ?? []).map((route) => `/${route.path ?? ''}`);
      if (!paths.some((path) => path === nav.to || nav.to.startsWith(`${path}/`))) {
        throw new Error(`${feature.id} leads to ${nav.to}, which none of its routes is.`);
      }
    }
  }
  return features.toSorted(
    (a, b) =>
      (a.nav?.order ?? Number.POSITIVE_INFINITY) - (b.nav?.order ?? Number.POSITIVE_INFINITY) ||
      a.id.localeCompare(b.id),
  );
}

/**
 * The features of `modules`, in navigation order (then by id), each checked: it exports `feature`,
 * its id is its folder's name, and `checkFeatures`.
 */
export function readFeatures(modules: FeatureModules): Feature[] {
  const features: Feature[] = [];
  for (const [path, module] of Object.entries(modules)) {
    const folder = folderOf(path);
    const feature = module.feature;
    if (folder === null) throw new Error(`${path} is not a feature module.`);
    if (feature === undefined) throw new Error(`${path} exports no feature.`);
    if (feature.id !== folder) {
      throw new Error(`The feature in features/${folder} calls itself ${feature.id}.`);
    }
    features.push(feature);
  }
  return checkFeatures(features);
}

/** Every feature of the app. */
export function appFeatures(): Feature[] {
  return readFeatures(
    import.meta.glob<{ feature?: Feature }>('../features/*/feature.{ts,tsx}', { eager: true }),
  );
}
