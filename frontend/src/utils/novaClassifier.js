/**
 * NOVA food processing classification.
 *
 * NOVA groups food by how industrially processed it is (distinct from
 * nutrient content — a fortified cereal can be nutritious AND
 * ultra-processed at the same time). Four groups:
 *   1. Unprocessed / minimally processed — fresh, dried, frozen, no
 *      added salt/sugar/oil.
 *   2. Processed culinary ingredients — oils, sugar, salt, butter,
 *      obtained directly from Group 1 foods.
 *   3. Processed foods — Group 1 + Group 2 combined via simple methods
 *      (canning, curing, basic fermentation).
 *   4. Ultra-processed — an industrial formulation identified by the
 *      presence of "markers": non-culinary ingredients (protein
 *      isolates, high-fructose corn syrup, hydrogenated oils, modified
 *      starch, maltodextrin) or cosmetic additives (flavourings,
 *      colours, emulsifiers, non-sugar sweeteners, thickeners).
 *
 * Marker list sourced from the original NOVA papers (Monteiro et al.)
 * and the ~60-additive "ultra-processing marker" list used in UK/Open
 * Food Facts NOVA classification research.
 *
 * ONE DELIBERATE, DOCUMENTED DEPARTURE from strict textbook NOVA:
 * naming ANY cosmetic additive (even a single natural-vanilla
 * flavouring, or a vitamin used as an antioxidant) as Group 4 lumps
 * together products that are meaningfully different in practice — a
 * fortified oat cereal with one natural flavouring reads very
 * differently to a consumer than a soda with four synthetic markers,
 * even though strict NOVA scores both as "ultra-processed." So this
 * classifier splits markers into two tiers:
 *   - MILD markers (natural flavouring, vitamin-based antioxidants
 *     like tocopherols, soy/sunflower lecithin): keeps the product at
 *     Group 3 with a visible "N Mild Additive(s)" flag, rather than
 *     silently disappearing the distinction.
 *   - HEAVY markers (artificial flavour/colour, non-sugar sweeteners,
 *     protein isolates, HFCS, hydrogenated oils, MSG, modified starch,
 *     gums/carrageenan): these push a product to full Group 4, matching
 *     strict NOVA.
 * This tiering is a UX judgment call on top of real NOVA vocabulary,
 * not an official NOVA sub-category — flagged here so it's never
 * mistaken for the textbook definition.
 */

// Non-culinary ingredients — substances a home kitchen would never
// stock, only found via industrial extraction/synthesis. Always HEAVY.
const HEAVY_NON_CULINARY_MARKERS = [
  'high-fructose corn syrup', 'high fructose corn syrup', 'hfcs',
  'hydrolysed protein', 'hydrolyzed protein', 'soy protein isolate', 'whey protein isolate',
  'pea protein isolate', 'protein isolate', 'protein concentrate',
  'mechanically separated', 'invert sugar', 'fruit juice concentrate',
  'maltodextrin', 'dextrose', 'modified starch', 'modified corn starch', 'modified food starch',
  'hydrogenated oil', 'hydrogenated vegetable oil', 'interesterified oil', 'partially hydrogenated',
];

// Cosmetic additives that are industrial/synthetic — HEAVY.
const HEAVY_COSMETIC_MARKERS = [
  'artificial flavour', 'artificial flavor', 'artificial colour', 'artificial color',
  'caramel color', 'caramel colour',
  'mono- and diglyceride', 'mono and diglyceride', 'polysorbate', 'sorbitan monostearate',
  'carrageenan', 'xanthan gum', 'guar gum', 'locust bean gum', 'cellulose gum',
  'aspartame', 'sucralose', 'acesulfame', 'saccharin', 'cyclamate', 'non-caloric sweetener',
  'msg', 'monosodium glutamate', 'flavour enhancer', 'flavor enhancer',
  'humectant', 'anti-caking', 'anticaking', 'glazing agent', 'bulking agent', 'foaming agent',
  'phosphate', 'phosphoric acid',
];

// Cosmetic additives that are naturally-derived / used as antioxidants
// rather than to mask industrial formulation — MILD (see module doc).
// NOTE: vitamin-based antioxidants (tocopherols, ascorbic acid used as
// a preservative) are tracked separately as "fortification", not
// counted toward the additive count — they function as nutrients on
// the label (often literally listed under a Vitamins column), not as
// processing markers, so lumping them in would overstate how
// processed a product is.
const MILD_COSMETIC_MARKERS = ['natural flavour', 'natural flavor', 'lecithin'];
const FORTIFICATION_MARKERS = ['tocopherol', 'vitamin e', 'ascorbic acid'];

// Bare "flavour"/"colour"/"flavouring" with no "artificial"/"natural"
// qualifier — genuinely ambiguous on a real label, treated as MILD
// (a conservative choice: don't over-penalize when the label itself
// doesn't specify synthetic origin).
const AMBIGUOUS_COSMETIC_MARKERS = ['flavour', 'flavor', 'flavouring', 'flavoring', 'colour', 'color', 'colouring', 'coloring'];

// Simple-processing markers (Group 3): salt/sugar/oil added to Group 1
// foods via canning, curing, smoking, or basic fermentation.
const SIMPLE_PROCESSING_MARKERS = [
  'salt', 'sugar', 'oil', 'butter', 'vinegar', 'smoked', 'cured', 'canned', 'fermented',
];

function findMarkers(ingredientsLower, markerList) {
  return markerList.filter((marker) => ingredientsLower.includes(marker));
}

/** Drops any matched marker that is itself a substring of another
 * matched marker (e.g. "flavour" being subsumed by "flavouring") so
 * one real ingredient mention is never counted twice. */
function dedupeSubsumed(markers) {
  return markers.filter((m) => !markers.some((other) => other !== m && other.includes(m)));
}

/**
 * @param {string[]} ingredients - parsed_label.ingredients
 * @returns {{
 *   group: 1|2|3|4,
 *   label: string,
 *   summary: string,
 *   heavyHits: string[],
 *   mildHits: string[],
 * }}
 */
export function classifyNovaGroup(ingredients) {
  if (!ingredients || ingredients.length === 0) {
    return {
      group: null, label: 'Unknown', labelKey: 'nova_unknown',
      summary: 'Not enough ingredient data to classify.', summaryKey: 'nova_summary_unknown',
      heavyHits: [], mildHits: [],
    };
  }

  const text = ingredients.join(', ').toLowerCase();

  const heavyHits = [
    ...findMarkers(text, HEAVY_NON_CULINARY_MARKERS),
    ...findMarkers(text, HEAVY_COSMETIC_MARKERS),
  ];

  const fortificationHits = findMarkers(text, FORTIFICATION_MARKERS);

  // Only count an ambiguous "flavour"/"colour" hit as mild if a more
  // specific natural/artificial marker didn't already match the SAME
  // stretch of text — avoids double counting one ingredient mention
  // (e.g. "natural vanilla flavouring" matching both "natural flavour"
  // and the bare "flavouring") as two separate additives.
  const specificMild = findMarkers(text, MILD_COSMETIC_MARKERS);
  const ambiguousHits = dedupeSubsumed(findMarkers(text, AMBIGUOUS_COSMETIC_MARKERS)).filter(
    (m) => !specificMild.some((s) => s.includes(m)) && !heavyHits.some((h) => h.includes(m))
  );
  const mildHits = [...specificMild, ...ambiguousHits];

  if (heavyHits.length > 0) {
    return {
      group: 4,
      label: 'Ultra-Processed',
      labelKey: 'nova_4',
      summary: `Industrial formulation — ${heavyHits.length} processing marker${heavyHits.length === 1 ? '' : 's'} detected (${heavyHits.slice(0, 3).join(', ')}${heavyHits.length > 3 ? '…' : ''}).`,
      summaryKey: 'nova_summary_4',
      summaryVars: {
        count: heavyHits.length,
        items: `${heavyHits.slice(0, 3).join(', ')}${heavyHits.length > 3 ? '…' : ''}`,
      },
      heavyHits,
      mildHits,
      fortificationHits,
    };
  }

  const simpleHits = findMarkers(text, SIMPLE_PROCESSING_MARKERS);
  if (mildHits.length > 0 || (simpleHits.length > 0 && ingredients.length > 1)) {
    return {
      group: 3,
      label: 'Processed',
      labelKey: 'nova_3',
      summary: mildHits.length > 0
        ? `Whole ingredients with ${mildHits.length} mild additive${mildHits.length === 1 ? '' : 's'} (${mildHits.slice(0, 2).join(', ')}) — no industrial processing markers detected.`
        : 'Whole ingredients combined with simple additions (salt, sugar, oil) — no additives detected.',
      summaryKey: mildHits.length > 0 ? 'nova_summary_3_mild' : 'nova_summary_3',
      summaryVars: { count: mildHits.length, items: mildHits.slice(0, 2).join(', ') },
      heavyHits: [],
      mildHits,
      fortificationHits,
    };
  }

  if (ingredients.length <= 2) {
    return {
      group: 1,
      label: 'Minimally Processed',
      labelKey: 'nova_1',
      summary: 'A whole or minimally processed food with no significant additions.',
      summaryKey: 'nova_summary_1',
      heavyHits: [],
      mildHits: [],
    };
  }

  return {
    group: 2,
    label: 'Processed Culinary Ingredient',
    labelKey: 'nova_2',
    summary: 'A small number of basic culinary ingredients — no additives detected.',
    summaryKey: 'nova_summary_2',
    heavyHits: [],
    mildHits: [],
  };
}

/**
 * Classifies EACH ingredient individually as 'whole' | 'sweetener' |
 * 'additive' | 'neutral' — used to color-code ingredient chips on the
 * Result screen.
 */
export function classifyIngredient(ingredient) {
  const lower = ingredient.toLowerCase();
  if (
    findMarkers(lower, HEAVY_NON_CULINARY_MARKERS).length > 0 ||
    findMarkers(lower, HEAVY_COSMETIC_MARKERS).length > 0 ||
    findMarkers(lower, MILD_COSMETIC_MARKERS).length > 0 ||
    findMarkers(lower, AMBIGUOUS_COSMETIC_MARKERS).length > 0
  ) {
    return 'additive';
  }
  if (['sugar', 'syrup', 'honey', 'malt', 'dextrose', 'fructose', 'sucrose'].some((kw) => lower.includes(kw))) {
    return 'sweetener';
  }
  if (['whole', 'oat', 'wheat', 'rice', 'seed', 'nut', 'fruit', 'vegetable', 'flour', 'grain'].some((kw) => lower.includes(kw))) {
    return 'whole';
  }
  return 'neutral';
}
