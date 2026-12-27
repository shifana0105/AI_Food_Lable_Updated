"""Generic nutrition value parser.

Extracts ``{label, value, unit}`` entries from single OCR lines using
label-specific patterns first, then a generic ``<label> <value> <unit>``
fallback whose label is resolved later by the alias normaliser.

OCR tolerance:
    - Accepts comma decimals (``"1,5 g"``) — value is cleaned before float().
    - Accepts optional ``':'`` / ``'-'`` separators between label and value.
    - Accepts ``'<'`` / ``'less than'`` prefixes before the value.
    - Expects text to have already been through ``ocr_normaliser.normalize_text``
      so unit-separator variants (``3.3.mg``, ``3·3mg``, etc.) are already
      resolved to canonical ``"3.3 mg"`` form.
"""

import re

from app.core.logger import get_logger

logger = get_logger(__name__)

# Number tolerant of comma decimals: "7", "7.5", "7,5"
_NUM = r'([0-9]+(?:[.,][0-9]+)?)'

# Optional separators / comparison markers between label and value, so
# "Sodium approx 170 mg" and "Sugars less than 1 g" still match the
# nutrient-specific patterns (and keep their canonical label).
_SEP = (
    r'\s*[:/\-]?\s*'
    r'(?:(?:<|≤|less\s+than|lower\s+than|>|≥|greater\s+than|more\s+than|'
    r'~|≈|approx\.?|approximately|about|max(?:imum)?|up\s*to)\s*)?'
)

# Optional " / OtherLanguage" suffix on bilingual labels (e.g.
# "Energy/Evepyeia 492 kcal", "Fat/Artapo 24 g", "Sugars/ano 49 g").
_BILINGUAL = r'(?:\s*/\s*[A-Za-z\u00C0-\u024F]+)?'

# Lines that actually carry an energy label (used to guard kcal/kJ
# value scanning so a bare table value like "1962 kJ" or a non-energy
# row with kJ does not become the energy entry).
_ENERGY_LABEL_RE = re.compile(
    r'Energie|Énergie|Energy|Energ[vy]|Calories|Calorles|Calorie|Cal\.?',
    re.I,
)


def _to_float(raw: str) -> float:
    """Convert an OCR number (possibly comma-decimal) to float."""
    return float(raw.replace(',', '.'))


# A comparison marker that appears immediately BEFORE a nutrient number,
# e.g. "Sugars less than 1 g" or "Sugars < 1g". The value is a threshold,
# not an exact measurement, so it must be kept as such.
_COMPARATOR_RE = re.compile(
    r'(<|≤|less\s+than|lower\s+than|under|below|max(?:imum)?|up\s*to|'
    r'>|≥|greater\s+than|higher\s+than|more\s+than|over|above|'
    r'approx\.?|approximately|about|~|≈|±)\s*$',
    re.I,
)


def _comparison_before(line: str, index: int):
    """Return '<', '>', '~' or None for the marker before ``index``.

    ``index`` is the start of the matched number. Only the text just
    before the number is inspected, so a comparator elsewhere on the
    line cannot attach to the wrong nutrient.
    """
    m = _COMPARATOR_RE.search(line[:index])
    if not m:
        return None

    token = m.group(1).lower()

    if token in ('<', '≤', 'less than', 'lower than', 'under', 'below'):
        return '<'
    if token.startswith('max') or token.startswith('up'):
        return '<'
    if token in ('>', '≥', 'greater than', 'higher than', 'more than', 'over', 'above'):
        return '>'
    return '~'


class GenericNutritionParser:

    def __init__(self):

        # Order matters: more specific patterns first.
        # Saturated Fat / Trans Fat BEFORE bare Fat.
        # Added Sugar / "of which" variants BEFORE plain Sugars.
        self.patterns = [

            # ── Energy / Calories ───────────────────────────────────────
            # Allows OCR table artifacts between label and number
            # (e.g. "Calories Calories fromFat 100") and French Energie.
            ('energy', re.compile(
                rf'(?:Energie|Énergie|Energy|Energ[vy]|Calories|Calorles|'
                rf'Calorie|Cal\.?)'
                rf'{_BILINGUAL}'
                rf'[^\d%]{{0,25}}?'
                rf'{_NUM}\s*(kcal|kj)?',
                re.I,
            ), 'kcal'),

            # ── Added Sugar (5 patterns — most specific first) ──────────
            # A: "Includes 14g Added Sugars" (value BEFORE label)
            ('added_sugar', re.compile(
                rf'Includes{_SEP}{_NUM}\s*(g|mg)?\s*(?:of\s*)?Added\s*Sug',
                re.I,
            ), 'g'),

            # B: "of which Added Sugars 30g" / "of whichAdded 30g"
            ('added_sugar', re.compile(
                rf'of\s+which\s*added\s*sug[a-z]*{_SEP}{_NUM}\s*(g|mg)?',
                re.I,
            ), 'g'),

            # C: "of which added 30g" — "Sugars" absent or on next line
            ('added_sugar', re.compile(
                rf'of\s+which\s*added{_SEP}{_NUM}\s*(g|mg)?',
                re.I,
            ), 'g'),

            # D: "of which sugars 30g" (UK / EU phrasing)
            ('added_sugar', re.compile(
                rf'of\s+which\s+sugars?{_SEP}{_NUM}\s*(g|mg)?',
                re.I,
            ), 'g'),

            # E: "Added Sugars 5g" / "Added Sugar 5g"
            ('added_sugar', re.compile(
                rf'Added\s*Sug[a-z]*{_SEP}{_NUM}\s*(g|mg)?',
                re.I,
            ), 'g'),

            # ── Saturated Fat ───────────────────────────────────────────
            ('saturated_fat', re.compile(
                rf'(?:Saturated\s*Fat|SaturatedFat|Saturates|'
                rf'of\s*which\s*saturates|'
                rf'dont\s*satur[ée]e?s?|satur[ée]e?s?|'
                rf'acides?\s*gras\s*satur[ée]e?s?)'
                rf'{_BILINGUAL}{_SEP}{_NUM}\s*(g|mg)?',
                re.I,
            ), 'g'),

            # ── Trans Fat ───────────────────────────────────────────────
            ('trans_fat', re.compile(
                rf'(?:Trans\s*Fat|TransFat)'
                rf'{_BILINGUAL}{_SEP}{_NUM}\s*(g|mg)?',
                re.I,
            ), 'g'),

            # ── Cholesterol ─────────────────────────────────────────────
            ('cholesterol', re.compile(
                rf'Cholest[a-z]*{_BILINGUAL}{_SEP}{_NUM}\s*(mg|g)?',
                re.I,
            ), 'mg'),

            # ── Total / Bare Fat ────────────────────────────────────────
            # Matches "Total Fat", "Total Fats", bare "Fat", "Fats".
            # Two independent guards keep this from also firing inside
            # "Saturated Fat"/"Trans Fat" lines (a real bug found via
            # end-to-end testing: the old (?<!\w) lookbehind only blocks
            # glued forms like "SaturatedFat" — it does NOT block the
            # far more common space-separated "Saturated Fat 2 g", since
            # the character immediately before "Fat" there is a space,
            # not a word character. Without the two extra lookbehinds
            # below, that line would ALSO match here and silently
            # duplicate/overwrite the real Total Fat value with the
            # saturated-fat number whenever a Saturated/Trans Fat line
            # is parsed before the real Total Fat line — which frequently
            # happens once real (non-alphabetical) OCR reading order is
            # in play. The saturated_fat/trans_fat patterns above still
            # run first and are unaffected by this change.
            ('fat', re.compile(
                rf'(?<!Saturated\s)(?<!Saturated)(?<!Trans\s)(?<!Trans)'
                rf'(?:Total\s*Fats?|TotalFat|(?<!\w)Fats?(?!\s*[Aa]cid)|'
                rf'(?:Mati[eè]res?|atieres?)\s*(?:grasses?|qrasses?)|'
                rf'Graisses?)'
                rf'{_BILINGUAL}{_SEP}{_NUM}\s*(g|mg)?',
                re.I,
            ), 'g'),

            # ── Carbohydrates ───────────────────────────────────────────
            ('carbohydrates', re.compile(
                rf'(?:Total\s*Carbohydrates?|TotalCarbohydrates?|'
                rf'Carbohydrates?|Carbohydrales?|Carbs?|Glucides?|'
                rf'[Gg]?lucides?|[Uu]cides?)'
                rf'{_BILINGUAL}{_SEP}{_NUM}\s*(g|mg)?',
                re.I,
            ), 'g'),

            # ── Sugars (never "Added Sugars") ───────────────────────────
            ('sugars', re.compile(
                rf'(?<!Added\s)(?<!added\s)'
                rf'(?:Total\s*Sugars?|TotalSugars?|Sugars?|'
                rf'dont\s*sucres?[a-z]?|sucres?)'
                rf'{_BILINGUAL}{_SEP}{_NUM}\s*(g|mg)?',
                re.I,
            ), 'g'),

            # ── Dietary Fibre ───────────────────────────────────────────
            ('fiber', re.compile(
                rf'(?:Dietary\s*Fib(?:er|re)|DietaryFib(?:er|re)|'
                rf'Fib(?:er|re)|Roughage|'
                rf'(?:Fibres?|[A-Za-z]?ores?)\s*alimentaires?|Fibres?)'
                rf'{_BILINGUAL}{_SEP}{_NUM}\s*(g|mg)?',
                re.I,
            ), 'g'),

            # ── Sodium ──────────────────────────────────────────────────
            ('sodium', re.compile(
                rf'(?:Sodium|Sodlum|S0dium)'
                rf'{_BILINGUAL}{_SEP}{_NUM}\s*(mg|g)?',
                re.I,
            ), 'mg'),

            # ── Salt ────────────────────────────────────────────────────
            ('salt', re.compile(
                rf'(?:Salt|Sa1t|Sel)'
                rf'{_BILINGUAL}{_SEP}{_NUM}\s*(g|mg)',
                re.I,
            ), 'g'),

            # ── Protein ─────────────────────────────────────────────────
            # Covers "Total Protein", "Plant Protein", bare "Protein",
            # and labels with a parenthetical note like "Protein (N×6.25)".
            ('protein', re.compile(
                rf'(?:(?:Total|Plant|Whey|Casein|Soy|Milk)\s+)?'
                rf'(?:Proteins?|Prot[ée]ines?|Proteln|Prote1n|Pr0tein|Prot\.?)'
                rf'(?:\s*\([^){{0,40}}]*\))?'      # optional "(N×6.25)" etc.
                rf'{_BILINGUAL}{_SEP}{_NUM}\s*(g|mg)?',
                re.I,
            ), 'g'),
        ]

        # Generic fallback: "<label> <value> <unit>".
        # The raw label is returned as-is and resolved by the alias normaliser.
        self.fallback = re.compile(
            rf'^\s*([A-Za-z][A-Za-z .:\-\'()]{{1,50}}?)'
            rf'{_SEP}{_NUM}\s*(g|mg|mcg|kcal|kj)\b',
            re.I,
        )

    # ------------------------------------------------------------------

    def extract_nutrients(self, line: str):
        """Extract all nutrient entries from a single (normalised) line.

        Returns a list of dicts: ``[{"label", "value", "unit"}, ...]``.
        An empty list means no nutrient was recognised on this line.
        """
        nutrients = []
        matched_labels = set()

        for label, pattern, default_unit in self.patterns:

            # Skip if we already found this label on this line
            if label in matched_labels:
                continue

            # Energy: when a line prints both kJ and kcal, prefer kcal so
            # "2350 kJ / 566 kca" returns 566 kcal, not 2350 kJ. OCR may
            # drop the final 'l' (kca), so accept kcal? as well.
            if label == 'energy' and _ENERGY_LABEL_RE.search(line):
                m = re.search(
                    r'(\d+(?:[.,]\d+)?)\s*kcal?\b', line, re.I
                )
                if m is None:
                    m = re.search(
                        r'(\d+(?:[.,]\d+)?)\s*kj\b', line, re.I
                    )
                if m is not None:
                    unit = 'kj' if m.group(0).lower().endswith('kj') else 'kcal'
                    nutrients.append({
                        'label': label,
                        'value': _to_float(m.group(1)),
                        'unit': unit,
                        'comparison': _comparison_before(line, m.start(1)),
                    })
                    matched_labels.add(label)
                    continue

            m = pattern.search(line)
            if not m:
                continue

            value = _to_float(m.group(1))
            explicit_unit = m.group(2) if m.lastindex and m.lastindex >= 2 else None
            unit = explicit_unit or default_unit
            unit = unit.lower()
            if unit == 'kca':
                unit = 'kcal'
            # A unitless mass over 100 g is an OCR-corrupted cell (for
            # example "ucides 669" from "Glucides 69 g"), not a real
            # per-100 g amount.  Do not silently turn it into 669 g.
            if (
                explicit_unit is None
                and label not in ('energy', 'sodium')
                and unit in ('g', 'mg')
                and value > 100
            ):
                logger.debug(
                    'Skipping implausible unitless value on line %r: %s %s',
                    line, value, unit,
                )
                continue
            comparison = _comparison_before(line, m.start(1))

            nutrients.append({
                'label': label,
                'value': value,
                'unit': unit,
                'comparison': comparison,
            })
            matched_labels.add(label)

        if nutrients:
            return nutrients

        # Fallback: generic "<label> <value> <unit>" (alias-resolved later)
        m = self.fallback.search(line)
        if m:
            raw_label = m.group(1).strip()
            value = _to_float(m.group(2))
            unit = m.group(3).lower()
            logger.debug(
                'GenericNutritionParser fallback: label=%r value=%s unit=%s',
                raw_label, value, unit,
            )
            nutrients.append({
                'label': raw_label,
                'value': value,
                'unit': unit,
                'comparison': _comparison_before(line, m.start(2)),
            })

        return nutrients


# ---------------------------------------------------------------------------
# Standalone test
# ---------------------------------------------------------------------------

if __name__ == '__main__':
    _LINES = [
        'Energy 374 kcal',
        'Total Fat 8 g',
        'Saturated Fat 3 g',
        'Trans Fat 0 g',
        'Carbohydrate 34 g',
        'Total Sugars 52 g',
        'of whichAdded 30 g',
        'Dietary Fiber 3.5 g',
        'Protein 5 g',
        'Total Protein 7.0 g',
        'Sodium 120 mg',
        'Salt 0.3 g',
    ]

    parser = GenericNutritionParser()
    for ln in _LINES:
        result = parser.extract_nutrients(ln)
        print(f'{ln!r:50s} → {result}')
