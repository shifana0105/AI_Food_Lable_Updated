"""Reusable food-label regression tests.

Covers:
  - Lay's Classic 28 g label (reference regression case)
  - comparison operators (<, >, exact) through parse + JSON serializer
  - per-serving / per-100g / per-100ml basis detection and conversion
  - missing serving size and missing nutrients (never treated as 0)
  - allergen uncertainty states
  - existing label formats (cookies, EU per-100g cereal)
"""

import pytest

from app.services.allergen_detector import AllergenDetector
from app.services.generic_nutrition_parser import GenericNutritionParser
from app.services.json_formatter import JSONFormatter
from app.services.nutrition_pipeline import NutritionPipeline
from app.services.serving_parser import ServingParser


LAYS_TEXT = """LAY'S
Classic Potato Chips
Nutrition Facts
About 15 servings per container
Serving size 1 oz (28g/About 15 chips)
Amount per serving
Calories 160
% Daily Value*
Total Fat 10g 13%
Saturated Fat 1.5g 8%
Trans Fat 0g
Cholesterol 0mg 0%
Sodium 170mg 7%
Potassium 350mg 8%
Total Carbohydrate 15g 5%
Dietary Fiber 1g 4%
Total Sugars less than 1g
Protein 2g
Ingredients: Potatoes, vegetable oil (sunflower, corn and/or canola oil), and salt.
"""


@pytest.fixture(scope="module")
def pipeline():
    return NutritionPipeline()


# ---------------------------------------------------------------------------
# Lay's Classic reference case
# ---------------------------------------------------------------------------

def test_lays_serving_and_values(pipeline):
    result = pipeline.process(LAYS_TEXT)
    parsed = result["parsed_label"]

    # "servings per container" must NOT win over "per serving".
    assert parsed["serving"] == {"size": 28.0, "unit": "g", "type": "per_serving"}

    n = parsed["nutrition"]
    assert n["energy"] == {"value": 160.0, "unit": "kcal", "comparison": None}
    assert n["fat"]["value"] == 10.0
    assert n["saturated_fat"]["value"] == 1.5
    assert n["sodium"]["value"] == 170.0 and n["sodium"]["unit"] == "mg"
    assert n["carbohydrates"]["value"] == 15.0
    assert n["fiber"]["value"] == 1.0
    assert n["protein"]["value"] == 2.0

    # "<1 g" keeps its operator and value — never silently becomes exact 1 g.
    assert n["sugars"] == {"value": 1.0, "unit": "g", "comparison": "<"}

    assert parsed["minerals"]["potassium"] == {"value": 350.0, "unit": "mg"}
    joined = " ".join(parsed["ingredients"]).lower()
    assert "potatoes" in joined and "vegetable oil" in joined and "salt" in joined


def test_lays_per_100_conversion(pipeline):
    result = pipeline.process(LAYS_TEXT)
    parsed = result["parsed_label"]
    f = result["ml_features"]

    assert f["energy_100g"] == pytest.approx(571.43, abs=0.01)
    assert f["fat_100g"] == pytest.approx(35.71, abs=0.01)
    assert f["saturated-fat_100g"] == pytest.approx(5.36, abs=0.01)
    # 170 mg / 28 g * 100 = 607.14 mg -> stored as 0.61 g (2 dp feature rounding).
    assert f["sodium_100g"] == pytest.approx(0.607, abs=0.005)
    assert f["carbohydrates_100g"] == pytest.approx(53.57, abs=0.01)
    assert f["fiber_100g"] == pytest.approx(3.57, abs=0.01)
    assert f["proteins_100g"] == pytest.approx(7.14, abs=0.01)
    assert f["sugars_100g"] == pytest.approx(3.57, abs=0.01)

    # Missing nutrient stays None, not 0.
    assert f["added_sugars_100g"] is None

    basis = parsed["nutrition_basis"]
    assert basis["declared"] == "per_serving"
    assert basis["per100_basis"] == "per_100g"
    assert basis["converted"] is True
    assert basis["conversion_factor"] == pytest.approx(100 / 28, rel=1e-5)

    # Original per-serving values are preserved untouched.
    assert parsed["nutrition"]["energy"]["value"] == 160.0


def test_lays_standard_score_recalculated(pipeline):
    result = pipeline.process(LAYS_TEXT)
    analysis = result["analysis"]

    # Per-100g rule engine result (was wrongly 73/B when per-serving
    # numbers were scored as if they were per 100 g).
    assert analysis["general_score"] == 51
    assert analysis["nutrition_grade"] == "C"
    assert analysis["general_score"] != 73
    assert any("High Energy Density" in w for w in analysis["warnings"])


def test_lays_label_standard_and_allergen_uncertainty(pipeline):
    result = pipeline.process(LAYS_TEXT)
    parsed = result["parsed_label"]

    assert parsed["label_standard"] == "FDA"

    info = parsed["allergen_info"]
    assert info["status"] == "no_match_detected"
    assert info["ingredient_list_found"] is True
    assert info["advisory_found"] is False
    assert info["declared"] == []
    assert info["from_ingredients"] == []
    assert info["may_contain"] == []
    assert parsed["allergens"] == []


# ---------------------------------------------------------------------------
# Comparison operators
# ---------------------------------------------------------------------------

def test_comparison_operators_parsed_and_serialized():
    parser = GenericNutritionParser()
    less = parser.extract_nutrients("Total Sugars less than 1 g")[0]
    assert less["value"] == 1.0 and less["comparison"] == "<"

    greater = parser.extract_nutrients("Sodium > 5 mg")[0]
    assert greater["value"] == 5.0 and greater["comparison"] == ">"

    exact = parser.extract_nutrients("Protein 10 g")[0]
    assert exact["value"] == 10.0 and exact["comparison"] is None

    # Comparison survives parser -> JSON formatter (API model).
    formatter = JSONFormatter()
    parsed = {
        "serving": {"size": 28.0, "unit": "g", "type": "per_serving"},
        "nutrition": {
            "sugars": {"value": 1.0, "unit": "g", "comparison": "<"},
            "sodium": {"value": 5.0, "unit": "mg", "comparison": ">"},
            "protein": {"value": 10.0, "unit": "g", "comparison": None},
        },
        "ingredients": [],
        "allergens": [],
        "allergen_info": {"status": "insufficient"},
        "nutrition_basis": {"declared": "per_serving", "per100_basis": "per_100g"},
        "label_standard": "FDA",
    }
    formatted = formatter.format(
        processing_time_seconds=0.0,
        lines=[],
        raw_text="",
        clean_text="",
        parsed_label=parsed,
        ml_features={},
    ).model_dump()
    n = formatted["parsed_label"]["nutrition"]
    assert n["sugars"]["comparison"] == "<" and n["sugars"]["value"] == 1.0
    assert n["sodium"]["comparison"] == ">" and n["sodium"]["value"] == 5.0
    assert n["protein"]["comparison"] is None and n["protein"]["value"] == 10.0
    assert formatted["parsed_label"]["label_standard"] == "FDA"
    assert formatted["parsed_label"]["nutrition_basis"]["per100_basis"] == "per_100g"


# ---------------------------------------------------------------------------
# Serving-size parser variants
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    "text,expected",
    [
        ("About 15 servings per container\nServing size 1 oz (28g/About 15 chips)",
         {"size": 28.0, "unit": "g", "type": "per_serving"}),
        ("Serving Size 2 cookies (28 g)", {"size": 28.0, "unit": "g", "type": "per_serving"}),
        ("Serving size: 30 g", {"size": 30.0, "unit": "g", "type": "per_serving"}),
        ("Serving Size\n250 ml", {"size": 250.0, "unit": "ml", "type": "per_serving"}),
        ("Serving size 1 cup (240 ml)", {"size": 240.0, "unit": "ml", "type": "per_serving"}),
        ("Nutritional information per 100 g", {"size": 100.0, "unit": "g", "type": "per_100g"}),
        ("Typical values per 100 ml", {"size": 100.0, "unit": "ml", "type": "per_100ml"}),
        ("Servings per container 5\nServing size 30 g",
         {"size": 30.0, "unit": "g", "type": "per_serving"}),
        ("Per container\nCalories 250", {"size": None, "unit": None, "type": "per_container"}),
        # No usable weight: never invent one.
        ("Serving size 1 bar", {"size": None, "unit": None, "type": "per_serving"}),
    ],
)
def test_serving_parser_variants(text, expected):
    assert ServingParser().parse(text) == expected


# ---------------------------------------------------------------------------
# Basis handling / conversion safety
# ---------------------------------------------------------------------------

def test_eu_per_100g_label_not_scaled_twice(pipeline):
    text = """Typical values per 100 g
Energy 480 kcal
Total Fat 17 g
Saturated Fat 3 g
Carbohydrate 60 g
Total Sugars 5 g
Dietary Fiber 6 g
Protein 8 g
Sodium 400 mg
"""
    result = pipeline.process(text)
    parsed = result["parsed_label"]
    features = result["ml_features"]

    assert parsed["serving"] == {"size": 100.0, "unit": "g", "type": "per_100g"}
    assert parsed["nutrition_basis"]["per100_basis"] == "per_100g"
    assert parsed["nutrition_basis"]["converted"] is False
    assert features["energy_100g"] == 480.0
    assert features["fat_100g"] == 17.0
    assert features["saturated-fat_100g"] == 3.0
    assert features["carbohydrates_100g"] == 60.0
    assert features["sugars_100g"] == 5.0
    assert features["fiber_100g"] == 6.0
    assert features["proteins_100g"] == 8.0
    assert features["sodium_100g"] == 0.4  # 400 mg -> 0.4 g, no scaling


def test_per_100ml_beverage_label(pipeline):
    text = """Typical values per 100 ml
Energy 42 kcal
Total Fat 0 g
Total Sugars 10 g
Protein 0 g
"""
    result = pipeline.process(text)
    assert result["parsed_label"]["serving"]["type"] == "per_100ml"
    assert result["parsed_label"]["nutrition_basis"]["per100_basis"] == "per_100ml"
    assert result["ml_features"]["energy_100g"] == 42.0
    assert result["ml_features"]["sugars_100g"] == 10.0


def test_per_serving_volume_label_scales_to_100ml(pipeline):
    text = """Nutrition Facts
Serving size 250 ml
Amount per serving
Energy 42 kcal
Total Sugars 10 g
Protein 1 g
"""
    result = pipeline.process(text)
    parsed = result["parsed_label"]
    assert parsed["serving"] == {"size": 250.0, "unit": "ml", "type": "per_serving"}
    assert parsed["nutrition_basis"]["per100_basis"] == "per_100ml"
    assert result["ml_features"]["energy_100g"] == pytest.approx(16.8, abs=0.01)
    assert result["ml_features"]["sugars_100g"] == 4.0
    assert result["ml_features"]["proteins_100g"] == 0.4


def test_missing_serving_size_never_scored_as_per100(pipeline):
    text = """Nutrition Facts
Amount per serving
Calories 160
Total Fat 10 g
Sugars 1 g
Sodium 170 mg
"""
    result = pipeline.process(text)
    parsed = result["parsed_label"]
    features = result["ml_features"]
    analysis = result["analysis"]

    assert parsed["serving"]["type"] == "per_serving"
    assert parsed["serving"]["size"] is None
    assert parsed["nutrition_basis"]["per100_basis"] is None
    assert parsed["nutrition_basis"]["scalable"] is False

    # No per-100 values can be computed safely -> all None.
    assert all(v is None for v in features.values())

    # Printed values are still preserved.
    assert parsed["nutrition"]["energy"]["value"] == 160.0

    # Cannot score per-100 rules -> unknown score, not the old 73/B.
    assert analysis["general_score"] is None
    assert analysis["nutrition_grade"] == "unknown"


def test_unusable_serving_unit_not_guessed(pipeline):
    text = """Nutrition Facts
Serving size 1 bar
Amount per serving
Calories 200
Protein 5 g
"""
    result = pipeline.process(text)
    assert result["parsed_label"]["nutrition_basis"]["per100_basis"] is None
    assert result["ml_features"]["energy_100g"] is None
    assert result["analysis"]["general_score"] is None


def test_missing_nutrients_stay_none_not_zero(pipeline):
    text = """Nutrition Facts
Serving size 30 g
Amount per serving
Energy 150 kcal
Total Fat 4 g
Protein 5 g
"""
    result = pipeline.process(text)
    features = result["ml_features"]
    parsed = result["parsed_label"]

    assert features["sugars_100g"] is None
    assert features["fiber_100g"] is None
    assert features["saturated-fat_100g"] is None

    # The engine must not treat missing sugar as 0 g ("Low Sugar").
    reasons = result["analysis"]["positive_reasons"] + result["analysis"]["negative_reasons"]
    assert "Low Sugar" not in reasons
    assert "Low Saturated Fat" not in reasons
    assert "Low Fiber" not in reasons

    formatter = JSONFormatter()
    dumped = formatter.format(0.0, [], "", "", parsed_label=parsed, ml_features=features).model_dump()
    assert dumped["parsed_label"]["nutrition"]["sugars"]["value"] is None
    assert dumped["ml_features"]["sugars_100g"] is None


# ---------------------------------------------------------------------------
# Allergen assessment
# ---------------------------------------------------------------------------

def test_allergen_declared_and_ingredient():
    detector = AllergenDetector()
    info = detector.assess(
        ["Wheat Flour", "Sugar"],
        "INGREDIENTS: Wheat Flour, Sugar\nContains: Wheat and Soy.",
    )
    assert "gluten" in info["declared"]
    assert "soy" in info["declared"]
    assert "gluten" in info["from_ingredients"]
    assert info["status"] == "contains"
    assert "gluten" in info["detected"]


def test_allergen_may_contain_is_distinct():
    detector = AllergenDetector()
    info = detector.assess(
        ["Potatoes", "Salt"],
        "INGREDIENTS: Potatoes, Salt\nMay contain peanuts.",
    )
    assert info["may_contain"] == ["peanuts"]
    assert info["declared"] == []
    assert info["from_ingredients"] == []
    assert info["advisory_found"] is True
    assert info["status"] == "may_contain"
    assert "peanuts" in info["detected"]


def test_allergen_no_match_not_presented_as_certified_free():
    detector = AllergenDetector()
    info = detector.assess(
        ["Rice", "Water"],
        "INGREDIENTS: Rice, Water\nGluten free.",
    )
    assert "gluten" not in info["detected"]
    assert info["status"] == "no_match_detected"
    assert info["ingredient_list_found"] is True


def test_allergen_insufficient_information():
    detector = AllergenDetector()
    info = detector.assess([], "Nutrition Facts\nEnergy 100 kcal")
    assert info["status"] == "insufficient"
    assert info["ingredient_list_found"] is False


# ---------------------------------------------------------------------------
# Labels standard detection
# ---------------------------------------------------------------------------

def test_label_standard_detection(pipeline):
    eu = pipeline.parser.parse(
        "Typical values per 100 g\n"
        "Reference intake of an average adult (8400 kJ / 2000 kcal)\n"
        "Energy 480 kcal\n"
    )
    assert eu["label_standard"] == "EU"

    plain = pipeline.parser.parse("Energy 100 kcal\nProtein 2 g\n")
    assert plain["label_standard"] == "unknown"


# ---------------------------------------------------------------------------
# Regression labels for existing formats
# ---------------------------------------------------------------------------

def test_regression_cookie_label_per_serving(pipeline):
    text = """Nutrition Facts
Serving Size 34 g
Calories 160
Total Fat 7 g
Saturated Fat 2 g
Trans Fat 0 g
Cholesterol 5 mg
Sodium 135 mg
Total Carbohydrate 25 g
Dietary Fiber 1 g
Total Sugars 14 g
Protein 1 g
INGREDIENTS: Wheat Flour, Sugar, Palm Oil, Cocoa Powder, Salt, Emulsifier (Soy Lecithin).
Contains Wheat and Soy.
"""
    result = pipeline.process(text)
    parsed = result["parsed_label"]
    features = result["ml_features"]

    assert parsed["serving"]["type"] == "per_serving"
    assert parsed["serving"]["size"] == 34.0
    assert features["energy_100g"] == pytest.approx(470.59, abs=0.01)
    assert "gluten" in parsed["allergens"]
    assert "soy" in parsed["allergens"]
    assert parsed["allergen_info"]["status"] == "contains"
    assert result["analysis"]["general_score"] is not None


def test_regression_per100_label_with_salt(pipeline):
    text = """Typical values per 100 g
Energy 379 kcal
Fat 5 g
Saturates 0.7 g
Carbohydrate 67 g
Sugars 17 g
Fibre 10 g
Protein 7 g
Salt 0.9 g
"""
    result = pipeline.process(text)
    parsed = result["parsed_label"]
    features = result["ml_features"]

    assert parsed["serving"]["type"] == "per_100g"
    assert features["energy_100g"] == 379.0
    # Salt 0.9 g -> sodium 360 mg -> 0.36 g per 100 g.
    assert features["sodium_100g"] == pytest.approx(0.36, abs=0.01)
    assert result["analysis"]["general_score"] is not None
    assert result["analysis"]["nutrition_grade"] in ("A", "B", "C", "D", "E")


def test_real_ocr_typos_lays_image(pipeline):
    """OCR errors seen on the real Lay's image: "Cholesterol Omg",
    "Ingredianls" header typo, and "Vitamin E 6%" (%DV only)."""
    text = """Nutrition Facts Serving Size 1 oz 28 g/About 15 chips)
Amaunt Per Serving Calories 160
Calories fromFat90
Lays %Daily Value*
Total Fat 10 g
16%
SaturatedFat1.5 g
8%
Trans Fat0 g
Cholesterol Omg 0%
Classic Sodium 170 mg
7%
Potassium 350 mg
10%
Total Carbohydrates 15 g
5%
Dietary Fiber 1 g
5%
Sugars less than 1 g
Protein 2 g
Vitamin A 0%
VitaminC10%
Calcium 0%
Vitamin E 6%
Thiamin4%
Niacin6%
Magnesium4%
Zinc2%
Ingredianls:Potatoes,Vegetable Oil (Sunflower, Corn and/or CanolaOi),andSalt Percent Daly Values are based ona 2,00D calorie
diet. Your dally values may be higher or lower depending on your calorle needs:
Talal Fat Less.than Calories 2.000
65 g
300 mg
20 g
"""
    result = pipeline.process(text, raw_text=text)
    parsed = result["parsed_label"]

    # Letter O read as zero: Cholesterol 0 mg must be extracted as 0, not missing.
    assert parsed["nutrition"]["cholesterol"]["value"] == 0.0
    assert parsed["nutrition"]["cholesterol"]["unit"] == "mg"

    # Header typo still yields the real ingredient list and a no-match status.
    joined = " ".join(parsed["ingredients"]).lower()
    assert "potatoes" in joined and "vegetable oil" in joined and "salt" in joined
    assert "andsalt" not in joined
    assert parsed["allergen_info"]["status"] == "no_match_detected"
    assert parsed["allergen_info"]["ingredient_list_found"] is True

    # Nutrients before the %DV heading still parse normally.
    assert parsed["minerals"]["potassium"] == {"value": 350.0, "unit": "mg"}

    # %DV-only Vitamin E must not steal "20 g" from the footnote table.
    vit_e = parsed["vitamins"].get("vitamin_e")
    assert vit_e is None or vit_e.get("value") is None


def test_ocr_letter_o_before_unit_normalized():
    from app.utils.ocr_normalizer import normalize_line

    assert "Omg" not in normalize_line("Cholesterol Omg 0%")
    assert "0 mg" in normalize_line("Cholesterol Omg 0%")
    # A real word containing O before a unit is not touched when not a number.
    assert normalize_line("Protein 2 g") == "Protein 2 g"


def test_new_fields_survive_api_model(pipeline):
    result = pipeline.process(LAYS_TEXT)
    formatted = JSONFormatter().format(
        processing_time_seconds=0.1,
        lines=[],
        raw_text="",
        clean_text="",
        parsed_label=result["parsed_label"],
        ml_features=result["ml_features"],
        analysis=result["analysis"],
        prediction=result["prediction"],
    ).model_dump()

    label = formatted["parsed_label"]
    assert label["allergen_info"]["status"] == "no_match_detected"
    assert label["nutrition_basis"]["per100_basis"] == "per_100g"
    assert label["label_standard"] == "FDA"
    assert label["nutrition"]["sugars"]["comparison"] == "<"
    assert formatted["ml_features"]["energy_100g"] == pytest.approx(571.43, abs=0.01)


def test_french_per100_lindt_ocr_basis_and_values(pipeline):
    """Real French per-100g OCR: \"POUR 100g\", no accents, comma
    decimals, kJ+kcal pair, \"Sel\" (salt) instead of sodium."""
    text = """INFORMATIONS NUTRITIONNELLES
POUR 100g:
Energie 2350 kJ/566 kca
Matieres grasses 41g
dont saturees 24g
Glucides 35g
-dont sucres 30g
Proteines 9,5g
Sel 0,02 g
"""
    result = pipeline.process(text)
    parsed = result["parsed_label"]
    n = parsed["nutrition"]

    assert parsed["serving"] == {"size": 100.0, "unit": "g", "type": "per_100g"}
    assert n["energy"] == {"value": 566.0, "unit": "kcal", "comparison": None}
    assert n["fat"]["value"] == 41.0
    assert n["saturated_fat"]["value"] == 24.0
    assert n["carbohydrates"]["value"] == 35.0
    assert n["sugars"]["value"] == 30.0
    assert n["protein"]["value"] == 9.5
    assert n["salt"]["value"] == 0.02
    # Salt 0.02 g -> 8 mg sodium, stored as 0.01 g per 100 g for scoring.
    assert n["sodium"] == {"value": 8.0, "unit": "mg"}
    assert result["ml_features"]["energy_100g"] == 566.0
    assert result["ml_features"]["sodium_100g"] == pytest.approx(0.01, abs=0.01)
    assert result["analysis"]["general_score"] is not None


def test_bilingual_greek_split_lines_and_unavailable_values(pipeline):
    """Real English/Greek label: slash bilingual names, label/value split
    across OCR lines, and missing rows that must stay unavailable."""
    text = """Portions per pack:/
Nutrition intormation 100g
AatPoOLkEC
nAnpoooptes 2063KJ
Energy/Evepyeia 492kcal
Fat/Artapo 24g
ofwhich saturates/
14g
anotaonoia.kopcoueva Carbohydrate/
65g
Yoataveoakee ofwnichsugars/ano 49g
"""
    result = pipeline.process(text)
    parsed = result["parsed_label"]
    n = parsed["nutrition"]

    # \"Portions per pack\" is a package count, not a per-container basis.
    assert parsed["serving"] == {"size": 100.0, "unit": "g", "type": "per_100g"}
    assert n["energy"] == {"value": 492.0, "unit": "kcal", "comparison": None}
    assert n["fat"]["value"] == 24.0
    assert n["saturated_fat"]["value"] == 14.0
    assert n["carbohydrates"]["value"] == 65.0
    assert n["sugars"]["value"] == 49.0

    # OCR never captured these rows: they must not become 0.
    for missing in ("fiber", "protein", "sodium", "trans_fat", "added_sugar"):
        assert missing not in n
    features = result["ml_features"]
    assert features["fiber_100g"] is None
    assert features["proteins_100g"] is None
    assert features["sodium_100g"] is None
    assert result["analysis"]["general_score"] is not None


def test_cheerios_ocr_typos_energy_protein_and_standard(pipeline):
    """Real per-serving cereal OCR: \"Calories Calories fromFat 100\",
    glued \"Proteln3g\", and \"%Dally Valuo\"."""
    from app.utils.ocr_normalizer import normalize_line

    assert normalize_line("Proteln3g") == "Protein3 g"

    text = """Serving Size 1 cup 28g
Nutrition Facts Servings Per Container about 18
Children Calories Calories fromFat 100
15
150
%Dally Valuo 3%
1.5g
Total Fat 2g
Saturated Fat 0.5g
Trans Fat Og 3%
Cholesterol Omg
Sodlum 140mg
Carbohydrate20g
Dletary Fiber 3g
Sugars1g
Proteln3g
"""
    result = pipeline.process(text)
    parsed = result["parsed_label"]
    n = parsed["nutrition"]

    assert parsed["serving"] == {"size": 28.0, "unit": "g", "type": "per_serving"}
    assert parsed["label_standard"] == "FDA"
    assert n["energy"] == {"value": 100.0, "unit": "kcal", "comparison": None}
    assert n["protein"] == {"value": 3.0, "unit": "g", "comparison": None}
    assert n["fat"]["value"] == 2.0
    assert n["saturated_fat"]["value"] == 0.5
    assert n["sodium"]["value"] == 140.0
    assert n["carbohydrates"]["value"] == 20.0
    assert n["fiber"]["value"] == 3.0
    assert n["sugars"]["value"] == 1.0

    # Per-serving values must be scaled for scoring.
    assert result["ml_features"]["energy_100g"] == pytest.approx(357.14, abs=0.01)
    assert result["ml_features"]["proteins_100g"] == pytest.approx(10.71, abs=0.01)


def test_french_dual_column_twix_ocr_uses_100g_column(pipeline):
    """Real dual-column (per 100 g / per 20 g) French OCR with percent-DV
    noise, split sugar row and corrupted rows that must stay missing."""
    text = """Informationd 100g
1
nutritionnelled (20 g)
1962kJ
392kJ
Energie 5%
467kcal
93 kcal
atieres qrasses 17 g
3,5g
5%
ont acides gras satures 5,6g
1,1g
6%
ucides 669
14g
5%
dontsucresd 7%
32g
6,3g
Roresalimentaires 4,0g
0,8g
Proteines 6,3g
1,3g
3%
S
0,49g
0,10g
2%
"""
    result = pipeline.process(text)
    parsed = result["parsed_label"]
    n = parsed["nutrition"]

    assert parsed["serving"] == {"size": 100.0, "unit": "g", "type": "per_100g"}
    # First column values (per 100 g), not the 20 g column or %DV.
    assert n["energy"] == {"value": 467.0, "unit": "kcal", "comparison": None}
    assert n["fat"]["value"] == 17.0
    assert n["saturated_fat"]["value"] == 5.6
    assert n["sugars"]["value"] == 32.0
    assert n["fiber"]["value"] == 4.0
    assert n["protein"]["value"] == 6.3

    # \"ucides 669\" is corrupt OCR with no unit: must not become 669 g or
    # 669 kcal; salt/sodium row is unreadable (label \"S\"): stays missing.
    assert "carbohydrates" not in n
    assert "sodium" not in n
    assert "salt" not in n
    features = result["ml_features"]
    assert features["carbohydrates_100g"] is None
    assert features["sodium_100g"] is None
    assert result["analysis"]["general_score"] is not None


# ---------------------------------------------------------------------------
# Multi-column geometry normalisation
# ---------------------------------------------------------------------------

def _ocr_line(text, x1, y1, x2, y2, confidence=0.95):
    from app.services.ocr_engine import OCRLineResult

    return OCRLineResult(
        text=text,
        confidence=confidence,
        bounding_box=[[x1, y1], [x2, y1], [x2, y2], [x1, y2]],
    )


def test_table_layout_normalizer_twix_geometry_selects_100g_and_repairs_cells(pipeline):
    """Real Twix geometry: 100 g column is selected, not the 20 g column.

    The two suspicious cells (OCR \"669\" and truncated \"S\") are repaired
    through the cell re-OCR hook; the repaired values are then parsed.
    """
    from app.services.table_layout_normalizer import TableLayoutNormalizer

    lines = [
        _ocr_line("Information", 50, 40, 220, 90),
        _ocr_line("100g", 430, 40, 550, 95),
        _ocr_line("(20 g)", 590, 95, 700, 150),
        _ocr_line("Energie", 55, 180, 160, 240),
        _ocr_line("1962kJ", 435, 170, 565, 210),
        _ocr_line("392kJ", 585, 170, 700, 210),
        _ocr_line("467kcal", 430, 230, 600, 275),
        _ocr_line("93 kcal", 584, 230, 700, 275),
        _ocr_line("atieres qrasses", 80, 280, 290, 340),
        _ocr_line("17 g", 430, 285, 520, 350),
        _ocr_line("3,5g", 583, 290, 680, 345),
        _ocr_line("ont acides gras satures", 75, 330, 425, 390),
        _ocr_line("5,6g", 405, 350, 520, 406),
        _ocr_line("1,1g", 586, 350, 675, 403),
        _ocr_line("ucides", 80, 390, 175, 445),
        _ocr_line("669", 425, 410, 515, 470),
        _ocr_line("14g", 586, 413, 663, 465),
        _ocr_line("dontsucresd", 70, 450, 215, 510),
        _ocr_line("32g", 425, 470, 515, 530),
        _ocr_line("6,3g", 582, 471, 673, 523),
        _ocr_line("Roresalimentaires", 65, 500, 335, 578),
        _ocr_line("4,0g", 425, 533, 520, 587),
        _ocr_line("0,8g", 581, 533, 670, 581),
        _ocr_line("Proteines", 65, 553, 194, 617),
        _ocr_line("6,3g", 425, 593, 518, 645),
        _ocr_line("1,3g", 580, 590, 669, 642),
        _ocr_line("S", 67, 610, 108, 651, confidence=0.78),
        _ocr_line("0,49g", 425, 650, 539, 703),
        _ocr_line("0,10g", 576, 650, 686, 697),
    ]

    normalizer = TableLayoutNormalizer()
    normalizer._repair_value_cell = lambda image, engine, line: (
        "69" if line.text == "669" else None
    )
    normalizer._repair_label_cell = lambda image, engine, line: (
        "Sel" if line.text == "S" else None
    )

    normalized = normalizer.normalize(lines, image=None, ocr_engine=object())
    texts = [line.text for line in normalized]

    assert "ucides 69 g" in texts
    assert "Sel 0,49g" in texts
    # Per-20-g values must not be selected for the per-100-g rows.
    assert "atieres qrasses 17 g" in texts
    assert "3,5g" not in texts
    assert "14g" not in texts

    result = pipeline.process("\n".join(texts))
    parsed = result["parsed_label"]
    n = parsed["nutrition"]
    assert parsed["serving"] == {"size": 100.0, "unit": "g", "type": "per_100g"}
    assert n["energy"] == {"value": 467.0, "unit": "kcal", "comparison": None}
    assert n["fat"]["value"] == 17.0
    assert n["saturated_fat"]["value"] == 5.6
    assert n["carbohydrates"]["value"] == 69.0
    assert n["sugars"]["value"] == 32.0
    assert n["fiber"]["value"] == 4.0
    assert n["protein"]["value"] == 6.3
    assert n["salt"]["value"] == 0.49 and n["salt"]["unit"] == "g"
    assert n["sodium"] == {"value": 196.0, "unit": "mg"}
    assert result["ml_features"]["carbohydrates_100g"] == 69.0
    assert result["ml_features"]["sodium_100g"] == pytest.approx(0.2, abs=0.01)


def test_table_layout_normalizer_repairs_merged_truncated_salt_line(pipeline):
    """Real OCR can merge the truncated label and value as "S 0,49g"."""
    from app.services.table_layout_normalizer import TableLayoutNormalizer

    lines = [
        _ocr_line("Information", 50, 40, 220, 90),
        _ocr_line("100 g", 430, 40, 550, 95),
        _ocr_line("(20 g)", 590, 95, 700, 150),
        _ocr_line("Energie", 55, 180, 160, 240),
        _ocr_line("467 kcal", 430, 190, 600, 240),
        _ocr_line("93 kcal", 584, 190, 700, 240),
        _ocr_line("Glucides", 80, 280, 200, 335),
        _ocr_line("69 g", 425, 290, 515, 345),
        _ocr_line("14 g", 586, 290, 663, 345),
        _ocr_line("Proteines", 65, 380, 194, 440),
        _ocr_line("6,3 g", 425, 390, 518, 445),
        _ocr_line("1,3 g", 580, 390, 669, 445),
        _ocr_line("S 0,49g", 67, 480, 108, 525, confidence=0.78),
    ]
    normalizer = TableLayoutNormalizer()
    normalizer._repair_label_cell = lambda image, engine, line: (
        "Sel" if line.text.strip() == "S" else None
    )
    normalized = normalizer.normalize(lines, image=None, ocr_engine=object())
    texts = [line.text for line in normalized]
    assert "Sel 0,49g" in texts
    result = pipeline.process("\n".join(texts))
    n = result["parsed_label"]["nutrition"]
    assert n["salt"]["value"] == 0.49
    assert n["salt"]["unit"] == "g"


def test_table_layout_normalizer_selects_per_serving_column_on_dual_column_label():
    """A dual-column per-serving label must select the serving column, not 100 g."""
    from app.services.table_layout_normalizer import TableLayoutNormalizer

    lines = [
        _ocr_line("Nutrition Facts", 40, 20, 300, 60),
        _ocr_line("Serving size 30 g", 40, 65, 300, 100),
        _ocr_line("Amount per serving", 40, 105, 300, 140),
        _ocr_line("Per serving", 430, 105, 560, 140),
        _ocr_line("Per 100 g", 590, 105, 700, 140),
        _ocr_line("Total Fat", 40, 180, 180, 230),
        _ocr_line("10 g", 430, 180, 520, 230),
        _ocr_line("3 g", 590, 180, 660, 230),
        _ocr_line("Protein", 40, 260, 160, 310),
        _ocr_line("5 g", 430, 260, 510, 310),
        _ocr_line("1.5 g", 590, 260, 680, 310),
    ]
    normalized = TableLayoutNormalizer().normalize(lines)
    texts = [line.text for line in normalized]
    assert "Total Fat 10 g" in texts
    assert "Protein 5 g" in texts
    assert "3 g" not in texts
    assert "1.5 g" not in texts


def test_split_label_and_multiple_value_lines_keep_first_column(pipeline):
    text = """Nutrition Facts
Serving size 30 g
Amount per serving
Total Fat
10 g
3 g
5%
Protein
5 g
1.5 g
"""
    result = pipeline.process(text)
    n = result["parsed_label"]["nutrition"]
    assert n["fat"]["value"] == 10.0
    assert n["protein"]["value"] == 5.0


# ---------------------------------------------------------------------------
# FSSAI / Indian label standard
# ---------------------------------------------------------------------------

def test_fssai_label_standard_and_nutrients(pipeline):
    text = """FSSAI Lic. No. 100123456789
Nutritional Information per 100g
Energy 450 kcal
Protein 8 g
Carbohydrate 60 g
Total Sugars 20 g
Added Sugars 10 g
Total Fat 18 g
Saturated Fat 6 g
Trans Fat 0 g
Cholesterol 0 mg
Sodium 400 mg
"""
    result = pipeline.process(text)
    parsed = result["parsed_label"]
    n = parsed["nutrition"]

    assert parsed["label_standard"] == "FSSAI"
    assert parsed["serving"] == {"size": 100.0, "unit": "g", "type": "per_100g"}
    assert n["energy"]["value"] == 450.0
    assert n["protein"]["value"] == 8.0
    assert n["carbohydrates"]["value"] == 60.0
    assert n["sugars"]["value"] == 20.0
    assert n["added_sugar"]["value"] == 10.0
    assert n["fat"]["value"] == 18.0
    assert n["saturated_fat"]["value"] == 6.0
    assert n["trans_fat"]["value"] == 0.0
    assert n["cholesterol"]["value"] == 0.0
    assert n["sodium"]["value"] == 400.0
    assert result["ml_features"]["sodium_100g"] == pytest.approx(0.4, abs=0.01)
