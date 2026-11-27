"""Generates a labeled training dataset for the health-grade ML models.

METHODOLOGY (read this before trusting the numbers blindly):

This project's PaddleOCR pipeline can't reach any live product database
from within a locked-down build/training environment, and shipping a
model trained on nothing at all isn't acceptable either. So this script
does the honest thing: it generates a large number of REALISTIC per-100g
nutrition profiles across common food archetypes (candy, chips, fried
food, cereal, dairy, beverages, protein products, fresh produce, bakery,
ready meals), then labels each one by running it through THIS PROJECT'S
OWN real, already-validated NutritionEngine — not a guess, not a
reimplementation that could drift from it.

What this buys you: models that can reproduce the rule engine's judgment
even when some nutrients are missing (a real, common OCR failure mode),
by learning realistic correlations between nutrients from the archetype
distributions (e.g. "high energy + high fat + near-zero fiber" usually
means a bad grade even if sugar specifically wasn't read).

What this does NOT buy you: novel nutrition-science insight beyond what
the rule engine already encodes, or exposure to the full messy diversity
of real-world packaged products. For that, retrain on real data — see
fetch_real_openfoodfacts_data.py, which pulls actual products from Open
Food Facts (requires unrestricted internet, i.e. run it on your own
machine, not in a locked-down build environment) and can be swapped in
here as a drop-in replacement data source.

Usage:
    python scripts/generate_training_data.py [--n-per-archetype 2500] [--out data/training_data.csv]
"""

import argparse
import logging
import sys
from pathlib import Path

import numpy as np
import pandas as pd

# Import the project's REAL rule engine so labels are authoritative,
# not a hand-rolled approximation that could silently diverge from it.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.services.nutrition_engine import NutritionEngine  # noqa: E402

# The engine logs at INFO/WARNING per call, which is right for a single
# production scan but floods stdout across tens of thousands of training
# rows — quiet it down for this script only.
logging.getLogger("food_label_reader.app.services.nutrition_engine").setLevel(logging.ERROR)

FEATURE_ORDER = [
    "energy_100g",
    "fat_100g",
    "saturated-fat_100g",
    "carbohydrates_100g",
    "sugars_100g",
    "fiber_100g",
    "proteins_100g",
    "sodium_100g",
]

GRADE_TO_CLASS = {"A": 0, "B": 1, "C": 2, "D": 3, "E": 4}

# Each archetype is a set of (low, high) uniform ranges per macro, chosen
# to reflect realistic packaged-food nutrition panels for that category.
# These ranges are deliberately wide/overlapping — real food is messy —
# but centered on genuinely typical values for each category.
ARCHETYPES = {
    "candy_sugary_snack": dict(
        energy=(380, 550), fat=(2, 25), sat_fat=(1, 15), carbs=(70, 95),
        sugar_frac_of_carbs=(0.75, 1.0), fiber=(0, 3), protein=(0, 6), sodium=(0.01, 0.4),
    ),
    "savory_salty_snack": dict(
        energy=(450, 560), fat=(20, 38), sat_fat=(2, 18), carbs=(45, 65),
        sugar_frac_of_carbs=(0.0, 0.15), fiber=(1, 6), protein=(4, 9), sodium=(0.5, 2.0),
    ),
    "fried_fast_food": dict(
        energy=(280, 400), fat=(15, 30), sat_fat=(4, 14), carbs=(15, 35),
        sugar_frac_of_carbs=(0.05, 0.3), fiber=(1, 4), protein=(8, 18), sodium=(0.5, 1.5),
    ),
    "whole_grain_cereal": dict(
        energy=(340, 420), fat=(1, 10), sat_fat=(0.2, 3), carbs=(65, 85),
        sugar_frac_of_carbs=(0.05, 0.4), fiber=(4, 14), protein=(6, 14), sodium=(0.1, 0.8),
    ),
    "dairy": dict(
        energy=(50, 400), fat=(0.1, 30), sat_fat=(0.1, 20), carbs=(2, 15),
        sugar_frac_of_carbs=(0.3, 1.0), fiber=(0, 0.5), protein=(3, 25), sodium=(0.05, 1.2),
    ),
    "beverage": dict(
        energy=(0, 220), fat=(0, 1), sat_fat=(0, 0.5), carbs=(0, 28),
        sugar_frac_of_carbs=(0.7, 1.0), fiber=(0, 0.5), protein=(0, 1), sodium=(0, 0.15),
    ),
    "protein_product": dict(
        energy=(150, 420), fat=(3, 20), sat_fat=(1, 10), carbs=(5, 45),
        sugar_frac_of_carbs=(0.1, 0.6), fiber=(1, 10), protein=(15, 40), sodium=(0.1, 0.9),
    ),
    "fresh_produce": dict(
        energy=(15, 120), fat=(0, 3), sat_fat=(0, 0.5), carbs=(3, 25),
        sugar_frac_of_carbs=(0.3, 0.9), fiber=(1.5, 8), protein=(0.5, 4), sodium=(0, 0.05),
    ),
    "bakery_bread": dict(
        energy=(230, 400), fat=(2, 20), sat_fat=(0.5, 10), carbs=(40, 60),
        sugar_frac_of_carbs=(0.05, 0.4), fiber=(2, 9), protein=(6, 12), sodium=(0.3, 1.1),
    ),
    "ready_meal": dict(
        energy=(120, 320), fat=(4, 20), sat_fat=(1, 9), carbs=(10, 35),
        sugar_frac_of_carbs=(0.05, 0.3), fiber=(0.5, 4), protein=(4, 15), sodium=(0.4, 1.6),
    ),
}


def sample_archetype(name, ranges, rng):
    energy = rng.uniform(*ranges["energy"])
    fat = rng.uniform(*ranges["fat"])
    sat_fat = min(rng.uniform(*ranges["sat_fat"]), fat)  # sat fat can't exceed total fat
    carbs = rng.uniform(*ranges["carbs"])
    sugar_frac = rng.uniform(*ranges["sugar_frac_of_carbs"])
    sugars = carbs * sugar_frac
    fiber = min(rng.uniform(*ranges["fiber"]), carbs * 0.5)
    protein = rng.uniform(*ranges["protein"])
    sodium = rng.uniform(*ranges["sodium"])
    return {
        "energy_100g": round(energy, 1),
        "fat_100g": round(fat, 2),
        "saturated-fat_100g": round(sat_fat, 2),
        "carbohydrates_100g": round(carbs, 2),
        "sugars_100g": round(sugars, 2),
        "fiber_100g": round(fiber, 2),
        "proteins_100g": round(protein, 2),
        "sodium_100g": round(sodium, 3),
        "archetype": name,
    }


def sample_uniform_edge_case(rng):
    """Fully random samples spanning each feature's whole valid range,
    to give the classifier real exposure to extreme values and grade
    boundaries, not just archetype-typical ones."""
    fat = rng.uniform(0, 100)
    return {
        "energy_100g": round(rng.uniform(0, 900), 1),
        "fat_100g": round(fat, 2),
        "saturated-fat_100g": round(rng.uniform(0, fat), 2),
        "carbohydrates_100g": round(rng.uniform(0, 100), 2),
        "sugars_100g": round(rng.uniform(0, 100), 2),
        "fiber_100g": round(rng.uniform(0, 20), 2),
        "proteins_100g": round(rng.uniform(0, 50), 2),
        "sodium_100g": round(rng.uniform(0, 5), 3),
        "archetype": "edge_case",
    }


def label_with_real_engine(engine, row):
    """Runs a feature row through the project's actual NutritionEngine
    to get the authoritative grade — the whole point of this approach.
    Keys must match NutritionEngine's feature_key names exactly (see
    nutrition_rules.json's "feature_key" field per nutrient), NOT the
    outer nutrient names."""
    features = {
        "energy_100g": row["energy_100g"],
        "sugars_100g": row["sugars_100g"],
        "added_sugars_100g": None,  # not modeled in this synthetic generator
        "proteins_100g": row["proteins_100g"],
        "fiber_100g": row["fiber_100g"],
        "fat_100g": row["fat_100g"],
        "saturated-fat_100g": row["saturated-fat_100g"],
        "trans-fat_100g": None,  # not modeled in this synthetic generator
        "sodium_100g": row["sodium_100g"],
    }
    analysis = engine.evaluate(features)
    return analysis.nutrition_grade, analysis.general_score


def apply_missingness(row, rng, max_missing=3, p_any_missing=0.55):
    """Simulates realistic OCR misses: with some probability, blank out
    1-3 of the 8 model-visible features. The label is computed from the
    COMPLETE row beforehand — the model's job is to reconstruct what the
    engine would have said if it had seen everything."""
    out = dict(row)
    if rng.random() < p_any_missing:
        n_missing = rng.integers(1, max_missing + 1)
        cols = rng.choice(FEATURE_ORDER, size=n_missing, replace=False)
        for c in cols:
            out[c] = np.nan
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--n-per-archetype", type=int, default=2500)
    parser.add_argument("--n-edge-cases", type=int, default=3000)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--out", type=str, default="data/training_data.csv")
    args = parser.parse_args()

    rng = np.random.default_rng(args.seed)
    engine = NutritionEngine()

    rows = []
    for name, ranges in ARCHETYPES.items():
        for _ in range(args.n_per_archetype):
            rows.append(sample_archetype(name, ranges, rng))
    for _ in range(args.n_edge_cases):
        rows.append(sample_uniform_edge_case(rng))

    print(f"Generated {len(rows)} complete feature rows across {len(ARCHETYPES)} archetypes + edge cases.")

    labeled = []
    for row in rows:
        grade, score = label_with_real_engine(engine, row)
        if grade == "unknown":
            continue  # shouldn't happen with complete data, but guard anyway
        complete_row = {k: row[k] for k in FEATURE_ORDER}
        labeled.append({**complete_row, "grade": grade, "grade_class": GRADE_TO_CLASS[grade],
                         "score": score, "archetype": row["archetype"], "missing_count": 0})
        # One partial-data copy per complete row, same authoritative label.
        partial = apply_missingness(complete_row, rng)
        labeled.append({**partial, "grade": grade, "grade_class": GRADE_TO_CLASS[grade],
                         "score": score, "archetype": row["archetype"],
                         "missing_count": sum(1 for f in FEATURE_ORDER if pd.isna(partial[f]))})

    df = pd.DataFrame(labeled)

    print("\nGrade distribution (complete + partial rows combined):")
    print(df["grade"].value_counts().sort_index())

    out_path = Path(__file__).resolve().parents[1] / args.out
    out_path.parent.mkdir(parents=True, exist_ok=True)
    df.to_csv(out_path, index=False)
    print(f"\nWrote {len(df)} rows to {out_path}")


if __name__ == "__main__":
    main()
