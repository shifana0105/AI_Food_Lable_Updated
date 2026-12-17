"""Pydantic response models for the API layer.

Every successful endpoint returns the standard envelope:

    {
        "success": true,
        "message": "...",
        "data": { ... }
    }
"""

from typing import Generic, List, TypeVar

from pydantic import BaseModel, Field

DataT = TypeVar("DataT")


class APIResponse(BaseModel, Generic[DataT]):
    """Standard success envelope wrapping every endpoint payload."""

    success: bool = Field(default=True, description="Whether the request succeeded.")
    message: str = Field(..., description="Human-readable result summary.")
    data: DataT = Field(..., description="Endpoint-specific payload.")


class ErrorResponse(BaseModel):
    """Standard error payload produced by the exception handlers."""

    success: bool = Field(default=False, description="Always false for errors.")
    message: str = Field(..., description="Human-readable error summary.")
    error: str = Field(..., description="Detailed error description.")
    status_code: int = Field(..., description="HTTP status code of the error.")


class HealthData(BaseModel):
    """Payload for the health check endpoint."""

    status: str = Field(..., description="Health status of the service.")
    service: str = Field(..., description="Human-readable service name.")
    version: str = Field(..., description="Semantic version of the service.")


class OCRLine(BaseModel):
    """A single detected text line with confidence and bounding box."""

    text: str = Field(..., description="Recognized text content.")
    confidence: float = Field(
        ..., ge=0.0, le=1.0, description="Recognition confidence."
    )
    bounding_box: List[List[float]] = Field(
        ...,
        description="Quadrilateral bounding box as four [x, y] points.",
    )


class OCRData(BaseModel):
    """OCR pipeline payload nested inside the upload response."""

    average_confidence: float = Field(
        ..., ge=0.0, le=1.0, description="Mean confidence across all lines."
    )
    raw_text: str = Field(
        ..., description="Text as recognized, one entry per detected line."
    )
    clean_text: str = Field(
        ..., description="Normalized, merged, de-duplicated text."
    )
    lines: List[OCRLine] = Field(
        default_factory=list, description="Per-line OCR details."
    )


class ParsedServing(BaseModel):
    """Serving information extracted from the nutrition label."""

    size: float | None = None
    unit: str | None = None
    type: str | None = None


class ParsedNutritionValue(BaseModel):
    """Single nutrition value.

    ``comparison`` keeps the qualifier printed on the label when the
    amount is a threshold or an approximation, so the UI never turns
    "less than 1 g" into the exact value 1 g:
    ``'<'`` (less than), ``'>'`` (greater than), ``'~'`` (about).
    ``None`` means the number is exact.
    """

    value: float | None = None
    unit: str | None = None
    comparison: str | None = Field(
        default=None,
        description="Threshold/approximation marker: '<', '>' or '~'; null when exact.",
    )


class ParsedNutrition(BaseModel):
    """Structured nutrition extracted from OCR."""

    energy: ParsedNutritionValue
    fat: ParsedNutritionValue
    saturated_fat: ParsedNutritionValue
    carbohydrates: ParsedNutritionValue
    sugars: ParsedNutritionValue
    fiber: ParsedNutritionValue
    protein: ParsedNutritionValue
    sodium: ParsedNutritionValue

    # Additive optional fields (backward compatible).
    trans_fat: ParsedNutritionValue = Field(
        default_factory=ParsedNutritionValue
    )
    cholesterol: ParsedNutritionValue = Field(
        default_factory=ParsedNutritionValue
    )
    added_sugar: ParsedNutritionValue = Field(
        default_factory=ParsedNutritionValue
    )


class ParsedLabel(BaseModel):
    """Complete parsed food label."""

    product_name: str | None = None

    brand: str | None = None

    serving: ParsedServing

    nutrition: ParsedNutrition

    vitamins: dict = Field(
        default_factory=dict,
        description="Vitamins extracted from the label, stored separately.",
    )

    minerals: dict = Field(
        default_factory=dict,
        description="Minerals extracted from the label, stored separately.",
    )

    ingredients: List[str] = Field(default_factory=list)

    allergens: List[str] = Field(default_factory=list)

    allergen_info: dict | None = Field(
        default=None,
        description="Structured allergen assessment with declaration / "
        "ingredient / may-contain / insufficient-information states.",
    )

    nutrition_basis: dict | None = Field(
        default=None,
        description="Declared serving basis and per-100 conversion details.",
    )

    label_standard: str | None = Field(
        default=None,
        description="Daily Value / reference standard detected on the label "
        "(FDA, EU, or unknown).",
    )


class PredictionResult(BaseModel):
    """ML prediction — a Random Forest / CatBoost fallback grade, used
    when the deterministic rule engine had too little data to produce
    its own authoritative score. See ml_predictor.py."""

    nutrition_grade: str

    confidence: float | None = None

    model_agreement: bool | None = Field(
        default=None,
        description="Whether Random Forest and CatBoost agreed on the grade. "
        "None if only one model was available.",
    )

    rf_grade: str | None = Field(default=None, description="Random Forest's own predicted grade.")

    catboost_grade: str | None = Field(default=None, description="CatBoost's own predicted grade.")

    is_estimated: bool = Field(
        default=False,
        description="True when this grade came from the ML fallback because the "
        "rule engine could not produce an authoritative score (too little "
        "nutrition data was detected on the label). False means the rule "
        "engine DID produce its own score — this ML prediction is then just "
        "a supplementary cross-check, not the source of the grade shown to the user.",
    )


class AnalysisResultModel(BaseModel):
    """Explainable output of the rule-based Nutrition Knowledge Engine."""

    general_score: int | None = Field(
        default=None,
        description="Overall nutrition score from 0 to 100.",
    )

    nutrition_grade: str = Field(
        default="unknown",
        description="Letter grade (A-E) derived from the general score.",
    )

    positive_reasons: List[str] = Field(
        default_factory=list,
        description="Positive nutrition findings, one per nutrient.",
    )

    negative_reasons: List[str] = Field(
        default_factory=list,
        description="Negative nutrition findings, one per nutrient.",
    )

    warnings: List[str] = Field(
        default_factory=list,
        description="Threshold-based nutrition warnings.",
    )


class UploadData(BaseModel):
    """Payload returned by the upload endpoint."""

    processing_time: str = Field(
        ..., description="Total processing time."
    )

    ocr: OCRData

    parsed_label: ParsedLabel | None = None

    ml_features: dict = Field(default_factory=dict)

    analysis: AnalysisResultModel | None = None

    prediction: PredictionResult | None = None
