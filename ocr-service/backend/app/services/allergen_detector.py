"""Allergen detection service.

Detects allergens from the extracted ingredient list and full OCR label
text. All allergen keyword groups live in ``config/allergen_keywords.json``
so the vocabulary can be extended (or trimmed) without any Python change.

The service separates four different situations so the interface never
presents "no keyword matched" as a guarantee of allergen safety:

    declared          - an explicit "Contains: ..." declaration
    from_ingredients  - an allergen-containing ingredient in the list
    may_contain       - a "may contain" / shared-facility / traces advisory
    no_match_detected - ingredient list read, but no matching allergen
    insufficient      - no ingredient list and no allergen declaration
                        could be read from the label
"""

import json
import re
import time
from pathlib import Path
from typing import Dict, List, Optional

from app.core.config import settings
from app.core.logger import get_logger

logger = get_logger(__name__)

_DEFAULT_CONFIG_PATH = settings.CONFIG_FOLDER / "allergen_keywords.json"

# Explicit "Contains: ..." declaration (must not match "may contain").
_DECLARED_RE = re.compile(
    r"(?<!may\s)(?<!may\scontain\s)\bcontains?\b\s*[:\-]?\s*([^\n]+)",
    re.I,
)

# Cross-contamination / precautionary advisory statements.
_MAY_CONTAIN_RE = re.compile(
    r"may\s+contain|may\s+also\s+contain|may\s+be\s+present|"
    r"traces?\s+of|"
    r"(?:manufactured|produced|packed|made)\s+(?:in|on|by)\s+(?:a\s+|an\s+)?"
    r"(?:facility|plant|factory|equipment|line)[^.\n]*|"
    r"shared\s+(?:facility|equipment|equipment\s+with|line)[^.\n]*|"
    r"cross[- ](?:contact|contamination)",
    re.I,
)

# Phrases such as "gluten free" / "free from wheat" are claims of absence,
# not declarations of presence. They must not trigger allergen detection.
_FREE_FROM_RE = re.compile(r"\bfree\s+from\b[^.\n]*", re.I)


class AllergenDetector:
    """Detects allergens from ingredient lists and OCR label text.

    Usage::

        detector = AllergenDetector()
        allergens = detector.detect_combined(ingredients, clean_text)
        info = detector.assess(ingredients, clean_text)
    """

    def __init__(self, config_path: Optional[Path] = None) -> None:
        started = time.perf_counter()

        self._config_path = config_path or _DEFAULT_CONFIG_PATH
        self._allergen_map: Dict[str, List[str]] = self._load_config(
            self._config_path
        )

        logger.info(
            "AllergenDetector initialized with %d allergen groups in %.4fs.",
            len(self._allergen_map),
            time.perf_counter() - started,
        )

    # ------------------------------------------------------------------
    # Config loading
    # ------------------------------------------------------------------

    @staticmethod
    def _load_config(path: Path) -> Dict[str, List[str]]:
        if not path.exists():
            logger.warning(
                "Allergen config not found at %s; allergen detection "
                "will return empty results.",
                path,
            )
            return {}

        with path.open("r", encoding="utf-8") as handle:
            raw = json.load(handle)

        return {
            group: [kw.lower() for kw in keywords]
            for group, keywords in raw.get("allergens", {}).items()
            if not group.startswith("_") and isinstance(keywords, list)
        }

    # ------------------------------------------------------------------
    # Public API
    # ------------------------------------------------------------------

    def detect(self, ingredients: List[str]) -> List[str]:
        """Detect allergens from a parsed ingredient list."""
        joined = " ".join(ingredients or []).lower()
        return self._scan(joined)

    def detect_from_text(self, text: str) -> List[str]:
        """Detect allergens from full OCR label text."""
        return self._scan((text or "").lower())

    def detect_combined(
        self,
        ingredients: List[str],
        text: str,
    ) -> List[str]:
        """Union of allergens found in the ingredient list and label text."""
        started = time.perf_counter()

        from_ingredients = set(self.detect(ingredients))
        from_text = set(self.detect_from_text(text))
        combined = sorted(from_ingredients | from_text)

        logger.info(
            "AllergenDetector found %d allergen(s) in %.4fs: %s",
            len(combined),
            time.perf_counter() - started,
            combined or "none",
        )
        return combined

    def assess(self, ingredients: List[str], text: str) -> Dict:
        """Structured allergen assessment with explicit uncertainty.

        Returns:
            {
              "declared": [...],           # from "Contains: ..." statements
              "from_ingredients": [...],   # found in the ingredient list
              "may_contain": [...],        # from advisory statements
              "detected": [...],           # sorted union of the above
              "status": "contains" | "may_contain" | "no_match_detected"
                        | "insufficient",
              "ingredient_list_found": bool,
              "advisory_found": bool,
              "statement": str | None,     # raw advisory text, if found
            }
        """
        started = time.perf_counter()
        raw = text or ""
        ingredients = ingredients or []

        # 1. Explicit "Contains:" statements -----------------------------
        declared_text_parts = []
        for match in _DECLARED_RE.finditer(raw):
            declared_text_parts.append(match.group(1))
        declared_text = " ".join(declared_text_parts).lower()
        declared = self._scan(declared_text) if declared_text else []

        # 2. Ingredient list ---------------------------------------------
        ingredient_list_found = len(ingredients) > 0
        from_ingredients = self.detect(ingredients) if ingredient_list_found else []

        # 3. Advisory / may-contain statements ---------------------------
        advisory_lines = []
        for line in raw.split("\n"):
            if _MAY_CONTAIN_RE.search(line):
                advisory_lines.append(line.strip())
        advisory_text = " ".join(advisory_lines)
        may_contain = self._scan(advisory_text.lower()) if advisory_text else []
        # Remove anything already declared / present in ingredients from
        # the separate may_contain bucket? No: keeping overlap is useful,
        # the user still needs to see the cross-contact warning.

        declared_section_found = bool(declared_text_parts) or bool(
            re.search(r"allergen", raw, re.I)
        )

        detected = sorted(set(declared) | set(from_ingredients) | set(may_contain))

        if declared or from_ingredients:
            status = "contains"
        elif may_contain:
            status = "may_contain"
        elif not ingredient_list_found and not declared_section_found:
            status = "insufficient"
        else:
            status = "no_match_detected"

        result = {
            "declared": declared,
            "from_ingredients": from_ingredients,
            "may_contain": may_contain,
            "detected": detected,
            "status": status,
            "ingredient_list_found": ingredient_list_found,
            "advisory_found": bool(advisory_lines),
            "statement": advisory_text or (declared_text.strip() or None),
        }

        logger.info(
            "AllergenDetector assessment (%s) in %.4fs: %s",
            status,
            time.perf_counter() - started,
            result,
        )
        return result

    # ------------------------------------------------------------------
    # Internal helpers
    # ------------------------------------------------------------------

    def _scan(self, lower_text: str) -> List[str]:
        """Scan lowercased text for all configured allergen keyword groups."""
        detected: set = set()

        for group, keywords in self._allergen_map.items():
            for keyword in keywords:
                pattern = rf"\b{re.escape(keyword)}\b"
                if re.search(pattern, lower_text):
                    # Ignore "gluten free" / "wheat-free" style absence claims.
                    if re.search(
                        rf"\b{re.escape(keyword)}\s*[-\s]?free\b",
                        lower_text,
                    ):
                        # Only skip if every occurrence on the line is a
                        # free-claim; check text with free-claim phrases removed.
                        cleaned = re.sub(
                            rf"\b(?:[\w-]+\s+){{0,3}}{re.escape(keyword)}\s*[-\s]?free\b",
                            " ",
                            lower_text,
                        )
                        cleaned = _FREE_FROM_RE.sub(" ", cleaned)
                        if not re.search(pattern, cleaned):
                            continue
                    detected.add(group)
                    break

        return sorted(detected)


# ----------------------------------------------------------------------
# Standalone Test
# ----------------------------------------------------------------------

if __name__ == "__main__":

    sample_ingredients = [
        "Wheat Flour",
        "Sugar",
        "Palm Oil",
        "Cocoa Powder (12%)",
        "Corn Starch",
        "Raising Agents (INS 500(ii))",
        "Salt",
        "Emulsifier (Soy Lecithin)",
    ]

    sample_text = """
    INGREDIENTS: Wheat Flour, Sugar, Palm Oil,
    Cocoa Powder (12%), Corn Starch,
    Raising Agents (INS 500(ii)), Salt,
    Emulsifier (Soy Lecithin).
    Contains Wheat and Soy.
    """

    detector = AllergenDetector()

    print("\n--- Allergens from ingredients ---")
    print(detector.detect(sample_ingredients))

    print("\n--- Allergens from text ---")
    print(detector.detect_from_text(sample_text))

    print("\n--- Combined ---")
    print(detector.detect_combined(sample_ingredients, sample_text))

    print("\n--- Assessment ---")
    print(detector.assess(sample_ingredients, sample_text))
