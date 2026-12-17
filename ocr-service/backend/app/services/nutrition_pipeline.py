from app.services.nutrition_parser_v2 import NutritionParserV2
from app.services.unit_converter import UnitConverter
from app.services.feature_validator import FeatureValidator
from app.services.ml_predictor import MLPredictor, FEATURE_ORDER
from app.services.nutrition_engine import NutritionEngine


class NutritionPipeline:
    """
    Complete nutrition prediction pipeline.

    OCR Text
        ↓
    Nutrition Parser
        ↓
    Unit Converter
        ↓
    Feature Validator
        ↓
    Nutrition Knowledge Engine  (authoritative score/grade)
        ↓
    ML Predictor  (estimated fallback grade, used only when the rule
                   engine had too little data to score confidently)
    """

    def __init__(self, predictor=None, engine=None):

        self.parser = NutritionParserV2()

        self.converter = UnitConverter()

        self.validator = FeatureValidator()

        self.engine = engine or NutritionEngine()

        self.predictor = predictor or MLPredictor()

    # ----------------------------------------------------------

    def process(self, clean_text: str, raw_text: str = None):

        """
        Executes the entire nutrition prediction pipeline.

        Args:
            clean_text: Merged/normalised OCR text from TextProcessor.
            raw_text:   Optional unmerged line-by-line OCR text.  Passed
                        to NutritionParserV2 for ingredient extraction so
                        that one-per-line ingredient layouts (no trailing
                        commas) are correctly split rather than merged
                        into a single space-separated blob.

        Returns:

        {
            parsed_label,
            ml_features,
            analysis,
            prediction
        }
        """

        # Step 1
        parsed_label = self.parser.parse(
            clean_text, raw_text=raw_text
        )

        # Step 2
        # Record the detected basis (declared + per-100 target). Values that
        # cannot be converted safely stay None.
        parsed_label["nutrition_basis"] = self.converter.resolve_basis(
            parsed_label
        )
        converted_features = self.converter.convert_all(
            parsed_label
        )

        # Step 3
        validated_features = self.validator.validate(
            converted_features
        )

        # Step 4
        # Nutrition Knowledge Engine (deterministic, rule-based).
        # Uses the pre-validation converted features so that missing
        # nutrients (None) are reported as "not detected" instead of
        # being scored as zero.
        analysis = self.engine.evaluate(
            converted_features
        )

        # Step 5
        # IMPORTANT: the ML models are given `converted_features`
        # (pre-validation, missing nutrients stay None -> NaN), NOT
        # `validated_features` (which zero-fills anything missing).
        # A zero-filled "sugar: 0g" is indistinguishable from a
        # genuinely sugar-free product — passing that to a trained
        # model would systematically bias every incomplete scan toward
        # a falsely healthy-looking grade. See ml_predictor.py.
        model_input = {key: converted_features.get(key) for key in FEATURE_ORDER}
        prediction = self.predictor.predict_from_dict(model_input)

        # The ML grade is only meaningful as a stand-in when the rule
        # engine couldn't produce its own authoritative score — flag
        # that explicitly so callers never present an "estimated" grade
        # as if it were "measured".
        prediction["is_estimated"] = analysis.general_score is None

        return {

            "parsed_label": parsed_label,

            # Raw converted per-100g features: None means "not detected",
            # never a fabricated 0. The validator's zero-filled copy is
            # only for the ML fallback, not for display or scoring.
            "ml_features": converted_features,

            "analysis": analysis.to_dict(),

            "prediction": prediction

        }

    def process_parsed_label(self, parsed_label):
        """
        Executes the pipeline starting from an already
        structured parsed_label (e.g. Gemini output).

        Skips the OCR parser completely.
        """

        # Step 1
        parsed_label["nutrition_basis"] = self.converter.resolve_basis(
            parsed_label
        )
        converted_features = self.converter.convert_all(
            parsed_label
        )

        # Step 2
        validated_features = self.validator.validate(
            converted_features
        )

        # Step 3
        analysis = self.engine.evaluate(
            converted_features
        )

        # Step 4 (see the note in process() above — same missingness fix)
        model_input = {key: converted_features.get(key) for key in FEATURE_ORDER}
        prediction = self.predictor.predict_from_dict(model_input)
        prediction["is_estimated"] = analysis.general_score is None

        return {

            "parsed_label": parsed_label,

            "ml_features": converted_features,

            "analysis": analysis.to_dict(),

            "prediction": prediction

        }


# ----------------------------------------------------------------------
# Standalone Test
# ----------------------------------------------------------------------

if __name__ == "__main__":

    sample_text = """
    Nutrition Facts

    Serving Size 34 g

    Energy 160 kcal

    Total Fat 7 g

    Saturated Fat 2 g

    Carbohydrates 25 g

    Sugars 14 g

    Dietary Fiber 1 g

    Protein 2 g

    Sodium 135 mg

    Ingredients:
    Wheat Flour, Sugar, Palm Oil,
    Cocoa Powder, Corn Starch,
    Raising Agents,
    Salt,
    Soy Lecithin

    Contains Wheat and Soy.
    """

    pipeline = NutritionPipeline()

    result = pipeline.process(sample_text)

    from pprint import pprint

    pprint(result)
