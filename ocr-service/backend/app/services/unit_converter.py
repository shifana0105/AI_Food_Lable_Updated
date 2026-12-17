"""Unit conversion service.

Converts parsed nutrition values into ML model features, and provides
config-driven unit normalization/base conversion helpers backed by
``config/unit_conversion.json`` (used by ServingConverter and the
micronutrient pipeline).

Conversion rules
----------------
* The label's declared basis is read from ``parsed_label.serving.type``.
* A label already declared per 100 g / 100 ml is only unit-normalised,
  never scaled again (no double conversion).
* A per-serving / per-container label is scaled to per 100 g / 100 ml
  using the serving size once: ``value * 100 / serving_size``.
* When the label is declared per serving but the serving size (or its
  usable mass/volume unit) is missing, the per-100 values are returned
  as ``None`` instead of passing the unscaled per-serving numbers off
  as per-100 numbers. Scoring then reports "not enough data" instead
  of a wrong per-100 score.
* Missing nutrient values stay ``None``; they are never turned into 0.
"""

import json
from copy import deepcopy
from pathlib import Path
from typing import Dict, Optional, Tuple

from app.core.config import settings
from app.core.logger import get_logger

logger = get_logger(__name__)

_DEFAULT_CONFIG_PATH = settings.CONFIG_FOLDER / "unit_conversion.json"

_GRAM_UNITS = frozenset({"g", "kg", "mg"})
_VOLUME_UNITS = frozenset({"ml", "l"})


class UnitConverter:
    """
    Converts parsed nutrition values into the
    feature format expected by the ML model.
    """

    FEATURE_MAPPING = {
        "energy": "energy_100g",
        "fat": "fat_100g",
        "saturated_fat": "saturated-fat_100g",
        "carbohydrates": "carbohydrates_100g",
        "sugars": "sugars_100g",
        "fiber": "fiber_100g",
        "protein": "proteins_100g",
        "sodium": "sodium_100g",
        "trans_fat": "trans-fat_100g",
        "added_sugar": "added_sugars_100g",
    }

    def __init__(self, config_path: Optional[Path] = None):

        self._config_path = config_path or _DEFAULT_CONFIG_PATH

        self._unit_aliases = {}

        # unit -> (category, factor, base_unit)
        self._unit_index = {}

        self._load_config(self._config_path)

    # ----------------------------------------------------------

    def _load_config(self, path: Path) -> None:

        if not path.exists():
            logger.warning(
                "Unit conversion config not found at %s; "
                "normalize_unit/to_base will be limited.", path,
            )
            return

        with path.open("r", encoding="utf-8") as handle:
            raw = json.load(handle)

        for alias, canonical in raw.get("unit_aliases", {}).items():
            self._unit_aliases[alias.strip().lower()] = canonical.lower()

        for category, spec in raw.get("categories", {}).items():
            base_unit = spec.get("base_unit")

            for unit, factor in spec.get("units", {}).items():
                self._unit_index[unit.lower()] = (
                    category, float(factor), base_unit,
                )

        logger.info(
            "UnitConverter loaded %d units and %d aliases from config.",
            len(self._unit_index),
            len(self._unit_aliases),
        )

    # ----------------------------------------------------------

    def normalize_unit(self, unit) -> Optional[str]:
        """Return the canonical unit symbol, or None when unknown."""

        if not unit:
            return None

        candidate = str(unit).strip().lower()
        candidate = self._unit_aliases.get(candidate, candidate)

        if candidate in self._unit_index:
            return candidate

        return None

    # ----------------------------------------------------------

    def to_base(self, value, unit) -> Optional[Tuple[float, str]]:
        """Convert a value to its category base unit."""

        canonical = self.normalize_unit(unit)

        if canonical is None or value is None:
            return None

        _category, factor, base_unit = self._unit_index[canonical]

        return float(value) * factor, base_unit

    # ----------------------------------------------------------

    def resolve_basis(self, parsed_label: dict) -> Dict:
        """Describe the label's basis and the per-100 target basis.

        Returns:
            {
              "declared": "per_serving" | "per_container" | "per_100g"
                          | "per_100ml",
              "serving_size": number | None,
              "serving_unit": str | None,
              "per100_basis": "per_100g" | "per_100ml" | None,
              "converted": bool,          # true when scaled from a serving
              "scalable": bool,           # cannot scale when False
              "conversion_factor": number | None,
            }
        """
        serving = parsed_label.get("serving") or {}
        declared = serving.get("type") or "per_serving"
        serving_size = serving.get("size")
        serving_unit = serving.get("unit")

        if declared in ("per_100g", "per_100ml"):
            return {
                "declared": declared,
                "serving_size": serving_size,
                "serving_unit": serving_unit,
                "per100_basis": declared,
                "converted": False,
                "scalable": True,
                "conversion_factor": 1.0,
            }

        unit = str(serving_unit or "").strip().lower()
        valid_size = (
            isinstance(serving_size, (int, float)) and serving_size > 0
        )

        if declared in ("per_serving", "per_container") and valid_size:
            if unit in _VOLUME_UNITS:
                basis = "per_100ml"
            elif unit in _GRAM_UNITS:
                basis = "per_100g"
            else:
                # Unknown serving unit: do not guess grams vs ml.
                basis = None
        else:
            basis = None

        factor = (100.0 / float(serving_size)) if basis else None

        return {
            "declared": declared,
            "serving_size": serving_size,
            "serving_unit": serving_unit,
            "per100_basis": basis,
            "converted": basis is not None and declared != "per_100g",
            "scalable": basis is not None,
            "conversion_factor": round(factor, 6) if factor else None,
        }

    # ----------------------------------------------------------

    def convert(self, parsed_result):

        parsed = deepcopy(parsed_result)

        serving = parsed.get("serving") or {}
        nutrition = parsed.get("nutrition") or {}

        basis_info = self.resolve_basis(parsed)

        features = {}

        for nutrient, feature_name in self.FEATURE_MAPPING.items():

            # Nutrient not detected -> None (never 0).
            if nutrient not in nutrition:
                features[feature_name] = None
                continue

            value = nutrition[nutrient].get("value")
            unit = nutrition[nutrient].get("unit")

            converted = self.convert_single_value(
                value=value,
                unit=unit,
                serving_size=basis_info["serving_size"],
                serving_type=basis_info["declared"],
                nutrient=nutrient,
                basis_info=basis_info,
            )

            features[feature_name] = converted

        return features

    def convert_single_value(
        self,
        value,
        unit,
        serving_size,
        serving_type,
        nutrient,
        basis_info: Optional[Dict] = None,
    ):

        if value is None:
            return None

        try:
            value = float(value)
        except (TypeError, ValueError):
            return None

        if unit is None:
            unit = "g"

        unit = str(unit).strip().lower()

        # mcg -> g
        if unit == "mcg":
            value /= 1_000_000

        # mg -> g
        if unit == "mg":
            value /= 1000

        # kJ -> kcal
        if nutrient == "energy" and unit == "kj":
            value /= 4.184

        if basis_info is None:
            basis_info = {
                "declared": serving_type or "per_serving",
                "serving_size": serving_size,
                "serving_unit": None,
                "per100_basis": (
                    serving_type
                    if serving_type in ("per_100g", "per_100ml")
                    else None
                ),
            }
            # Recompute scalability for legacy direct callers.
            if basis_info["declared"] in ("per_serving", "per_container"):
                if isinstance(serving_size, (int, float)) and serving_size > 0:
                    basis_info["per100_basis"] = "per_100g"

        # Already per 100g / 100ml: never scale again.
        if serving_type in ("per_100g", "per_100ml"):
            return round(value, 2)

        # Per serving / per container: scale once when possible.
        if serving_type in ("per_serving", "per_container"):
            if basis_info.get("per100_basis") is None:
                logger.warning(
                    "UnitConverter: declared basis '%s' has no usable serving "
                    "size for nutrient '%s'; per-100 value left as None.",
                    serving_type,
                    nutrient,
                )
                return None

            size = basis_info.get("serving_size")
            if not size or float(size) <= 0:
                return None

            return round((value / float(size)) * 100, 2)

        # Unknown basis: never assume the raw number is per-100g.
        logger.warning(
            "UnitConverter: unknown serving basis '%s' for nutrient '%s'; "
            "per-100 value left as None.",
            serving_type,
            nutrient,
        )
        return None

    def convert_all(self, parsed_result):
        return self.convert(parsed_result)
