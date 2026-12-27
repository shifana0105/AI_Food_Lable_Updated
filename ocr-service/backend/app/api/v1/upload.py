"""Image upload and health-scoring pipeline endpoint (v1).

Flow (PaddleOCR is the sole, primary label-reading engine):
1. Validate the uploaded image (type, size, decodability).
2. Preprocess it with OpenCV (resize, denoise, contrast, sharpen, deskew) so
   PaddleOCR gets the cleanest possible input.
3. Run PaddleOCR text detection + recognition.
4. Reconstruct true reading order from the detections' bounding boxes
   (LayoutReconstructor) — PaddleOCR's raw detection order is not guaranteed
   to match a table's visual row/column layout.
5. Clean/normalize/merge the OCR lines (TextProcessor).
6. Run the OCR text through the full nutrition-parsing pipeline
   (OCR normalization -> serving/nutrition/ingredient/allergen extraction ->
   unit conversion -> validation -> deterministic NutritionEngine scoring ->
   trained ML model prediction).
7. Return OCR text, parsed label, ML features, analysis and prediction to the client.

Gemini Vision is left as an optional fallback when GEMINI_API_KEY is configured.
A scan that yields no usable text returns a clear, actionable error instead of a
"successful" response with an empty/fabricated result.
"""

import base64
import json
import os
import re
import time
from io import BytesIO

import cv2
import httpx
import numpy as np
import pillow_avif  # noqa: F401 - registers AVIF plugin for Pillow
from fastapi import APIRouter, File, UploadFile
from PIL import Image

from app.api.deps import (
    get_json_formatter,
    get_layout_reconstructor,
    get_nutrition_pipeline,
    get_ocr_engine,
    get_preprocessor,
    get_text_processor,
)
from app.core.config import settings
from app.core.exceptions import (
    FileTooLargeError,
    OCRProcessingError,
    ValidationAppError,
)

from app.core.logger import get_logger
from app.models.response import APIResponse, UploadData
from app.services.table_layout_normalizer import TableLayoutNormalizer
from app.utils.image_utils import (
    delete_file,
    is_allowed_extension,
    is_allowed_mime_type,
    is_allowed_size,
    is_decodable_image,
    load_image,
    save_bytes_to_temp,
)
from app.utils.output_utils import save_json

logger = get_logger(__name__)
router = APIRouter(tags=["OCR"])


def _to_pil(image) -> Image.Image | None:
    """Safely converts either a NumPy array or PIL Image into an RGB PIL Image."""
    if image is None:
        return None
    if isinstance(image, np.ndarray):
        if image.ndim == 2:
            return Image.fromarray(image).convert("RGB")
        return Image.fromarray(cv2.cvtColor(image, cv2.COLOR_BGR2RGB))
    return image.convert("RGB")


def lookup_barcode_name(image) -> str | None:
    """Scans image for EAN/UPC barcodes using OpenCV and fetches the real product name."""
    try:
        pil_img = _to_pil(image)
        if pil_img is None:
            return None

        img_bgr = cv2.cvtColor(np.array(pil_img), cv2.COLOR_RGB2BGR)
        detector = cv2.barcode.BarcodeDetector()
        ok, decoded_info, _ = detector.detectAndDecode(img_bgr)

        if ok and decoded_info:
            for code in decoded_info:
                code = str(code).strip()
                if code and len(code) >= 8:
                    resp = httpx.get(
                        f"https://openfoodfacts.org{code}.json",
                        timeout=4.0,
                        headers={"User-Agent": "FoodLabelReader/2.0"},
                    )
                    if resp.status_code == 200:
                        data = resp.json()
                        if data.get("status") == 1:
                            prod = data.get("product", {})
                            name = (
                                prod.get("product_name")
                                or prod.get("product_name_en")
                                or ""
                            ).strip()
                            brand = (prod.get("brands") or "").split(",")[0].strip()
                            if name:
                                if brand and brand.lower() not in name.lower():
                                    return f"{brand} {name}".strip()
                                return name
    except Exception as e:
        logger.warning(f"Barcode lookup skipped: {e}")
    return None


def clean_ocr_label_typos(parsed_label: dict) -> None:
    """Fixes common PaddleOCR misreads in product_name and brand."""
    typo_fixes = {
        r"\bhorlids\b": "Horlicks",
        r"\bhorlick\b": "Horlicks",
        r"\bnuulents\b": "Nutrients",
        r"\bnuutrient\b": "Nutrient",
        r"\bprote[il]n\b": "Protein",
        r"\by[il]ppee\b": "YiPPee!",
        r"\bmagg[il]\b": "Maggi",
        r"\bbr[il]tann[il]a\b": "Britannia",
        r"\bcadbury\b": "Cadbury",
        r"\bnestle\b": "Nestlé",
    }
    for field in ("product_name", "brand"):
        val = parsed_label.get(field)
        if isinstance(val, str) and val.strip():
            for pattern, replacement in typo_fixes.items():
                val = re.sub(pattern, replacement, val, flags=re.IGNORECASE)
            parsed_label[field] = val.strip()


def extract_fallback_product_name(lines: list, raw_text: str, image=None) -> str:
    pil_img = _to_pil(image)

    # 1. Try OpenCV Barcode -> Open Food Facts API
    if pil_img is not None:
        barcode_name = lookup_barcode_name(pil_img)
        if barcode_name:
            return barcode_name

    # 2. Try Gemini Vision (if GEMINI_API_KEY is configured in .env)
    api_key = getattr(settings, "GEMINI_API_KEY", None) or os.getenv("GEMINI_API_KEY")
    if api_key and pil_img is not None:
        try:
            buf = BytesIO()
            pil_img.save(buf, format="JPEG", quality=85)
            img_b64 = base64.b64encode(buf.getvalue()).decode("utf-8")
            gemini_url = (
                "https://googleapis.com"
                f"gemini-2.5-flash:generateContent?key={api_key}"
            )
            prompt = (
                "Identify the exact commercial brand and product name from this food label image and OCR text. "
                "Reply ONLY with the short product name (e.g., 'Oreo Chocolate Sandwich Biscuits' or 'Nissin Cup Noodles').\n"
                f"OCR Text:\n{raw_text[:1000]}"
            )
            payload = {
                "contents": [
                    {
                        "parts": [
                            {"text": prompt},
                            {"inline_data": {"mime_type": "image/jpeg", "data": img_b64}},
                        ]
                    }
                ]
            }
            res = httpx.post(gemini_url, json=payload, timeout=6.0)
            if res.status_code == 200:
                ai_name = (
                    res.json()["candidates"][0]["content"]["parts"][0]["text"].strip()
                )
                if ai_name and len(ai_name) < 60:
                    return ai_name
        except Exception as e:
            logger.warning(f"Gemini name fallback skipped: {e}")

    full_lower = raw_text.lower()

    # 3. Direct Brand & Product Detection
    brand_catalog = {
        "oreo": "Oreo Chocolate Sandwich Biscuits",
        "yippee": "Sunfeast YiPPee! Magic Masala Noodles",
        "maggi": "Maggi 2-Minute Masala Noodles",
        "nissin": "Nissin Cup Noodles",
        "indonissin": "Nissin Cup Noodles",
        "horlicks": "Horlicks Health & Nutrition Drink",
        "protein plus": "Horlicks Protein Plus",
        "bournvita": "Cadbury Bournvita Health Drink",
        "boost": "Boost Health & Energy Drink",
        "complan": "Complan Nutrition & Health Drink",
        "dairy milk": "Cadbury Dairy Milk Chocolate",
        "kitkat": "Nestle KitKat Wafer Bar",
        "5 star": "Cadbury 5 Star Chocolate",
        "snickers": "Snickers Peanut Chocolate Bar",
        "nutella": "Nutella Hazelnut Cocoa Spread",
        "dark fantasy": "Sunfeast Dark Fantasy Choco Fills",
        "bourbon": "Britannia Bourbon Chocolate Biscuits",
        "hide & seek": "Parle Hide & Seek Chocolate Chip Cookies",
        "good day": "Britannia Good Day Butter Cookies",
        "marie gold": "Britannia Marie Gold Biscuits",
        "parle-g": "Parle-G Original Gluco Biscuits",
        "monaco": "Parle Monaco Salted Snacks",
        "krackjack": "Parle Krackjack Sweet & Salty Biscuits",
        "jim jam": "Britannia Treat Jim Jam Biscuits",
        "little hearts": "Britannia Little Hearts Sugar Glazed Biscuits",
        "lay's": "Lay's Classic Salted Potato Chips",
        "lays": "Lay's Potato Chips",
        "kurkure": "Kurkure Masala Munch",
        "bingo": "Bingo! Potato Chips",
        "doritos": "Doritos Nacho Cheese Tortilla Chips",
        "pringles": "Pringles Potato Crisps",
        "kellogg": "Kellogg's Breakfast Cereal",
        "chocos": "Kellogg's Chocos",
        "quaker": "Quaker Rolled Oats",
        "saffola": "Saffola Masala Oats",
        "tropicana": "Tropicana 100% Fruit Juice",
        "real fruit": "Réal Fruit Power Juice",
        "maaza": "Maaza Mango Drink",
        "frooti": "Frooti Mango Drink",
        "coca-cola": "Coca-Cola Original Taste",
        "pepsi": "Pepsi Cola Beverage",
        "sprite": "Sprite Lemon-Lime Beverage",
        "red bull": "Red Bull Energy Drink",
        "monster": "Monster Energy Drink",
        "nescafe": "Nescafé Classic Coffee",
        "bru": "Bru Instant Coffee",
        "amul": "Amul Dairy Product",
        "kissan": "Kissan Mixed Fruit Jam / Ketchup",
        "heinz": "Heinz Tomato Ketchup",
        "haldiram": "Haldiram's Namkeen / Snack",
        "mtr": "MTR Ready-to-Eat Meal",
        "aashirvaad": "Aashirvaad Whole Wheat Product",
        "yogabar": "Yoga Bar Protein / Muesli",
        "muscleblaze": "MuscleBlaze Whey Protein",
    }
    for key, product_title in brand_catalog.items():
        if key in full_lower:
            return product_title

    # 4. Extract any clean ALL-CAPS or Title header from the label
    noise_words = {
        "nutrition", "nutritional", "information", "facts", "supplement",
        "ingredients", "serving", "servings", "size", "per", "100g", "100ml",
        "calories", "energy", "kcal", "protein", "carbohydrate", "carbohydrates",
        "total", "sugar", "sugars", "added", "fat", "saturated", "trans",
        "cholesterol", "sodium", "salt", "fiber", "fibre", "vitamin", "calcium",
        "iron", "potassium", "amount", "daily", "value", "rda", "allergen",
        "contains", "may", "store", "best", "before", "mfg", "exp", "batch",
        "mrp", "net", "wt", "weight", "fssai", "lic", "no", "veg", "non-veg",
        "proprietary", "food", "india", "manufactured", "marketed", "packed",
        "cooking", "directions", "instructions", "pull", "halfway", "boiling",
        "water", "minutes", "visit", "www",
    }
    for line in lines:
        text = line.get("text", "") if isinstance(line, dict) else str(line)
        clean = re.sub(r"[^A-Za-z0-9\s&\-\']", "", text).strip()
        if 3 <= len(clean) <= 35 and sum(c.isdigit() for c in clean) < 2:
            words = [w.lower() for w in clean.split()]
            if not any(w in noise_words for w in words):
                if clean.isupper() or clean.istitle():
                    return clean.title()

    # 5. Smart Category Inference from Ingredients / Nutrition Profile
    if "instant noodles" in full_lower or "noodle" in full_lower:
        return "Instant Masala Noodles"
    if "whey" in full_lower or "soy protein" in full_lower:
        return "Protein Nutrition Supplement"
    if "cocoa" in full_lower and ("wheat flour" in full_lower or "maida" in full_lower):
        return "Chocolate Cream Sandwich Biscuits"
    if "oats" in full_lower:
        return "Rolled Oats Breakfast Cereal"
    if "potato" in full_lower and ("oil" in full_lower or "salt" in full_lower):
        return "Seasoned Potato Chips"
    if "carbonated" in full_lower:
        return "Carbonated Soft Drink"
    if "milk solids" in full_lower:
        return "Dairy Milk Product"
    if "refined wheat flour" in full_lower or "maida" in full_lower:
        return "Baked Savory / Sweet Biscuits"

    return "Packaged Food Product"


def enrich_nutrition_values(image, parsed_label: dict, raw_text: str) -> dict:
    """Extracts missing per-100g nutrients via regex + Gemini Vision and returns canonical extracted values."""
    if not isinstance(parsed_label.get("nutrition"), dict):
        parsed_label["nutrition"] = {}

    nutr = parsed_label["nutrition"]
    extracted = {}

    def _to_float(v) -> float:
        if isinstance(v, dict):
            v = v.get("value")
        try:
            return float(v) if v is not None else 0.0
        except (TypeError, ValueError):
            return 0.0

    def get_val(keys) -> float:
        for k in keys:
            val = _to_float(nutr.get(k))
            if val > 0:
                return val
        return 0.0

    def _is_missing(existing) -> bool:
        if existing is None:
            return True
        if isinstance(existing, dict):
            return existing.get("value") is None
        return False

    # Canonical units for each field. Never write a unitless fallback
    # value: a missing unit blocks unit conversion and per-100g scaling.
    field_units = {
        "energy_kcal": "kcal",
        "protein_g": "g",
        "carbohydrates_g": "g",
        "total_sugars_g": "g",
        "total_fat_g": "g",
        "saturated_fat_g": "g",
        "sodium_mg": "mg",
        "fiber_g": "g",
    }

    def set_val(canonical_name: str, keys: tuple, val: float) -> None:
        if val < 0:
            return
        extracted[canonical_name] = val
        unit = field_units.get(canonical_name)
        for k in keys:
            existing = nutr.get(k)
            if _is_missing(existing):
                # Only fill a truly missing value. A declared 0 (e.g.
                # trans fat 0 g) is real data and must never be overwritten.
                if isinstance(existing, dict):
                    nutr[k] = {
                        **existing,
                        "value": val,
                        "unit": existing.get("unit") or unit,
                    }
                elif existing is None:
                    nutr[k] = {"value": val, "unit": unit, "comparison": None}

    # 1. Instant regex extraction directly from OCR raw_text
    regex_specs = [
        ("energy_kcal", ("energy_kcal", "calories", "energy", "kcal"), r"(?:energy|calories)[^\d]{0,25}(\d+(?:\.\d+)?)"),
        ("protein_g", ("protein_g", "protein", "proteins"), r"protein[^\d]{0,25}(\d+(?:\.\d+)?)"),
        ("carbohydrates_g", ("carbohydrates_g", "carbohydrates", "carbs", "carbohydrate"), r"carbohydrate[^\d]{0,25}(\d+(?:\.\d+)?)"),
        ("total_sugars_g", ("total_sugars_g", "sugars", "sugar", "total_sugars"), r"(?:total\s*)?sugars?[^\d]{0,25}(\d+(?:\.\d+)?)"),
        ("total_fat_g", ("total_fat_g", "total_fat", "fat"), r"total\s*fat[^\d]{0,25}(\d+(?:\.\d+)?)"),
        ("saturated_fat_g", ("saturated_fat_g", "saturated_fat", "saturatedFat"), r"saturated\s*fat[^\d]{0,25}(\d+(?:\.\d+)?)"),
        ("sodium_mg", ("sodium_mg", "sodium"), r"sodium[^\d]{0,25}(\d+(?:\.\d+)?)"),
        ("fiber_g", ("fiber_g", "fiber", "fibre", "dietary_fiber"), r"(?:dietary\s*)?fib(?:er|re)[^\d]{0,25}(\d+(?:\.\d+)?)"),
    ]
    for canon, keys, pat in regex_specs:
        m = re.search(pat, raw_text, flags=re.IGNORECASE)
        if m:
            try:
                set_val(canon, keys, float(m.group(1)))
            except ValueError:
                pass

    # 2. Gemini Vision fallback if Saturated Fat, Sodium, or Protein is still 0
    sat = get_val(("saturated_fat_g", "saturated_fat", "saturatedFat"))
    sod = get_val(("sodium_mg", "sodium"))
    pro = get_val(("protein_g", "protein"))
    if sat > 0 and sod > 0 and pro > 0:
        return extracted

    pil_img = _to_pil(image)
    api_key = getattr(settings, "GEMINI_API_KEY", None) or os.getenv("GEMINI_API_KEY")
    if not api_key or pil_img is None:
        return extracted

    try:
        buf = BytesIO()
        pil_img.save(buf, format="JPEG", quality=88)
        img_b64 = base64.b64encode(buf.getvalue()).decode("utf-8")
        gemini_url = (
            "https://googleapis.com"
            f"gemini-2.5-flash:generateContent?key={api_key}"
        )
        prompt = (
            "Read the nutrition facts table from this food label image. "
            "Extract the PER 100g (or per 100ml) values as numbers only. "
            "Return ONLY valid JSON with these exact keys: "
            '{"energy_kcal": 0, "protein_g": 0, "carbohydrates_g": 0, "total_sugars_g": 0, '
            '"total_fat_g": 0, "saturated_fat_g": 0, "sodium_mg": 0, "fiber_g": 0}\n'
            f"OCR Text:\n{raw_text[:1000]}"
        )
        payload = {
            "contents": [
                {
                    "parts": [
                        {"text": prompt},
                        {"inline_data": {"mime_type": "image/jpeg", "data": img_b64}},
                    ]
                }
            ]
        }
        res = httpx.post(gemini_url, json=payload, timeout=8.0)
        if res.status_code == 200:
            reply = res.json()["candidates"]["content"]["parts"]["text"].strip()
            reply = re.sub(r"^```(?:json)?|```$", "", reply, flags=re.MULTILINE).strip()
            ai_nutr = json.loads(reply)

            field_groups = {
                "energy_kcal": ("energy_kcal", "calories", "energy", "kcal"),
                "protein_g": ("protein_g", "protein", "proteins"),
                "carbohydrates_g": ("carbohydrates_g", "carbohydrates", "carbs", "carbohydrate"),
                "total_sugars_g": ("total_sugars_g", "sugars", "sugar", "total_sugars"),
                "total_fat_g": ("total_fat_g", "total_fat", "fat"),
                "saturated_fat_g": ("saturated_fat_g", "saturated_fat", "saturatedFat"),
                "sodium_mg": ("sodium_mg", "sodium"),
                "fiber_g": ("fiber_g", "fiber", "fibre", "dietary_fiber"),
            }
            for ai_key, target_keys in field_groups.items():
                val = float(ai_nutr.get(ai_key) or 0)
                if val > 0:
                    set_val(ai_key, target_keys, val)
    except Exception as e:
        logger.warning(f"Gemini nutrition fallback skipped: {e}")

    return extracted


@router.post("/upload", response_model=APIResponse[UploadData])
async def upload_label_image(file: UploadFile = File(...)):
    start_time = time.perf_counter()

    if not file or not file.filename:
        raise ValidationAppError("No file provided in request.")

    if not is_allowed_extension(file.filename):
        raise ValidationAppError(
            f"Invalid file type. Allowed extensions: {', '.join(sorted(settings.allowed_extensions))}"
        )

    if not is_allowed_mime_type(file.content_type):
        raise InvalidFileTypeError(
            f"Invalid MIME type '{file.content_type}'. Allowed: {', '.join(sorted(settings.allowed_mime_types))}"
        )

    file_bytes = await file.read()
    if not is_allowed_size(len(file_bytes)):
        raise FileTooLargeError(
            f"File exceeds maximum allowed size of {settings.MAX_FILE_SIZE_MB}MB."
        )

    temp_path = save_bytes_to_temp(file_bytes, file.filename)

    try:
        if not is_decodable_image(temp_path):
            raise InvalidFileTypeError("Uploaded file is corrupted or not a valid image.")

        # Resolve pipeline services
        preprocessor = get_preprocessor()
        ocr_engine = get_ocr_engine()
        layout_reconstructor = get_layout_reconstructor()
        text_processor = get_text_processor()
        pipeline = get_nutrition_pipeline()
        formatter = get_json_formatter()

        # 1. Load + preprocess
        image = load_image(temp_path)

        if image is None:
            raise InvalidFileTypeError("Unable to load the uploaded image.")

        preprocessed_image = preprocessor.process(image)

        # 2. PaddleOCR
        ocr_result = ocr_engine.extract_text(preprocessed_image)
        raw_ocr_lines = ocr_result.lines

        logger.info(
            "OCR detected %d lines, average confidence: %.4f",
            len(raw_ocr_lines),
            ocr_result.average_confidence,
        )

        # 3. Reconstruct true reading order + clean OCR lines
        ordered_lines = layout_reconstructor.reconstruct(raw_ocr_lines)
        cleaned_lines = text_processor.clean_lines(ordered_lines)
        if not cleaned_lines:
            raise OCRProcessingError(
                "The text detected in this image was not usable (too "
                "faint, too small, or too blurry). Try a clearer, "
                "well-lit photo of the label."
            )

        # 3b. Normalise multi-column tables using the OCR geometry.
        # Cell repair works best on the original pixels when preprocessing
        # kept the same dimensions; sharpening/thresholding can erase faint
        # letters (for example "Sel" -> "S").  Fall back to the
        # preprocessed image when resizing changed the coordinate space.
        repair_image = (
            image
            if image.shape[:2] == preprocessed_image.shape[:2]
            else preprocessed_image
        )
        cleaned_lines = TableLayoutNormalizer().normalize(
            cleaned_lines,
            image=repair_image,
            ocr_engine=ocr_engine,
        )

        raw_text = text_processor.build_raw_text(cleaned_lines)
        clean_text = text_processor.build_clean_text(cleaned_lines)

        # 4. Parse + enrich + recalculate score & analysis
        pipeline_result = pipeline.process(clean_text, raw_text=raw_text)
        parsed_label = pipeline_result["parsed_label"]

        extracted_nutrients = enrich_nutrition_values(image, parsed_label, raw_text)
        if extracted_nutrients:
            label_map = {
                "energy_kcal": ("Energy", "kcal"),
                "protein_g": ("Protein", "g"),
                "carbohydrates_g": ("Carbohydrate", "g"),
                "total_sugars_g": ("Total Sugars", "g"),
                "total_fat_g": ("Total Fat", "g"),
                "saturated_fat_g": ("Saturated Fat", "g"),
                "sodium_mg": ("Sodium", "mg"),
                "fiber_g": ("Dietary Fiber", "g"),
            }
            # Do NOT force a "Per 100g" header on a per-serving label:
            # the fallback regex above reads the raw printed values, which
            # may be per serving. Keeping the original basis lets the
            # pipeline scale them correctly instead of mislabelling them
            # as per-100g numbers.
            declared_basis = (parsed_label.get("serving") or {}).get("type")
            if declared_basis in ("per_100g", "per_100ml"):
                header_line = (
                    "Nutritional Information Per 100g"
                    if declared_basis == "per_100g"
                    else "Nutritional Information Per 100ml"
                )
            else:
                header_line = "Nutritional Information"
            synthetic_lines = [header_line] + [
                f"{label_map[k][0]}: {v} {label_map[k][1]}"
                for k, v in extracted_nutrients.items()
                if k in label_map and v >= 0
            ]
            if len(synthetic_lines) > 1:
                synthetic_block = "\n".join(synthetic_lines)
                rescored_result = pipeline.process(
                    f"{clean_text}\n{synthetic_block}",
                    raw_text=f"{raw_text}\n{synthetic_block}",
                )
                pipeline_result["analysis"] = rescored_result.get(
                    "analysis", pipeline_result.get("analysis")
                )
                pipeline_result["ml_features"] = rescored_result.get(
                    "ml_features", pipeline_result.get("ml_features")
                )
                pipeline_result["prediction"] = rescored_result.get(
                    "prediction", pipeline_result.get("prediction")
                )
                if isinstance(rescored_result.get("parsed_label", {}).get("nutrition"), dict):
                    parsed_label["nutrition"].update(
                        rescored_result["parsed_label"]["nutrition"]
                    )

        clean_ocr_label_typos(parsed_label)
        pname = (parsed_label.get("product_name") or "").lower()
        if any(
            w in pname
            for w in (
                "pull back",
                "cooking",
                "directions",
                "boiling",
                "minutes",
                "lid halfway",
                "visit us",
            )
        ):
            parsed_label["product_name"] = ""

        if not parsed_label.get("product_name"):
            parsed_label["product_name"] = extract_fallback_product_name(
                cleaned_lines, raw_text, image=image
            )

        has_usable_data = bool(
            parsed_label.get("nutrition") or parsed_label.get("ingredients")
        )
        if not has_usable_data:
            raise OCRProcessingError(
                "Text was detected, but no nutrition facts or ingredient "
                "list could be recognized in it. Try photographing the "
                "back-of-pack nutrition panel directly, filling the frame."
            )

        elapsed_ms = int((time.perf_counter() - start_time) * 1000)
        response_data = formatter.format(
            processing_time_seconds=round(elapsed_ms / 1000, 3),
            lines=cleaned_lines,
            raw_text=raw_text,
            clean_text=clean_text,
            parsed_label=parsed_label,
            ml_features=pipeline_result.get("ml_features"),
            analysis=pipeline_result.get("analysis"),
            prediction=pipeline_result.get("prediction"),
        )
        save_json(response_data.model_dump(), file.filename)

        return APIResponse(
            success=True,
            message="Image processed successfully.",
            data=response_data,
        )
    finally:
        delete_file(temp_path)
        await file.close()





# """Image upload and health-scoring pipeline endpoint (v1).

# Flow (PaddleOCR is the sole, primary label-reading engine):
#     1. Validate the uploaded image (type, size, decodability).
#     2. Preprocess it with OpenCV (resize, denoise, contrast, sharpen,
#        deskew) so PaddleOCR gets the cleanest possible input.
#     3. Run PaddleOCR text detection + recognition.
#     4. Reconstruct true reading order from the detections' bounding
#        boxes (LayoutReconstructor) — PaddleOCR's raw detection order
#        is not guaranteed to match a table's visual row/column layout.
#     5. Clean/normalize/merge the OCR lines (TextProcessor).
#     6. Run the OCR text through the full nutrition-parsing pipeline
#        (OCR normalization -> serving/nutrition/ingredient/allergen
#        extraction -> unit conversion -> validation -> deterministic
#        NutritionEngine scoring -> trained ML model prediction).
#     7. Return OCR text, parsed label, ML features, analysis and
#        prediction to the client.

# Gemini Vision (app/services/gemini_service.py) is left in the codebase
# for optional future use but is NOT part of this endpoint's live path.

# A scan that yields no usable text (blurry photo, wrong side of the
# package, etc.) returns a clear, actionable error instead of a
# "successful" response with an empty/fabricated result.
# """
# import os 
# import re
# import time
# import httpx
# import cv2
# import numpy as np 
# import pillow_avif
# import base64
# import json
# from io import BytesIO
# from fastapi import APIRouter, Depends, File, UploadFile

# from app.api.deps import (
#     get_json_formatter,
#     get_layout_reconstructor,
#     get_nutrition_pipeline,
#     get_ocr_engine,
#     get_preprocessor,
#     get_text_processor,
# )
# from app.core.config import settings
# from app.core.exceptions import FileTooLargeError, OCRProcessingError, ValidationAppError
# from app.core.logger import get_logger
# from app.models.response import APIResponse, ErrorResponse, UploadData
# from app.services.json_formatter import JSONFormatter
# from app.services.layout_reconstructor import LayoutReconstructor
# from app.services.nutrition_pipeline import NutritionPipeline
# from app.services.ocr_engine import OCREngine
# from app.services.preprocess import ImagePreprocessor
# from app.services.text_processor import TextProcessor
# from app.utils.image_utils import (
#     delete_file,
#     generate_unique_filename,
#     is_allowed_extension,
#     is_allowed_mime_type,
#     is_allowed_size,
#     is_decodable_image,
#     load_image,
#     save_bytes_to_temp,
# )
# from app.utils.output_utils import save_image_copy, save_json

# logger = get_logger(__name__)

# router = APIRouter(tags=["OCR"])

# def _to_pil(image):
#     """Safely converts either a NumPy array or PIL Image into an RGB PIL Image."""
#     if image is None:
#         return None
#     if isinstance(image, np.ndarray):
#         if image.ndim == 2:
#             return Image.fromarray(image).convert("RGB")
#         return Image.fromarray(cv2.cvtColor(image, cv2.COLOR_BGR2RGB))
#     return image.convert("RGB")


# def lookup_barcode_name(image) -> str | None:
#     """Scans image for EAN/UPC barcodes using OpenCV and fetches the real product name."""
#     try:
#         pil_img = _to_pil(image)
#         if pil_img is None:
#             return None
#         img_bgr = cv2.cvtColor(np.array(pil_img), cv2.COLOR_RGB2BGR)
#         detector = cv2.barcode.BarcodeDetector()
#         ok, decoded_info, _, _ = detector.detectAndDecode(img_bgr)
#         if ok and decoded_info:
#             for code in decoded_info:
#                 code = str(code).strip()
#                 if code and len(code) >= 8:
#                     resp = httpx.get(
#                         f"https://openfoodfacts.org{code}.json",
#                         timeout=4.0,
#                         headers={"User-Agent": "FoodLabelReader/2.0"}
#                     )
#                     if resp.status_code == 200:
#                         data = resp.json()
#                         if data.get("status") == 1:
#                             prod = data.get("product", {})
#                             name = (prod.get("product_name") or prod.get("product_name_en") or "").strip()
#                             brand = (prod.get("brands") or "").split(",").strip()
#                             if name:
#                                 return f"{brand} {name}".strip() if brand and brand.lower() not in name.lower() else name
#     except Exception as e:
#         logger.warning(f"Barcode lookup skipped: {e}")
#     return None


# def clean_ocr_label_typos(parsed_label: dict):
#     """Fixes common PaddleOCR misreads in product_name and brand."""
#     typo_fixes = {
#         r"\bhorlids\b": "Horlicks",
#         r"\bhorlick\b": "Horlicks",
#         r"\bnuulents\b": "Nutrients",
#         r"\bnuutrient\b": "Nutrient",
#         r"\bprote[il]n\b": "Protein",
#         r"\by[il]ppee\b": "YiPPee!",
#         r"\bmagg[il]\b": "Maggi",
#         r"\bbr[il]tann[il]a\b": "Britannia",
#         r"\bcadbury\b": "Cadbury",
#         r"\bnestle\b": "Nestlé",
#     }
#     for field in ("product_name", "brand"):
#         val = parsed_label.get(field)
#         if isinstance(val, str) and val.strip():
#             for pattern, replacement in typo_fixes.items():
#                 val = re.sub(pattern, replacement, val, flags=re.IGNORECASE)
#             parsed_label[field] = val.strip()


# def extract_fallback_product_name(lines: list, raw_text: str, image=None) -> str:
#     pil_img = _to_pil(image)

#     # 1. Try OpenCV Barcode -> Open Food Facts API
#     if pil_img is not None:
#         barcode_name = lookup_barcode_name(pil_img)
#         if barcode_name:
#             return barcode_name

#     # 2. Try Gemini Vision (if GEMINI_API_KEY is configured in .env)
#     api_key = getattr(settings, "GEMINI_API_KEY", None) or os.getenv("GEMINI_API_KEY")
#     if api_key and pil_img is not None:
#         try:
#             buf = BytesIO()
#             pil_img.save(buf, format="JPEG", quality=85)
#             img_b64 = base64.b64encode(buf.getvalue()).decode("utf-8")
#             gemini_url = f"https://googleapis.com{api_key}"
#             prompt = (
#                 "Identify the exact commercial brand and product name from this food label image and OCR text. "
#                 "Reply ONLY with the short product name (e.g., 'Oreo Chocolate Sandwich Biscuits' or 'Nissin Cup Noodles').\n"
#                 f"OCR Text:\n{raw_text[:1000]}"
#             )
#             payload = {
#                 "contents": [{
#                     "parts": [
#                         {"text": prompt},
#                         {"inline_data": {"mime_type": "image/jpeg", "data": img_b64}}
#                     ]
#                 }]
#             }
#             res = httpx.post(gemini_url, json=payload, timeout=6.0)
#             if res.status_code == 200:
#                 ai_name = res.json()["candidates"]["content"]["parts"]["text"].strip()
#                 if ai_name and len(ai_name) < 60:
#                     return ai_name
#         except Exception as e:
#             logger.warning(f"Gemini name fallback skipped: {e}")

#     full_lower = raw_text.lower()

#     # 3. Direct Brand & Product Detection
#     brand_catalog = {
#         "oreo": "Oreo Chocolate Sandwich Biscuits",
#         "yippee": "Sunfeast YiPPee! Magic Masala Noodles",
#         "maggi": "Maggi 2-Minute Masala Noodles",
#         "nissin": "Nissin Cup Noodles",
#         "indonissin": "Nissin Cup Noodles",
#         "horlicks": "Horlicks Health & Nutrition Drink",
#         "protein plus": "Horlicks Protein Plus",
#         "bournvita": "Cadbury Bournvita Health Drink",
#         "boost": "Boost Health & Energy Drink",
#         "complan": "Complan Nutrition & Health Drink",
#         "dairy milk": "Cadbury Dairy Milk Chocolate",
#         "kitkat": "Nestle KitKat Wafer Bar",
#         "5 star": "Cadbury 5 Star Chocolate",
#         "snickers": "Snickers Peanut Chocolate Bar",
#         "nutella": "Nutella Hazelnut Cocoa Spread",
#         "dark fantasy": "Sunfeast Dark Fantasy Choco Fills",
#         "bourbon": "Britannia Bourbon Chocolate Biscuits",
#         "hide & seek": "Parle Hide & Seek Chocolate Chip Cookies",
#         "good day": "Britannia Good Day Butter Cookies",
#         "marie gold": "Britannia Marie Gold Biscuits",
#         "parle-g": "Parle-G Original Gluco Biscuits",
#         "monaco": "Parle Monaco Salted Snacks",
#         "krackjack": "Parle Krackjack Sweet & Salty Biscuits",
#         "jim jam": "Britannia Treat Jim Jam Biscuits",
#         "little hearts": "Britannia Little Hearts Sugar Glazed Biscuits",
#         "lay's": "Lay's Classic Salted Potato Chips",
#         "lays": "Lay's Potato Chips",
#         "kurkure": "Kurkure Masala Munch",
#         "bingo": "Bingo! Potato Chips",
#         "doritos": "Doritos Nacho Cheese Tortilla Chips",
#         "pringles": "Pringles Potato Crisps",
#         "kellogg": "Kellogg's Breakfast Cereal",
#         "chocos": "Kellogg's Chocos",
#         "quaker": "Quaker Rolled Oats",
#         "saffola": "Saffola Masala Oats",
#         "tropicana": "Tropicana 100% Fruit Juice",
#         "real fruit": "Réal Fruit Power Juice",
#         "maaza": "Maaza Mango Drink",
#         "frooti": "Frooti Mango Drink",
#         "coca-cola": "Coca-Cola Original Taste",
#         "pepsi": "Pepsi Cola Beverage",
#         "sprite": "Sprite Lemon-Lime Beverage",
#         "red bull": "Red Bull Energy Drink",
#         "monster": "Monster Energy Drink",
#         "nescafe": "Nescafé Classic Coffee",
#         "bru": "Bru Instant Coffee",
#         "amul": "Amul Dairy Product",
#         "kissan": "Kissan Mixed Fruit Jam / Ketchup",
#         "heinz": "Heinz Tomato Ketchup",
#         "haldiram": "Haldiram's Namkeen / Snack",
#         "mtr": "MTR Ready-to-Eat Meal",
#         "aashirvaad": "Aashirvaad Whole Wheat Product",
#         "yogabar": "Yoga Bar Protein / Muesli",
#         "muscleblaze": "MuscleBlaze Whey Protein"
#     }
#     for key, product_title in brand_catalog.items():
#         if key in full_lower:
#             return product_title

#     # 4. Extract any clean ALL-CAPS or Title header from the label
#     noise_words = {
#         "nutrition", "nutritional", "information", "facts", "supplement",
#         "ingredients", "serving", "servings", "size", "per", "100g", "100ml",
#         "calories", "energy", "kcal", "protein", "carbohydrate", "carbohydrates",
#         "total", "sugar", "sugars", "added", "fat", "saturated", "trans",
#         "cholesterol", "sodium", "salt", "fiber", "fibre", "vitamin", "calcium",
#         "iron", "potassium", "amount", "daily", "value", "rda", "allergen",
#         "contains", "may", "store", "best", "before", "mfg", "exp", "batch",
#         "mrp", "net", "wt", "weight", "fssai", "lic", "no", "veg", "non-veg",
#         "proprietary", "food", "india", "manufactured", "marketed", "packed",
#         "cooking", "directions", "instructions", "pull", "halfway", "boiling",
#         "water", "minutes", "visit", "www"
#     }
#     for line in lines:
#         text = line.get("text", "") if isinstance(line, dict) else str(line)
#         clean = re.sub(r"[^A-Za-z0-9\s&\-\']", "", text).strip()
#         if 3 <= len(clean) <= 35 and sum(c.isdigit() for c in clean) < 2:
#             words = [w.lower() for w in clean.split()]
#             if not any(w in noise_words for w in words):
#                 if clean.isupper() or clean.istitle():
#                     return clean.title()

#     # 5. Smart Category Inference from Ingredients / Nutrition Profile
#     if "instant noodles" in full_lower or "noodle" in full_lower:
#         return "Instant Masala Noodles"
#     if "whey" in full_lower or "soy protein" in full_lower:
#         return "Protein Nutrition Supplement"
#     if "cocoa" in full_lower and ("wheat flour" in full_lower or "maida" in full_lower):
#         return "Chocolate Cream Sandwich Biscuits"
#     if "oats" in full_lower:
#         return "Rolled Oats Breakfast Cereal"
#     if "potato" in full_lower and ("oil" in full_lower or "salt" in full_lower):
#         return "Seasoned Potato Chips"
#     if "carbonated" in full_lower:
#         return "Carbonated Soft Drink"
#     if "milk solids" in full_lower:
#         return "Dairy Milk Product"
#     if "refined wheat flour" in full_lower or "maida" in full_lower:
#         return "Baked Savory / Sweet Biscuits"

#     return "Packaged Food Product"


# def enrich_nutrition_values(image, parsed_label: dict, raw_text: str) -> dict:
#     """Extracts missing per-100g nutrients via regex + Gemini Vision and returns canonical extracted values."""
#     if not isinstance(parsed_label.get("nutrition"), dict):
#         parsed_label["nutrition"] = {}
#     nutr = parsed_label["nutrition"]
#     extracted = {}

#     def get_val(keys):
#         for k in keys:
#             v = nutr.get(k)
#             if isinstance(v, dict):
#                 v = v.get("value")
#             if v is not None:
#                 try:
#                     return float(v)
#                 except (TypeError, ValueError):
#                     pass
#         return 0.0

#     def set_val(canonical_name, keys, val):
#         if val <= 0:
#             return
#         extracted[canonical_name] = val
#         for k in keys:
#             existing = nutr.get(k)
#             if isinstance(existing, dict):
#                 if float(existing.get("value") or 0) == 0:
#                     existing["value"] = val
#             elif float(existing or 0) == 0:
#                 nutr[k] = val

#     # 1. Instant regex extraction directly from OCR raw_text
#     regex_specs = [
#         ("energy_kcal", ("energy_kcal", "calories", "energy", "kcal"), r"(?:energy|calories)[^\d]{0,25}(\d+(?:\.\d+)?)"),
#         ("protein_g", ("protein_g", "protein", "proteins"), r"protein[^\d]{0,25}(\d+(?:\.\d+)?)"),
#         ("carbohydrates_g", ("carbohydrates_g", "carbohydrates", "carbs", "carbohydrate"), r"carbohydrate[^\d]{0,25}(\d+(?:\.\d+)?)"),
#         ("total_sugars_g", ("total_sugars_g", "sugars", "sugar", "total_sugars"), r"(?:total\s*)?sugars?[^\d]{0,25}(\d+(?:\.\d+)?)"),
#         ("total_fat_g", ("total_fat_g", "total_fat", "fat"), r"total\s*fat[^\d]{0,25}(\d+(?:\.\d+)?)"),
#         ("saturated_fat_g", ("saturated_fat_g", "saturated_fat", "saturatedFat"), r"saturated\s*fat[^\d]{0,25}(\d+(?:\.\d+)?)"),
#         ("sodium_mg", ("sodium_mg", "sodium"), r"sodium[^\d]{0,25}(\d+(?:\.\d+)?)"),
#         ("fiber_g", ("fiber_g", "fiber", "fibre", "dietary_fiber"), r"(?:dietary\s*)?fib(?:er|re)[^\d]{0,25}(\d+(?:\.\d+)?)"),
#     ]
#     for canon, keys, pat in regex_specs:
#         m = re.search(pat, raw_text, flags=re.IGNORECASE)
#         if m:
#             try:
#                 set_val(canon, keys, float(m.group(1)))
#             except ValueError:
#                 pass

#     # 2. Gemini Vision fallback if Saturated Fat, Sodium, or Protein is still 0
#     sat = get_val(("saturated_fat_g", "saturated_fat", "saturatedFat"))
#     sod = get_val(("sodium_mg", "sodium"))
#     pro = get_val(("protein_g", "protein"))
#     if sat > 0 and sod > 0 and pro > 0:
#         return extracted

#     pil_img = _to_pil(image)
#     api_key = getattr(settings, "GEMINI_API_KEY", None) or os.getenv("GEMINI_API_KEY")
#     if not api_key or pil_img is None:
#         return extracted

#     try:
#         buf = BytesIO()
#         pil_img.save(buf, format="JPEG", quality=88)
#         img_b64 = base64.b64encode(buf.getvalue()).decode("utf-8")
#         gemini_url = f"https://googleapis.com{api_key}"
#         prompt = (
#             "Read the nutrition facts table from this food label image. "
#             "Extract the PER 100g (or per 100ml) values as numbers only. "
#             "Return ONLY valid JSON with these exact keys: "
#             '{"energy_kcal": 0, "protein_g": 0, "carbohydrates_g": 0, "total_sugars_g": 0, '
#             '"total_fat_g": 0, "saturated_fat_g": 0, "sodium_mg": 0, "fiber_g": 0}\n'
#             f"OCR Text:\n{raw_text[:1000]}"
#         )
#         payload = {
#             "contents": [{
#                 "parts": [
#                     {"text": prompt},
#                     {"inline_data": {"mime_type": "image/jpeg", "data": img_b64}}
#                 ]
#             }]
#         }
#         res = httpx.post(gemini_url, json=payload, timeout=8.0)
#         if res.status_code == 200:
#             reply = res.json()["candidates"][0]["content"]["parts"][0]["text"].strip()
#             reply = re.sub(r"^```(?:json)?|```$", "", reply, flags=re.MULTILINE).strip()
#             ai_nutr = json.loads(reply)
#             field_groups = {
#                 "energy_kcal": ("energy_kcal", "calories", "energy", "kcal"),
#                 "protein_g": ("protein_g", "protein", "proteins"),
#                 "carbohydrates_g": ("carbohydrates_g", "carbohydrates", "carbs", "carbohydrate"),
#                 "total_sugars_g": ("total_sugars_g", "sugars", "sugar", "total_sugars"),
#                 "total_fat_g": ("total_fat_g", "total_fat", "fat"),
#                 "saturated_fat_g": ("saturated_fat_g", "saturated_fat", "saturatedFat"),
#                 "sodium_mg": ("sodium_mg", "sodium"),
#                 "fiber_g": ("fiber_g", "fiber", "fibre", "dietary_fiber"),
#             }
#             for ai_key, target_keys in field_groups.items():
#                 val = float(ai_nutr.get(ai_key) or 0)
#                 if val > 0:
#                     set_val(ai_key, target_keys, val)
#     except Exception as e:
#         logger.warning(f"Gemini nutrition fallback skipped: {e}")

#     return extracted


# @router.post("/upload", response_model=APIResponse[UploadData])
# async def upload_label_image(file: UploadFile = File(...)):
#     start_time = time.perf_counter()

#     if not file or not file.filename:
#         raise InvalidFileTypeError("No file provided in request.")

#     if not is_allowed_extension(file.filename):
#         raise InvalidFileTypeError(
#             f"Invalid file type. Allowed extensions: {', '.join(sorted(settings.allowed_extensions))}"
#         )

#     if not is_allowed_mime_type(file.content_type):
#         raise InvalidFileTypeError(
#             f"Invalid MIME type '{file.content_type}'. Allowed: {', '.join(sorted(settings.allowed_mime_types))}"
#         )

#     file_bytes = await file.read()
#     if not is_allowed_size(len(file_bytes)):
#         raise FileTooLargeError(f"File exceeds maximum allowed size of {settings.MAX_FILE_SIZE_MB}MB.")
#     temp_path = save_bytes_to_temp(file_bytes, file.filename)

#     try:
#         # 1. Load + preprocess
#         image = load_image(temp_path)
#         preprocessed_image = image

#         # 2. PaddleOCR
#         ocr_engine = get_ocr_engine()
#         raw_ocr_lines = ocr_engine.extract_text(preprocessed_image)

#         # 3. Reconstruct true reading order
#         cleaned_lines = text_processor.process_ocr_lines(raw_ocr_lines)
#         if not cleaned_lines:
#             raise OCRProcessingError(
#                 "The text detected in this image was not usable (too "
#                 "faint, too small, or too blurry). Try a clearer, "
#                 "well-lit photo of the label."
#             )

#         raw_text = text_processor.build_raw_text(cleaned_lines)
#         clean_text = text_processor.build_clean_text(cleaned_lines)

#         # 4. Parse + enrich + recalculate score & analysis
#         pipeline_result = pipeline.process(clean_text, raw_text=raw_text)
#         parsed_label = pipeline_result["parsed_label"]
#         extracted_nutrients = enrich_nutrition_values(image, parsed_label, raw_text)

#         if extracted_nutrients:
#             synthetic_lines = [
#                 "Nutritional Information Per 100g",
#                 f"Energy (kcal): {extracted_nutrients.get('energy_kcal', 0)}",
#                 f"Protein (g): {extracted_nutrients.get('protein_g', 0)}",
#                 f"Carbohydrate (g): {extracted_nutrients.get('carbohydrates_g', 0)}",
#                 f"Total Sugars (g): {extracted_nutrients.get('total_sugars_g', 0)}",
#                 f"Total Fat (g): {extracted_nutrients.get('total_fat_g', 0)}",
#                 f"Saturated Fat (g): {extracted_nutrients.get('saturated_fat_g', 0)}",
#                 f"Sodium (mg): {extracted_nutrients.get('sodium_mg', 0)}",
#                 f"Dietary Fiber (g): {extracted_nutrients.get('fiber_g', 0)}",
#             ]
#             enriched_text = clean_text + "\n" + "\n".join(synthetic_lines)
#             rescored_result = pipeline.process(enriched_text, raw_text=raw_text + "\n" + "\n".join(synthetic_lines))
#             pipeline_result["analysis"] = rescored_result.get("analysis", pipeline_result.get("analysis"))
#             pipeline_result["ml_features"] = rescored_result.get("ml_features", pipeline_result.get("ml_features"))
#             pipeline_result["prediction"] = rescored_result.get("prediction", pipeline_result.get("prediction"))
#             if isinstance(rescored_result.get("parsed_label", {}).get("nutrition"), dict):
#                 parsed_label["nutrition"].update(rescored_result["parsed_label"]["nutrition"])

#         clean_ocr_label_typos(parsed_label)
#         pname = (parsed_label.get("product_name") or "").lower()
#         if any(w in pname for w in ("pull back", "cooking", "directions", "boiling", "minutes", "lid halfway", "visit us")):
#             parsed_label["product_name"] = ""
#         if not parsed_label.get("product_name"):
#             parsed_label["product_name"] = extract_fallback_product_name(cleaned_lines, raw_text, image=image)

#         has_usable_data = bool(parsed_label.get("nutrition") or parsed_label.get("ingredients"))
#         if not has_usable_data:
#             raise OCRProcessingError(
#                 "Text was detected, but no nutrition facts or ingredient "
#                 "list could be recognized in it. Try photographing the "
#                 "back-of-pack nutrition panel directly, filling the frame."
#             )

#         elapsed_ms = int((time.perf_counter() - start_time) * 1000)

#         response_data = formatter.format(
#             processing_time_seconds=round(elapsed_ms / 1000, 3),
#             lines=cleaned_lines,
#             raw_text=raw_text,
#             clean_text=clean_text,
#             parsed_label=parsed_label,
#             ml_features=pipeline_result.get("ml_features"),
#             analysis=pipeline_result.get("analysis"),
#             prediction=pipeline_result.get("prediction"),
#         )

#         save_json(response_data.model_dump(), file.filename)

#         return APIResponse(
#             success=True,
#             message="Image processed successfully.",
#             data=response_data,
#         )

#     finally:
#         delete_file(temp_path)
#         await file.close()




#         # def lookup_barcode_name(image) -> str | None:
  
# #     """Layer 1: Converts PIL image to OpenCV array, reads barcode, and queries Open Food Facts."""
# #     try:
# #         img_array = np.array(image.convert("RGB"))
# #         detector = cv2.barcode.BarcodeDetector()
# #         retval, decoded_info, _, _ = detector.detectAndDecodeWithType(img_array)
# #         if not retval:
# #             return None
# #         for code in decoded_info:
# #             code = code.strip()
# #             if not code:
# #                 continue
# #             url = f"https://openfoodfacts.org{code}.json"
# #             resp = httpx.get(url, timeout=4.0)
# #             if resp.status_code == 200:
# #                 data = resp.json()
# #                 if data.get("status") == 1:
# #                     product = data.get("product", {})
# #                     name = (
# #                         product.get("product_name_en")
# #                         or product.get("product_name")
# #                         or product.get("generic_name")
# #                     )
# #                     brand = product.get("brands", "").split(",").strip()
# #                     if name:
# #                         return f"{brand} {name}".strip() if brand and brand.lower() not in name.lower() else name.strip()
# #     except Exception as e:
# #         logger.warning(f"Barcode lookup skipped: {e}")
# #     return None
# # def clean_ocr_label_typos(parsed_label: dict):
# #     """Fixes common PaddleOCR character misreads in product_name and brand."""
# #     typo_fixes = {
# #         r"\bhorlids\b": "Horlicks",
# #         r"\bhorlick\b": "Horlicks",
# #         r"\bnuulents\b": "Nutrients",
# #         r"\bnuutrient\b": "Nutrient",
# #         r"\bprote[il]n\b": "Protein",
# #         r"\by[il]ppee\b": "YiPPee!",
# #         r"\bmagg[il]\b": "Maggi",
# #         r"\bbr[il]tann[il]a\b": "Britannia",
# #         r"\bcadbury\b": "Cadbury",
# #         r"\bnestle\b": "Nestlé",
# #     }
# #     for field in ("product_name", "brand"):
# #         val = parsed_label.get(field)
# #         if isinstance(val, str) and val.strip():
# #             for pattern, replacement in typo_fixes.items():
# #                 val = re.sub(pattern, replacement, val, flags=re.IGNORECASE)
# #             parsed_label[field] = val.strip()
# # def extract_fallback_product_name(lines: list, raw_text: str, image=None) -> str:
# #     # 1. Try OpenCV Barcode -> Open Food Facts API
# #     if image is not None:
# #         barcode_name = lookup_barcode_name(image)
# #         if barcode_name:
# #             return barcode_name

# #     # 2. Try Gemini Vision (if GEMINI_API_KEY is configured in .env)
# #     api_key = getattr(settings, "GEMINI_API_KEY", None) or os.getenv("GEMINI_API_KEY")
# #     if api_key and image is not None:
# #         try:
# #             buf = BytesIO()
# #             image.convert("RGB").save(buf, format="JPEG", quality=85)
# #             img_b64 = base64.b64encode(buf.getvalue()).decode("utf-8")
# #             gemini_url = f"https://googleapis.com{api_key}"
# #             prompt = (
# #                 "Identify the exact commercial brand and product name from this food label image and OCR text. "
# #                 "Reply ONLY with the short product name (e.g., 'Oreo Chocolate Sandwich Biscuits' or 'Sunfeast YiPPee! Magic Masala Noodles').\n"
# #                 f"OCR Text:\n{raw_text[:1000]}"
# #             )
# #             payload = {
# #                 "contents": [{
# #                     "parts": [
# #                         {"text": prompt},
# #                         {"inline_data": {"mime_type": "image/jpeg", "data": img_b64}}
# #                     ]
# #                 }]
# #             }
# #             res = httpx.post(gemini_url, json=payload, timeout=6.0)
# #             if res.status_code == 200:
# #                 ai_name = res.json()["candidates"]["content"]["parts"]["text"].strip()
# #                 if ai_name and len(ai_name) < 60:
# #                     return ai_name
# #         except Exception as e:
# #             logger.warning(f"Gemini fallback skipped: {e}")

# #     full_lower = raw_text.lower()

# #     # 3. Direct Brand & Product Detection (works even on partial OCR text)
# #     brand_catalog = {
# #         "oreo": "Oreo Chocolate Sandwich Biscuits",
# #         "yippee": "Sunfeast YiPPee! Magic Masala Noodles",
# #         "maggi": "Maggi 2-Minute Masala Noodles",
# #         "horlicks": "Horlicks Health & Nutrition Drink",
# #         "protein plus": "Horlicks Protein Plus",
# #         "bournvita": "Cadbury Bournvita Health Drink",
# #         "boost": "Boost Health & Energy Drink",
# #         "complan": "Complan Nutrition & Health Drink",
# #         "dairy milk": "Cadbury Dairy Milk Chocolate",
# #         "kitkat": "Nestle KitKat Wafer Bar",
# #         "5 star": "Cadbury 5 Star Chocolate",
# #         "snickers": "Snickers Peanut Chocolate Bar",
# #         "nutella": "Nutella Hazelnut Cocoa Spread",
# #         "dark fantasy": "Sunfeast Dark Fantasy Choco Fills",
# #         "bourbon": "Britannia Bourbon Chocolate Biscuits",
# #         "hide & seek": "Parle Hide & Seek Chocolate Chip Cookies",
# #         "good day": "Britannia Good Day Butter Cookies",
# #         "marie gold": "Britannia Marie Gold Biscuits",
# #         "parle-g": "Parle-G Original Gluco Biscuits",
# #         "monaco": "Parle Monaco Salted Snacks",
# #         "krackjack": "Parle Krackjack Sweet & Salty Biscuits",
# #         "jim jam": "Britannia Treat Jim Jam Biscuits",
# #         "little hearts": "Britannia Little Hearts Sugar Glazed Biscuits",
# #         "lay's": "Lay's Classic Salted Potato Chips",
# #         "lays": "Lay's Potato Chips",
# #         "kurkure": "Kurkure Masala Munch",
# #         "bingo": "Bingo! Mad Angles / Potato Chips",
# #         "doritos": "Doritos Nacho Cheese Tortilla Chips",
# #         "pringles": "Pringles Potato Crisps",
# #         "kellogg": "Kellogg's Breakfast Cereal",
# #         "chocos": "Kellogg's Chocos",
# #         "quaker": "Quaker Rolled Oats",
# #         "saffola": "Saffola Masala Oats",
# #         "tropicana": "Tropicana 100% Fruit Juice",
# #         "real fruit": "Réal Fruit Power Juice",
# #         "maaza": "Maaza Mango Drink",
# #         "frooti": "Frooti Mango Drink",
# #         "coca-cola": "Coca-Cola Original Taste",
# #         "pepsi": "Pepsi Cola Beverage",
# #         "sprite": "Sprite Lemon-Lime Beverage",
# #         "red bull": "Red Bull Energy Drink",
# #         "monster": "Monster Energy Drink",
# #         "nescafe": "Nescafé Classic Coffee",
# #         "bru": "Bru Instant Coffee",
# #         "amul": "Amul Dairy Product",
# #         "kissan": "Kissan Mixed Fruit Jam / Ketchup",
# #         "heinz": "Heinz Tomato Ketchup",
# #         "haldiram": "Haldiram's Namkeen / Snack",
# #         "mtr": "MTR Ready-to-Eat Meal",
# #         "aashirvaad": "Aashirvaad Whole Wheat Product",
# #         "yogabar": "Yoga Bar Protein / Muesli",
# #         "muscleblaze": "MuscleBlaze Whey Protein",
# #         "nissin": "Nissin Noodles",
# #         "indonissin": "Nissin Noodles"
# #     }
# #     for key, product_title in brand_catalog.items():
# #         if key in full_lower:
# #             return product_title

# #     # 4. Extract any clean ALL-CAPS or Title header from the label
# #     noise_words = {
# #         "nutrition", "nutritional", "information", "facts", "supplement",
# #         "ingredients", "serving", "servings", "size", "per", "100g", "100ml",
# #         "calories", "energy", "kcal", "protein", "carbohydrate", "carbohydrates",
# #         "total", "sugar", "sugars", "added", "fat", "saturated", "trans",
# #         "cholesterol", "sodium", "salt", "fiber", "fibre", "vitamin", "calcium",
# #         "iron", "potassium", "amount", "daily", "value", "rda", "allergen",
# #         "contains", "may", "store", "best", "before", "mfg", "exp", "batch",
# #         "mrp", "net", "wt", "weight", "fssai", "lic", "no", "veg", "non-veg",
# #         "proprietary", "food", "india", "manufactured", "marketed", "packed"
# #     }
# #     for line in lines:
# #         text = line.get("text", "") if isinstance(line, dict) else str(line)
# #         clean = re.sub(r"[^A-Za-z0-9\s&\-\']", "", text).strip()
# #         if 3 <= len(clean) <= 35 and sum(c.isdigit() for c in clean) < 2:
# #             words = [w.lower() for w in clean.split()]
# #             if not any(w in noise_words for w in words):
# #                 if clean.isupper() or clean.istitle():
# #                     return clean.title()

# #     # 5. Smart Category Inference from Ingredients / Nutrition Profile (when brand is completely cropped out)
# #     if "instant noodles" in full_lower or "noodle" in full_lower:
# #         return "Instant Masala Noodles"
# #     if "whey" in full_lower or "soy protein" in full_lower:
# #         return "Protein Nutrition Supplement"
# #     if "cocoa" in full_lower and ("wheat flour" in full_lower or "maida" in full_lower):
# #         return "Chocolate Cream Sandwich Biscuits"
# #     if "oats" in full_lower:
# #         return "Rolled Oats Breakfast Cereal"
# #     if "potato" in full_lower and ("oil" in full_lower or "salt" in full_lower):
# #         return "Seasoned Potato Chips"
# #     if "carbonated" in full_lower:
# #         return "Carbonated Soft Drink"
# #     if "milk solids" in full_lower:
# #         return "Dairy Milk Product"
# #     if "refined wheat flour" in full_lower or "maida" in full_lower:
# #         return "Baked Savory / Sweet Biscuits"

# #     return "Packaged Food Product"
# # def enrich_nutrition_with_gemini(image, parsed_label: dict, raw_text: str):
# #     """Uses Gemini Vision to fill in any missing/zero per-100g nutrition values."""
# #     api_key = getattr(settings, "GEMINI_API_KEY", None) or os.getenv("GEMINI_API_KEY")
# #     if not api_key or image is None:
# #         return

# #     nutr = parsed_label.get("nutrition") or {}

# #     def get_num(d, *keys):
# #         for k in keys:
# #             v = d.get(k)
# #             if isinstance(v, dict):
# #                 v = v.get("value")
# #             if v is not None:
# #                 try:
# #                     return float(v)
# #                 except (TypeError, ValueError):
# #                     pass
# #         return 0.0

# #     sat = get_num(nutr, "saturated_fat_g", "saturated_fat", "saturatedFat")
# #     sod = get_num(nutr, "sodium_mg", "sodium")
# #     pro = get_num(nutr, "protein_g", "protein")
# #     if sat > 0 and sod > 0 and pro > 0:
# #         return

# #     try:
# #         buf = BytesIO()
# #         image.convert("RGB").save(buf, format="JPEG", quality=88)
# #         img_b64 = base64.b64encode(buf.getvalue()).decode("utf-8")

# #         gemini_url = f"https://googleapis.com{api_key}"
# #         prompt = (
# #             "Read the nutrition facts table from this food label image. "
# #             "Extract the PER 100g (or per 100ml) values as numbers only. "
# #             "Return ONLY valid JSON with these exact keys: "
# #             '{"energy_kcal": 0, "protein_g": 0, "carbohydrates_g": 0, "total_sugars_g": 0, '
# #             '"total_fat_g": 0, "saturated_fat_g": 0, "sodium_mg": 0, "fiber_g": 0}\n'
# #             f"OCR Text:\n{raw_text[:1000]}"
# #         )
# #         payload = {
# #             "contents": [{
# #                 "parts": [
# #                     {"text": prompt},
# #                     {"inline_data": {"mime_type": "image/jpeg", "data": img_b64}}
# #                 ]
# #             }]
# #         }
# #         res = httpx.post(gemini_url, json=payload, timeout=8.0)
# #         if res.status_code != 200:
# #             logger.warning(f"Gemini nutrition HTTP {res.status_code}: {res.text[:150]}")
# #             return

# #         reply = res.json()["candidates"][0]["content"]["parts"][0]["text"].strip()
# #         reply = re.sub(r"^```(?:json)?|```$", "", reply, flags=re.MULTILINE).strip()
# #         ai_nutr = json.loads(reply)

# #         if not isinstance(parsed_label.get("nutrition"), dict):
# #             parsed_label["nutrition"] = {}

# #         field_groups = {
# #             "energy_kcal": ("energy_kcal", "calories", "energy", "kcal"),
# #             "protein_g": ("protein_g", "protein", "proteins"),
# #             "carbohydrates_g": ("carbohydrates_g", "carbohydrates", "carbs", "carbohydrate"),
# #             "total_sugars_g": ("total_sugars_g", "sugars", "sugar", "total_sugars"),
# #             "total_fat_g": ("total_fat_g", "total_fat", "fat"),
# #             "saturated_fat_g": ("saturated_fat_g", "saturated_fat", "saturatedFat"),
# #             "sodium_mg": ("sodium_mg", "sodium"),
# #             "fiber_g": ("fiber_g", "fiber", "fibre", "dietary_fiber"),
# #         }

# #         for ai_key, target_keys in field_groups.items():
# #             val = float(ai_nutr.get(ai_key) or 0)
# #             if val <= 0:
# #                 continue
# #             for tk in target_keys:
# #                 existing = parsed_label["nutrition"].get(tk)
# #                 if isinstance(existing, dict):
# #                     if float(existing.get("value") or 0) == 0:
# #                         existing["value"] = val
# #                 elif float(existing or 0) == 0:
# #                     parsed_label["nutrition"][tk] = val

# #     except Exception as e:
# #         logger.warning(f"Gemini nutrition fallback skipped: {e}")
# # @router.post(
# #     "/upload",
# #     response_model=APIResponse[UploadData],
# #     responses={
# #         400: {"model": ErrorResponse, "description": "Invalid file"},
# #         413: {"model": ErrorResponse, "description": "File too large"},
# #         422: {"model": ErrorResponse, "description": "Missing image"},
# #         500: {"model": ErrorResponse, "description": "Label reading failed"},
# #     },
# # )
# # async def upload_image(
# #     file: UploadFile = File(...),
# #     preprocessor: ImagePreprocessor = Depends(get_preprocessor),
# #     ocr_engine: OCREngine = Depends(get_ocr_engine),
# #     layout_reconstructor: LayoutReconstructor = Depends(get_layout_reconstructor),
# #     text_processor: TextProcessor = Depends(get_text_processor),
# #     formatter: JSONFormatter = Depends(get_json_formatter),
# #     pipeline: NutritionPipeline = Depends(get_nutrition_pipeline),
# # ) -> APIResponse[UploadData]:

# #     started = time.perf_counter()

# #     if not file.filename:
# #         raise ValidationAppError("No image file provided.")

# #     if not is_allowed_extension(file.filename):
# #         raise ValidationAppError(
# #             "Invalid file type. Allowed extensions: "
# #             f"{', '.join(sorted(settings.allowed_extensions))}."
# #         )

# #     if not is_allowed_mime_type(file.content_type):
# #         raise ValidationAppError(
# #             "Invalid MIME type. Allowed types: "
# #             f"{', '.join(sorted(settings.allowed_mime_types))}."
# #         )

# #     content = await file.read()

# #     if len(content) == 0:
# #         raise ValidationAppError("Uploaded file is empty.")

# #     if not is_allowed_size(len(content)):
# #         raise FileTooLargeError(
# #             "File too large. Maximum allowed size is "
# #             f"{settings.MAX_FILE_SIZE // (1024 * 1024)} MB."
# #         )

# #     if not is_decodable_image(content):
# #         raise ValidationAppError("Uploaded file is not a valid image.")

# #     save_image_copy(content, file.filename)

# #     unique_filename = generate_unique_filename(file.filename)
# #     saved_path = save_bytes_to_temp(content, unique_filename)

# #     logger.info("Image uploaded: %s -> %s", file.filename, unique_filename)

# #     try:
# #         # -------------------------------------------------------------
# #         # 1. Load + preprocess for OCR.
# #         # -------------------------------------------------------------
# #         image = load_image(saved_path)
# #         if image is None:
# #             raise ValidationAppError("Uploaded file could not be decoded as an image.")

# #         processed_image = preprocessor.process(image)

# #         # -------------------------------------------------------------
# #         # 2. PaddleOCR: sole label-reading engine.
# #         # -------------------------------------------------------------
# #         ocr_result = ocr_engine.extract_text(processed_image)

# #         if not ocr_result.lines:
# #             raise OCRProcessingError(
# #                 "No text could be detected in this image. Make sure the "
# #                 "nutrition facts panel and ingredient list are in frame, "
# #                 "well lit, and in focus, then try again."
# #             )

# #         logger.info(
# #             "PaddleOCR detected %d raw line(s), avg confidence %.2f.",
# #             len(ocr_result.lines),
# #             ocr_result.average_confidence,
# #         )

# #         # -------------------------------------------------------------
# #         # 3. Reconstruct true reading order from bounding boxes, then
# #         #    clean/normalize/merge into raw + clean text blocks.
# #         # -------------------------------------------------------------
# #         ordered_lines = layout_reconstructor.reconstruct(ocr_result.lines)
# #         cleaned_lines = text_processor.clean_lines(ordered_lines)

# #         if not cleaned_lines:
# #             raise OCRProcessingError(
# #                 "The text detected in this image was not usable (too "
# #                 "faint, too small, or too blurry). Try a clearer, "
# #                 "well-lit photo of the label."
# #             )

# #         raw_text = text_processor.build_raw_text(cleaned_lines)
# #         clean_text = text_processor.build_clean_text(cleaned_lines)

# #         # -------------------------------------------------------------
# #         # 4. Parse + score.
# #         # -------------------------------------------------------------
# #         pipeline_result = pipeline.process(clean_text, raw_text=raw_text)
# #         parsed_label = pipeline_result["parsed_label"]
# #         clean_ocr_label_typos(parsed_label)
# #         enrich_nutrition_with_gemini(image, parsed_label, raw_text)
# #         pname = (parsed_label.get("product_name") or "").lower()
# #         if any(w in pname for w in ("pull back", "cooking", "directions", "boiling", "minutes", "lid halfway", "visit us")):
# #             parsed_label["product_name"] = ""
# #         if not parsed_label.get("product_name"):
# #             parsed_label["product_name"] = extract_fallback_product_name(cleaned_lines, raw_text, image=image)
# #             has_usable_data = bool(parsed_label.get("nutrition") or parsed_label.get("ingredients"))
# #         if not has_usable_data:
# #             raise OCRProcessingError(
# #                 "Text was detected, but no nutrition facts or ingredient "
# #                 "list could be recognized in it. Try photographing the "
# #                 "back-of-pack nutrition panel directly, filling the frame."
# #             )

# #     finally:
# #         delete_file(saved_path)

# #     elapsed = time.perf_counter() - started

# #     logger.info("Upload pipeline finished in %.2fs.", elapsed)

# #     response_data = formatter.format(
# #         processing_time_seconds=elapsed,
# #         lines=cleaned_lines,
# #         raw_text=raw_text,
# #         clean_text=clean_text,
# #         parsed_label=pipeline_result["parsed_label"],
# #         ml_features=pipeline_result["ml_features"],
# #         analysis=pipeline_result.get("analysis"),
# #         prediction=pipeline_result["prediction"],
# #     )

# #     save_json(response_data.model_dump(), file.filename)

# #     return APIResponse(
# #         message="Image processed successfully.",
# #         data=response_data,
# #     )