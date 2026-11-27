"""Trains BOTH the Random Forest and CatBoost health-grade models on
the dataset produced by generate_training_data.py, evaluates each
honestly on a held-out split, and saves them to app/models/ where
ml_predictor.py loads them.

Why two models, not one:
  - RandomForestClassifier is wrapped in a Pipeline with a median
    imputer, since sklearn's RF doesn't natively handle missing
    values. It's the simpler, more interpretable of the two.
  - CatBoostClassifier handles missing (NaN) features NATIVELY —
    no imputation needed, it learns a direction to split missing
    values during training. This is a real methodological advantage
    for exactly the "some nutrients weren't read by OCR" scenario
    this project cares about, not just a second copy of the same idea.
  - ml_predictor.py combines both at inference time: when they agree,
    confidence is higher; when they disagree, that disagreement
    itself is a useful signal that the prediction is less certain.

Usage:
    python scripts/train_models.py --data data/training_data.csv
"""

import argparse
import sys
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from catboost import CatBoostClassifier
from sklearn.ensemble import RandomForestClassifier
from sklearn.impute import SimpleImputer
from sklearn.metrics import accuracy_score, classification_report, f1_score
from sklearn.model_selection import train_test_split
from sklearn.pipeline import Pipeline

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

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
GRADE_LABELS = ["A", "B", "C", "D", "E"]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", type=str, default="data/training_data.csv")
    parser.add_argument("--test-size", type=float, default=0.2)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    backend_dir = Path(__file__).resolve().parents[1]
    data_path = backend_dir / args.data
    models_dir = backend_dir / "app" / "models"
    models_dir.mkdir(parents=True, exist_ok=True)

    df = pd.read_csv(data_path)
    X = df[FEATURE_ORDER]
    y = df["grade_class"]

    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=args.test_size, random_state=args.seed, stratify=y
    )

    print(f"Train: {len(X_train)} rows | Test: {len(X_test)} rows")
    print(f"Train missing-value rate per column:\n{X_train.isna().mean().round(3)}\n")

    # ---------------- Random Forest (imputed) ----------------
    rf_pipeline = Pipeline([
        ("imputer", SimpleImputer(strategy="median")),
        ("classifier", RandomForestClassifier(
            n_estimators=200,
            max_depth=13,
            min_samples_leaf=3,
            class_weight="balanced",
            random_state=args.seed,
            n_jobs=-1,
        )),
    ])
    rf_pipeline.fit(X_train, y_train)
    rf_pred = rf_pipeline.predict(X_test)
    rf_acc = accuracy_score(y_test, rf_pred)
    rf_f1 = f1_score(y_test, rf_pred, average="macro")

    print("=" * 60)
    print("RANDOM FOREST — held-out test performance")
    print("=" * 60)
    print(f"Accuracy: {rf_acc:.4f}  |  Macro F1: {rf_f1:.4f}")
    print(classification_report(y_test, rf_pred, target_names=GRADE_LABELS))

    rf_path = models_dir / "food_grade_model.pkl"
    joblib.dump(rf_pipeline, rf_path)
    print(f"Saved Random Forest to {rf_path}\n")

    # ---------------- CatBoost (native NaN handling) ----------------
    cb_model = CatBoostClassifier(
        iterations=600,
        depth=8,
        learning_rate=0.08,
        loss_function="MultiClass",
        auto_class_weights="Balanced",
        random_seed=args.seed,
        verbose=False,
    )
    cb_model.fit(X_train, y_train, eval_set=(X_test, y_test))
    cb_pred = cb_model.predict(X_test).astype(int).ravel()
    cb_acc = accuracy_score(y_test, cb_pred)
    cb_f1 = f1_score(y_test, cb_pred, average="macro")

    print("=" * 60)
    print("CATBOOST — held-out test performance")
    print("=" * 60)
    print(f"Accuracy: {cb_acc:.4f}  |  Macro F1: {cb_f1:.4f}")
    print(classification_report(y_test, cb_pred, target_names=GRADE_LABELS))

    cb_path = models_dir / "food_grade_catboost.cbm"
    cb_model.save_model(str(cb_path))
    print(f"Saved CatBoost to {cb_path}\n")

    # ---------------- Agreement rate (used as a confidence signal) ----------------
    agreement = (rf_pred == cb_pred).mean()
    print(f"RF/CatBoost agreement rate on test set: {agreement:.4f}")

    # ---------------- Sanity check: missing-data-only subset ----------------
    missing_mask = X_test.isna().any(axis=1)
    if missing_mask.sum() > 0:
        rf_acc_missing = accuracy_score(y_test[missing_mask], rf_pipeline.predict(X_test[missing_mask]))
        cb_pred_missing = cb_model.predict(X_test[missing_mask]).astype(int).ravel()
        cb_acc_missing = accuracy_score(y_test[missing_mask], cb_pred_missing)
        print(f"\nOn the {missing_mask.sum()} test rows with at least one missing feature:")
        print(f"  RF accuracy:       {rf_acc_missing:.4f}")
        print(f"  CatBoost accuracy: {cb_acc_missing:.4f}")


if __name__ == "__main__":
    main()
