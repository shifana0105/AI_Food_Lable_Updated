"""Image upload and health-scoring pipeline endpoint (v1).

Flow (PaddleOCR is the sole, primary label-reading engine):
    1. Validate the uploaded image (type, size, decodability).
    2. Preprocess it with OpenCV (resize, denoise, contrast, sharpen,
       deskew) so PaddleOCR gets the cleanest possible input.
    3. Run PaddleOCR text detection + recognition.
    4. Reconstruct true reading order from the detections' bounding
       boxes (LayoutReconstructor) — PaddleOCR's raw detection order
       is not guaranteed to match a table's visual row/column layout.
    5. Clean/normalize/merge the OCR lines (TextProcessor).
    6. Run the OCR text through the full nutrition-parsing pipeline
       (OCR normalization -> serving/nutrition/ingredient/allergen
       extraction -> unit conversion -> validation -> deterministic
       NutritionEngine scoring -> trained ML model prediction).
    7. Return OCR text, parsed label, ML features, analysis and
       prediction to the client.

Gemini Vision (app/services/gemini_service.py) is left in the codebase
for optional future use but is NOT part of this endpoint's live path.

A scan that yields no usable text (blurry photo, wrong side of the
package, etc.) returns a clear, actionable error instead of a
"successful" response with an empty/fabricated result.
"""
import os 
import re
import time
import httpx
import cv2
import numpy as np 
import base4
from io import BytesIO
from fastapi import APIRouter, Depends, File, UploadFile

from app.api.deps import (
    get_json_formatter,
    get_layout_reconstructor,
    get_nutrition_pipeline,
    get_ocr_engine,
    get_preprocessor,
    get_text_processor,
)
from app.core.config import settings
from app.core.exceptions import FileTooLargeError, OCRProcessingError, ValidationAppError
from app.core.logger import get_logger
from app.models.response import APIResponse, ErrorResponse, UploadData
from app.services.json_formatter import JSONFormatter
from app.services.layout_reconstructor import LayoutReconstructor
from app.services.nutrition_pipeline import NutritionPipeline
from app.services.ocr_engine import OCREngine
from app.services.preprocess import ImagePreprocessor
from app.services.text_processor import TextProcessor
from app.utils.image_utils import (
    delete_file,
    generate_unique_filename,
    is_allowed_extension,
    is_allowed_mime_type,
    is_allowed_size,
    is_decodable_image,
    load_image,
    save_bytes_to_temp,
)
from app.utils.output_utils import save_image_copy, save_json

logger = get_logger(__name__)

router = APIRouter(tags=["OCR"])
def lookup_barcode_name(image) -> str | None:
  def lookup_barcode_name(image) -> str | None:
    """Layer 1: Converts PIL image to OpenCV array, reads barcode, and queries Open Food Facts."""
    try:
        img_array = np.array(image.convert("RGB"))
        detector = cv2.barcode.BarcodeDetector()
        retval, decoded_info, _, _ = detector.detectAndDecodeWithType(img_array)
        if not retval:
            return None
        for code in decoded_info:
            code = code.strip()
            if not code:
                continue
            url = f"https://openfoodfacts.org{code}.json"
            resp = httpx.get(url, timeout=4.0)
            if resp.status_code == 200:
                data = resp.json()
                if data.get("status") == 1:
                    product = data.get("product", {})
                    name = (
                        product.get("product_name_en")
                        or product.get("product_name")
                        or product.get("generic_name")
                    )
                    brand = product.get("brands", "").split(",").strip()
                    if name:
                        return f"{brand} {name}".strip() if brand and brand.lower() not in name.lower() else name.strip()
    except Exception as e:
        logger.warning(f"Barcode lookup skipped: {e}")
    return None

def extract_fallback_product_name(lines: list, raw_text: str, image=None) -> str:
    # LAYER 1: Try reading the barcode on the back/side of the packet
    if image is not None:
        barcode_name = lookup_barcode_name(image)
        if barcode_name:
            return barcode_name

    # LAYER 2: Extract visible brand/title or sub-product name after "Ingredients:"
    nutrition_and_noise = {
        "nutrition", "nutritional", "information", "facts", "supplement",
        "ingredients", "serving", "servings", "size", "per", "100g", "100ml",
        "calories", "energy", "kcal", "protein", "carbohydrate", "carbohydrates",
        "total", "sugar", "sugars", "added", "fat", "saturated", "trans",
        "monounsaturated", "polyunsaturated", "cholesterol", "sodium", "salt",
        "fiber", "fibre", "dietary", "vitamin", "vitamins", "calcium", "iron",
        "potassium", "magnesium", "zinc", "amount", "daily", "value", "rda",
        "allergen", "allergens", "contains", "may", "store", "cool", "dry",
        "place", "best", "before", "mfg", "exp", "expiry", "date", "batch",
        "mrp", "incl", "taxes", "net", "wt", "weight", "volume", "fssai",
        "lic", "license", "no", "manufactured", "marketed", "packed", "by",
        "india", "customer", "care", "email", "website", "veg", "non-veg",
        "proprietary", "food", "category", "trademark", "registered", "owner"
    }

    sub_product_match = re.search(
        r"ingredients?\s*[:\-]\s*([A-Za-z\s\-]{3,30})\s*[:\-]",
        raw_text,
        re.IGNORECASE
    )
    if sub_product_match:
        sub_name = sub_product_match.group(1).strip().title()
        if sub_name.lower() not in nutrition_and_noise:
            return sub_name

    uppercase_candidates = []
    title_candidates = []

    for line in lines:
        text = line.get("text", "") if isinstance(line, dict) else str(line)
        clean = re.sub(r"[^A-Za-z0-9\s&\-\']", "", text).strip()
        if len(clean) < 3 or len(clean) > 40 or sum(c.isdigit() for c in clean) >= 2:
            continue

        words = [w.lower() for w in clean.split()]
        noise_count = sum(1 for w in words if w in nutrition_and_noise)
        if noise_count > 0 and (noise_count / len(words)) >= 0.5:
            continue

        if clean.isupper() and len(clean) >= 3:
            uppercase_candidates.append(clean)
        elif clean.istitle():
            title_candidates.append(clean)

    if uppercase_candidates:
        return " ".join(uppercase_candidates[:2])
    if title_candidates:
        return " ".join(title_candidates[:2])

    # LAYER 3: Build descriptive product name from primary ingredients
    ing_match = re.search(
        r"ingredients?\s*[:\-]?\s*([A-Za-z0-9\s,\(\)\-\.%]+)",
        raw_text,
        re.IGNORECASE
    )
    if ing_match:
        raw_ings = ing_match.group(1).split(",")
        primary_ings = []
        for item in raw_ings[:3]:
            cleaned_ing = re.sub(r".*?:|\(.*?\)|[0-9\.%]+", "", item).strip().title()
            if 3 <= len(cleaned_ing) <= 25 and cleaned_ing.lower() not in nutrition_and_noise:
                primary_ings.append(cleaned_ing)
        if primary_ings:
         return f"{' & '.join(primary_ings[:2])} Product"
        api_key = getattr(settings, "GEMINI_API_KEY", None) or os.getenv("GEMINI_API_KEY")
        if api_key and raw_text.strip():
            try:
                gemini_url = f"https://googleapis.com{api_key}"
                prompt = (
                    "Identify the exact commercial brand and food product name from this food label OCR text. "
                    "Reply ONLY with the short product name (e.g., 'Sunfeast YiPPee! Magic Masala Noodles' or 'Oreo Chocolate Sandwich Biscuits'). "
                    f"OCR Text:\n{raw_text[:1500]}"
                )
                res = httpx.post(
                    gemini_url,
                    json={"contents": [{"parts": [{"text": prompt}]}]},
                    timeout=5.0
                )
                if res.status_code == 200:
                    ai_name = res.json()["candidates"]["content"]["parts"]["text"].strip()
                    if ai_name and len(ai_name) < 60:
                        return ai_name
            except Exception as e:
                logger.warning(f"Gemini product name fallback failed: {e}")

        return "Scanned Food Product"
@router.post(
    "/upload",
    response_model=APIResponse[UploadData],
    responses={
        400: {"model": ErrorResponse, "description": "Invalid file"},
        413: {"model": ErrorResponse, "description": "File too large"},
        422: {"model": ErrorResponse, "description": "Missing image"},
        500: {"model": ErrorResponse, "description": "Label reading failed"},
    },
)
async def upload_image(
    file: UploadFile = File(...),
    preprocessor: ImagePreprocessor = Depends(get_preprocessor),
    ocr_engine: OCREngine = Depends(get_ocr_engine),
    layout_reconstructor: LayoutReconstructor = Depends(get_layout_reconstructor),
    text_processor: TextProcessor = Depends(get_text_processor),
    formatter: JSONFormatter = Depends(get_json_formatter),
    pipeline: NutritionPipeline = Depends(get_nutrition_pipeline),
) -> APIResponse[UploadData]:

    started = time.perf_counter()

    if not file.filename:
        raise ValidationAppError("No image file provided.")

    if not is_allowed_extension(file.filename):
        raise ValidationAppError(
            "Invalid file type. Allowed extensions: "
            f"{', '.join(sorted(settings.allowed_extensions))}."
        )

    if not is_allowed_mime_type(file.content_type):
        raise ValidationAppError(
            "Invalid MIME type. Allowed types: "
            f"{', '.join(sorted(settings.allowed_mime_types))}."
        )

    content = await file.read()

    if len(content) == 0:
        raise ValidationAppError("Uploaded file is empty.")

    if not is_allowed_size(len(content)):
        raise FileTooLargeError(
            "File too large. Maximum allowed size is "
            f"{settings.MAX_FILE_SIZE // (1024 * 1024)} MB."
        )

    if not is_decodable_image(content):
        raise ValidationAppError("Uploaded file is not a valid image.")

    save_image_copy(content, file.filename)

    unique_filename = generate_unique_filename(file.filename)
    saved_path = save_bytes_to_temp(content, unique_filename)

    logger.info("Image uploaded: %s -> %s", file.filename, unique_filename)

    try:
        # -------------------------------------------------------------
        # 1. Load + preprocess for OCR.
        # -------------------------------------------------------------
        image = load_image(saved_path)
        if image is None:
            raise ValidationAppError("Uploaded file could not be decoded as an image.")

        processed_image = preprocessor.process(image)

        # -------------------------------------------------------------
        # 2. PaddleOCR: sole label-reading engine.
        # -------------------------------------------------------------
        ocr_result = ocr_engine.extract_text(processed_image)

        if not ocr_result.lines:
            raise OCRProcessingError(
                "No text could be detected in this image. Make sure the "
                "nutrition facts panel and ingredient list are in frame, "
                "well lit, and in focus, then try again."
            )

        logger.info(
            "PaddleOCR detected %d raw line(s), avg confidence %.2f.",
            len(ocr_result.lines),
            ocr_result.average_confidence,
        )

        # -------------------------------------------------------------
        # 3. Reconstruct true reading order from bounding boxes, then
        #    clean/normalize/merge into raw + clean text blocks.
        # -------------------------------------------------------------
        ordered_lines = layout_reconstructor.reconstruct(ocr_result.lines)
        cleaned_lines = text_processor.clean_lines(ordered_lines)

        if not cleaned_lines:
            raise OCRProcessingError(
                "The text detected in this image was not usable (too "
                "faint, too small, or too blurry). Try a clearer, "
                "well-lit photo of the label."
            )

        raw_text = text_processor.build_raw_text(cleaned_lines)
        clean_text = text_processor.build_clean_text(cleaned_lines)

        # -------------------------------------------------------------
        # 4. Parse + score.
        # -------------------------------------------------------------
        pipeline_result = pipeline.process(clean_text, raw_text=raw_text)

        parsed_label = pipeline_result["parsed_label"]
        if not parsed_label.get("product_name"):
            parsed_label["product_name"] = extract_fallback_product_name(cleaned_lines, raw_text, image=image)
        has_usable_data = bool(
            parsed_label.get("nutrition") or parsed_label.get("ingredients")
        )
        if not has_usable_data:
            raise OCRProcessingError(
                "Text was detected, but no nutrition facts or ingredient "
                "list could be recognized in it. Try photographing the "
                "back-of-pack nutrition panel directly, filling the frame."
            )

    finally:
        delete_file(saved_path)

    elapsed = time.perf_counter() - started

    logger.info("Upload pipeline finished in %.2fs.", elapsed)

    response_data = formatter.format(
        processing_time_seconds=elapsed,
        lines=cleaned_lines,
        raw_text=raw_text,
        clean_text=clean_text,
        parsed_label=pipeline_result["parsed_label"],
        ml_features=pipeline_result["ml_features"],
        analysis=pipeline_result.get("analysis"),
        prediction=pipeline_result["prediction"],
    )

    save_json(response_data.model_dump(), file.filename)

    return APIResponse(
        message="Image processed successfully.",
        data=response_data,
    )
