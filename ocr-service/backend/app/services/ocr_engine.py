"""OCR engine service.

Wraps PaddleOCR in a lazily-initialized, thread-safe singleton. The
model is NOT loaded at server startup; it loads on the first OCR
request (double-checked locking) and the same instance is reused for
every subsequent request. PaddleOCR is never recreated.
"""

import logging
import threading
from dataclasses import dataclass, field
from typing import Any, List, Optional

import numpy as np

from app.core.config import settings
from app.core.exceptions import OCRProcessingError
from app.core.logger import get_logger

logger = get_logger(__name__)


@dataclass
class OCRLineResult:
    """A single recognized text line."""

    text: str
    confidence: float
    bounding_box: List[List[float]] = field(default_factory=list)


@dataclass
class OCRResult:
    """Aggregated OCR output for one image."""

    lines: List[OCRLineResult] = field(default_factory=list)

    @property
    def average_confidence(self) -> float:
        """Mean confidence across all detected lines (0.0 if empty)."""
        if not self.lines:
            return 0.0
        return sum(line.confidence for line in self.lines) / len(self.lines)


class OCREngine:
    """Thread-safe PaddleOCR wrapper loaded lazily, once per process."""

    _instance: Optional["OCREngine"] = None
    _instance_lock = threading.Lock()

    def __init__(self) -> None:
        """Prepare the engine without loading the model."""
        self._ocr: Optional[Any] = None
        self._model_lock = threading.Lock()

    @classmethod
    def get_instance(cls) -> "OCREngine":
        """Return the process-wide singleton instance."""
        if cls._instance is None:
            with cls._instance_lock:
                if cls._instance is None:
                    cls._instance = cls()
        return cls._instance

    @property
    def is_loaded(self) -> bool:
        """Whether the PaddleOCR model has been loaded."""
        return self._ocr is not None

    def _load_model(self) -> Any:
        """Load PaddleOCR exactly once (double-checked locking).

        PaddleOCR's constructor kwargs have shifted across releases
        (``show_log`` existed through the 2.x line but was removed in
        3.0+; ``use_angle_cls``/``lang`` are stable across 2.x). Rather
        than hard-coupling to one exact signature, we:
          1. Suppress PaddleOCR's own verbose logger via the standard
             ``logging`` module, which works on every version.
          2. Try the fully-specified constructor first, then fall back
             to progressively fewer kwargs if the installed version
             rejects one, so a point-release bump doesn't take the
             whole service down.
        """
        if self._ocr is None:
            with self._model_lock:
                if self._ocr is None:
                    logger.info("Loading PaddleOCR model (one-time initialization)...")

                    # Quiet PaddleOCR's internal logger regardless of
                    # whether this version still honors show_log=False.
                    logging.getLogger("ppocr").setLevel(logging.ERROR)

                    from paddleocr import PaddleOCR

                    attempts = [
                        dict(
                            use_angle_cls=settings.OCR_USE_ANGLE_CLS,
                            lang=settings.OCR_LANGUAGE,
                            show_log=False,
                        ),
                        dict(
                            use_angle_cls=settings.OCR_USE_ANGLE_CLS,
                            lang=settings.OCR_LANGUAGE,
                        ),
                        dict(lang=settings.OCR_LANGUAGE),
                        {},
                    ]

                    last_error: Optional[Exception] = None
                    for kwargs in attempts:
                        try:
                            self._ocr = PaddleOCR(**kwargs)
                            logger.info(
                                "PaddleOCR model loaded (kwargs=%s).", list(kwargs)
                            )
                            break
                        except TypeError as exc:
                            logger.warning(
                                "PaddleOCR() rejected kwargs %s (%s); trying a "
                                "smaller kwarg set.",
                                list(kwargs),
                                exc,
                            )
                            last_error = exc
                            continue

                    if self._ocr is None:
                        raise OCRProcessingError(
                            "Could not initialize PaddleOCR with any known "
                            f"constructor signature: {last_error}"
                        )
        return self._ocr

    def extract_text(self, image: np.ndarray) -> OCRResult:
        """Run OCR on a preprocessed image.

        Args:
            image: BGR image as a NumPy array.

        Returns:
            An :class:`OCRResult` with detected lines, confidences,
            and bounding boxes.

        Raises:
            OCRProcessingError: If the underlying engine fails to load
                or run. Errors are surfaced (not swallowed) so a scan
                never silently returns an empty/fabricated result.
        """
        ocr = self._load_model()

        logger.info("OCR started.")
        try:
            raw_output = ocr.ocr(image, cls=settings.OCR_USE_ANGLE_CLS)
        except TypeError:
            # Some PaddleOCR point releases dropped the `cls` kwarg on
            # .ocr() in favor of always reading it from the model init.
            logger.warning("ocr.ocr(..., cls=...) rejected; retrying without cls kwarg.")
            raw_output = ocr.ocr(image)
        except Exception as exc:  # noqa: BLE001
            logger.error("PaddleOCR inference failed: %s", exc)
            raise OCRProcessingError(
                f"PaddleOCR failed to process this image: {exc}"
            ) from exc

        result = OCRResult()

        # PaddleOCR (2.x line) returns a list with one entry per input
        # image; each entry is a list of [bounding_box, (text, confidence)]
        # detections, OR None if nothing was detected on that image.
        detections = raw_output[0] if raw_output and raw_output[0] else []

        for detection in detections:
            try:
                bounding_box = [[float(x), float(y)] for x, y in detection[0]]
                text = str(detection[1][0])
                confidence = float(detection[1][1])
            except (IndexError, TypeError, ValueError):
                logger.warning("Skipping malformed OCR detection: %s", detection)
                continue

            if not text.strip():
                continue

            result.lines.append(
                OCRLineResult(
                    text=text,
                    confidence=confidence,
                    bounding_box=bounding_box,
                )
            )

        logger.info(
            "OCR completed: %d lines, avg confidence %.4f",
            len(result.lines),
            result.average_confidence,
        )
        return result
