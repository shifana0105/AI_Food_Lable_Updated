"""Serving information parser.

Detects the nutrition declaration basis (per 100 g, per 100 ml,
per serving, per container) and extracts the serving size from
OCR label text.

Produces a normalized serving structure:
    {"size": float | None, "unit": str | None, "type": str}
"""

import re
import time
from typing import Any, Dict, Optional

from app.core.logger import get_logger

logger = get_logger(__name__)

_NUM = r"([0-9]+(?:[.,][0-9]+)?)"


class ServingParser:
    """Parses serving basis and serving size from label text."""

    PER_100G = "per_100g"
    PER_100ML = "per_100ml"
    PER_SERVING = "per_serving"
    PER_CONTAINER = "per_container"

    # Phrases such as "servings per container" / "servings per pack"
    # describe how many servings the package holds. They are NOT a
    # declaration basis. Strip them before basis detection, otherwise
    # "per container" would wrongly win over "per serving" on every
    # US-style label ("About 15 servings per container").
    _SERVINGS_PER_PACK_RE = re.compile(
        r"\b(?:servings?|portions?)\s*per\s*(?:container|pack(?:age)?|bottle|can|pouch|box|carton|jar|bag)\b|"
        r"\bportions?\s*par\s*(?:paquet|sachet|bo[iî]te|bouteille|emballage)\b",
        re.I,
    )

    _BASIS_PATTERNS = (
        (re.compile(
            r"per\s*100\s*g(?:ram)?s?\b|/\s*100\s*g\b|pour\s*100\s*g(?:rammes?)?\b",
            re.I,
        ), PER_100G),
        # Nutrition table header that declares values per 100 g, including
        # OCR / French / bilingual variants such as "POUR 100g:",
        # "Nutrition intormation 100g" and "Informationd 100g".
        (re.compile(
            r"(?:nutrition\w*|information\w*)[^\n]{0,25}\b100\s*g\b", re.I,
        ), PER_100G),
        # Standalone table-column header: "100 g" / "100g" / "Pour 100 g".
        (re.compile(r"(?m)^\s*(?:pour\s*)?100\s*g\s*$", re.I), PER_100G),
        (re.compile(r"per\s*100\s*ml\b|/\s*100\s*ml\b|pour\s*100\s*ml\b", re.I), PER_100ML),
        (re.compile(
            r"(?:nutrition\w*|information\w*)[^\n]{0,25}\b100\s*ml\b", re.I,
        ), PER_100ML),
        (re.compile(r"(?m)^\s*(?:pour\s*)?100\s*ml\s*$", re.I), PER_100ML),
        (re.compile(
            r"per\s*(?:container|pack(?:age)?|bottle|can|pouch)\b", re.I,
        ), PER_CONTAINER),
        (re.compile(
            r"per\s*serving\b|amount\s*per\s*serving|per\s*portion\b", re.I,
        ), PER_SERVING),
    )

    # Parenthesised weight inside a serving-size line. Tolerates extra
    # text after the unit, e.g. "1 oz (28g/About 15 chips)".
    _PAREN_SIZE_RE = re.compile(
        rf"\(\s*(?:about\s*)?{_NUM}\s*(g|grams?|ml|millilit(?:er|re)s?|l|lit(?:er|re)s?)\b[^)]*\)",
        re.I,
    )

    # Bare "<number> <unit>" inside a serving-size line.
    _BARE_SIZE_RE = re.compile(
        rf"{_NUM}\s*(g|grams?|ml|millilit(?:er|re)s?|l|lit(?:er|re)s?)\b",
        re.I,
    )

    # Lines that describe the serving size.
    _SERVING_LINE_RE = re.compile(
        r"serving\s*size|servlng\s*size|serving\s*slze|"
        r"per\s*serving|portion\s*size",
        re.I,
    )

    _UNIT_NORMALIZE = {
        "g": "g",
        "gram": "g",
        "grams": "g",
        "gm": "g",
        "gms": "g",
        "ml": "ml",
        "milliliter": "ml",
        "milliliters": "ml",
        "millilitre": "ml",
        "millilitres": "ml",
        "l": "l",
        "liter": "l",
        "liters": "l",
        "litre": "l",
        "litres": "l",
    }

    # ------------------------------------------------------------------

    def parse(self, text: str) -> Dict[str, Any]:
        """Extract normalized serving information from OCR text.

        Returns:
            ``{"size": float|None, "unit": str|None, "type": str}``
        """
        started = time.perf_counter()

        basis = self._detect_basis(text)

        if basis == self.PER_100G:
            result = {"size": 100.0, "unit": "g", "type": basis}

        elif basis == self.PER_100ML:
            result = {"size": 100.0, "unit": "ml", "type": basis}

        else:
            size, unit = self._extract_size(text)
            result = {"size": size, "unit": unit, "type": basis}

        logger.info(
            "ServingParser result: %s (%.4fs).",
            result,
            time.perf_counter() - started,
        )

        return result

    # ------------------------------------------------------------------

    def _detect_basis(self, text: str) -> str:
        # Remove "servings per container"-style package counts first.
        cleaned = self._SERVINGS_PER_PACK_RE.sub(" ", text or "")

        # A dual-column label can print both "Amount per serving" and a
        # "Per 100 g" reference column.  When an explicit serving-size /
        # amount-per-serving declaration is present, the primary printed
        # values are per serving; the per-100 g column is secondary.
        if re.search(
            r"amount\s*per\s*serving|serving\s*size", cleaned, re.I
        ) and re.search(r"per\s*100\s*g\b|\b100\s*g\b", cleaned, re.I):
            return self.PER_SERVING

        for pattern, basis in self._BASIS_PATTERNS:
            if pattern.search(cleaned):
                logger.debug("ServingParser detected basis: %s", basis)
                return basis

        logger.debug(
            "ServingParser found no explicit basis; defaulting to %s",
            self.PER_SERVING,
        )
        return self.PER_SERVING

    # ------------------------------------------------------------------

    def _extract_size(self, text: str):
        """Find the serving size from a serving-size line.

        Prefers a parenthesized weight, e.g. "2 cookies (28 g)" or
        "1 oz (28g/About 15 chips)". Falls back to a bare weight on the
        same line, then to a weight-only line directly below it.
        """
        lines = [line.strip() for line in (text or "").split("\n")]

        for index, line in enumerate(lines):

            if not self._SERVING_LINE_RE.search(line):
                continue

            match = self._PAREN_SIZE_RE.search(line)
            if match is None:
                match = self._BARE_SIZE_RE.search(line)

            if match is None:
                # Serving size label and value on separate OCR lines:
                #   Serving Size
                #   28 g
                for next_line in lines[index + 1:index + 3]:
                    if not next_line:
                        continue
                    # Stop if the next line starts another section.
                    if re.search(r"calories|energy|amount|total\s", next_line, re.I):
                        break
                    match = self._BARE_SIZE_RE.match(next_line)
                    if match:
                        break

            if match is None:
                continue

            size = float(match.group(1).replace(",", "."))
            raw_unit = match.group(2).lower()
            unit = self._UNIT_NORMALIZE.get(raw_unit, raw_unit)

            size, unit = self._normalize_size(size, unit)

            return size, unit

        return None, None

    # ------------------------------------------------------------------

    @staticmethod
    def _normalize_size(size: Optional[float], unit: Optional[str]):
        """Normalize l -> ml so downstream converters stay simple."""
        if size is None or unit is None:
            return size, unit

        if unit == "l":
            return size * 1000.0, "ml"

        return size, unit


# ----------------------------------------------------------------------
# Standalone Test
# ----------------------------------------------------------------------

if __name__ == "__main__":

    samples = [
        "Nutrition Facts\nServing Size 2 cookies (28 g)\nCalories 140",
        "Nutritional Information per 100 g\nEnergy 480 kcal",
        "Typical values per 100 ml\nEnergy 42 kcal",
        "Amount per serving\nServing Size 34 g",
        "Per container\nCalories 250",
        "About 15 servings per container\nServing size 1 oz (28g/About 15 chips)",
    ]

    parser = ServingParser()

    for sample in samples:
        print(parser.parse(sample))
