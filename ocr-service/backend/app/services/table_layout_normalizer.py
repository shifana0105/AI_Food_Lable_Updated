"""Geometry-aware nutrition table normalizer.

PaddleOCR returns one detection per text fragment.  On a multi-column
nutrition table that means a row can arrive as separate label and value
lines, and values from different columns can be interleaved.  This
service uses the OCR bounding boxes to:

  * find the numeric value columns,
  * identify the column that matches the label's declared basis
    (for example the "100 g" column, never the "20 g" column),
  * pair each nutrient label with the value in that selected column,
  * repair only suspicious cells (a missing unit or a truncated label)
    by re-reading that cell from the image with a thresholded crop.

The output is a normalised line list with one row per nutrient, e.g.
``"Glucides 69 g"`` and ``"Sel 0,49 g"``.  Single-column labels are
returned unchanged so the existing parser path keeps working.
"""

from __future__ import annotations

import re
import statistics
from dataclasses import dataclass
from typing import Any, List, Optional, Sequence, Tuple

import cv2
import numpy as np

from app.core.logger import get_logger
from app.services.ocr_engine import OCRLineResult
from app.services.serving_parser import ServingParser

logger = get_logger(__name__)

_VALUE_RE = re.compile(
    r"^\s*(?:[<>≤≥~≈]\s*)?(\d+(?:[.,]\d+)?)\s*(kcal?|kj|g|mg|mcg|%)\s*$",
    re.I,
)
_NUM_ONLY_RE = re.compile(r"^\s*(\d+(?:[.,]\d+)?)\s*$")
_INLINE_VALUE_RE = re.compile(
    r"\d+(?:[.,]\d+)?\s*(?:kcal?|kj|g|mg|mcg)\b", re.I
)

_LABEL_KEYWORDS = (
    "energy",
    "energie",
    "énergie",
    "calorie",
    "fat",
    "matiere",
    "matière",
    "atiere",
    "graisse",
    "qrasse",
    "rasse",
    "satur",
    "trans",
    "cholesterol",
    "cholesterol",
    "sodium",
    "sodlum",
    "sel",
    "salt",
    "carbohydrate",
    "glucide",
    "ucides",
    "fiber",
    "fibre",
    "alimentaire",
    "sugar",
    "sucre",
    "added",
    "of which",
    "dont",
    "includes",
    "protein",
    "proteine",
    "protéine",
    "vitamin",
    "calcium",
    "iron",
    "potassium",
    "zinc",
    "magnesium",
    "phosphorus",
)

_HEADER_BASIS_RE = re.compile(
    r"100\s*g|100\s*ml|pour\s*100|per\s*100|per\s*serving|"
    r"amount\s*per\s*serving|serving\s*size|portion|%\s*(?:dv|ri|rda)|"
    r"daily\s*value|reference\s*intake|recommended\s*dietary|"
    r"^\s*\(\s*\d+(?:[.,]\d+)?\s*(?:g|ml)\s*\)\s*$",
    re.I,
)


@dataclass
class _Cell:
    line: OCRLineResult
    text: str
    x_left: float
    y_center: float
    height: float
    column: int = -1


@dataclass
class _Column:
    index: int
    cells: List[_Cell]
    x_left: float
    kind: str = "unknown"


class TableLayoutNormalizer:
    """Normalise multi-column nutrition tables using OCR geometry."""

    def __init__(self) -> None:
        self.serving_parser = ServingParser()

    # ------------------------------------------------------------------

    def normalize(
        self,
        lines: Sequence[OCRLineResult],
        image: Optional[np.ndarray] = None,
        ocr_engine: Any = None,
    ) -> List[OCRLineResult]:
        """Return lines with multi-column table rows collapsed.

        If the geometry does not show at least two nutrient value columns,
        the original lines are returned unchanged.
        """
        lines = list(lines or [])
        if len(lines) < 4:
            return lines

        boxes = [self._box_metrics(line) for line in lines]
        if any(box is None for box in boxes):
            return lines

        image_width = float(image.shape[1]) if image is not None else 0.0
        if image_width <= 0:
            image_width = max((b[2] for b in boxes if b), default=0.0)

        label_indices = [
            i for i, line in enumerate(lines)
            if self._is_nutrient_label(line.text)
            and not self._is_header_line(line.text)
        ]
        if len(label_indices) < 2:
            return lines

        first_label_y = min(boxes[i][1] for i in label_indices)
        last_label_y = max(boxes[i][1] for i in label_indices)

        # Header lines sit above the first nutrient row.
        header_indices = [
            i for i, line in enumerate(lines)
            if boxes[i][1] <= first_label_y + 12.0
            and self._is_header_line(line.text)
        ]
        header_bottom = max(
            (boxes[i][3] for i in header_indices),
            default=first_label_y - 1.0,
        )

        # Collect unit/percent value cells below the header.
        value_cells: List[_Cell] = []
        for i, line in enumerate(lines):
            if i in header_indices:
                continue
            box = boxes[i]
            if box is None:
                continue
            x1, yc, x2, y2 = box
            if yc <= header_bottom:
                continue
            if yc < first_label_y - 60.0 or yc > last_label_y + 140.0:
                continue
            text = line.text.strip()
            if _VALUE_RE.match(text):
                value_cells.append(
                    _Cell(
                        line=line,
                        text=text,
                        x_left=x1,
                        y_center=yc,
                        height=max(1.0, (y2 - yc) * 2.0),
                    )
                )

        if len(value_cells) < 3:
            return lines

        row_height = statistics.median(c.height for c in value_cells)
        row_height = max(18.0, min(row_height, 90.0))

        # Numeric-only cells (e.g. OCR dropped the unit) are included only
        # when they line up with another value cell on the same row.
        for i, line in enumerate(lines):
            if i in header_indices:
                continue
            box = boxes[i]
            if box is None:
                continue
            x1, yc, x2, y2 = box
            if yc <= header_bottom:
                continue
            if yc < first_label_y - 60.0 or yc > last_label_y + 140.0:
                continue
            text = line.text.strip()
            if not _NUM_ONLY_RE.match(text):
                continue
            if any(
                abs(c.y_center - yc) <= row_height * 0.7 and c.x_left > x1
                for c in value_cells
            ):
                value_cells.append(
                    _Cell(
                        line=line,
                        text=text,
                        x_left=x1,
                        y_center=yc,
                        height=max(1.0, (y2 - yc) * 2.0),
                    )
                )

        # Cluster value cells into columns by their left edge.
        tolerance = max(35.0, image_width * 0.055)
        columns = self._cluster_columns(value_cells, tolerance)
        if len(columns) < 2:
            return lines

        # Map header fragments to the nearest value column.
        header_texts_by_col: dict[int, List[str]] = {c.index: [] for c in columns}
        for i in header_indices:
            box = boxes[i]
            if box is None:
                continue
            x1, yc, x2, y2 = box
            nearest = min(
                columns,
                key=lambda col: abs(col.x_left - x1),
            )
            if abs(nearest.x_left - x1) <= tolerance * 1.8:
                header_texts_by_col[nearest.index].append(lines[i].text.strip())

        for col in columns:
            col.kind = self._classify_column(
                header_texts_by_col.get(col.index, []), col.cells
            )

        nutrient_columns = [c for c in columns if c.kind != "percent"]
        if len(nutrient_columns) < 2:
            return lines

        selected = self._select_column(columns, header_texts_by_col, lines)
        if selected is None:
            return lines

        # Pair labels with values in the selected column.
        selected_cells = sorted(selected.cells, key=lambda c: c.y_center)
        used_cells: set[int] = set()
        label_rows = sorted(label_indices, key=lambda i: boxes[i][1])

        normalized_text: dict[int, str] = {}
        for idx in label_rows:
            label_text = lines[idx].text.strip()
            label_y = boxes[idx][1]

            # A label that already carries a value (e.g. OCR merged the
            # row) needs no pairing.  If the OCR box is a truncated label
            # cell that also captured an adjacent value (for example
            # "S 0,49g" from "Sel 0,49g"), repair the label cell and keep
            # the captured value instead of dropping the row.
            inline = _INLINE_VALUE_RE.search(label_text)
            if inline:
                prefix = label_text[:inline.start()].strip()
                value_part = label_text[inline.start():].strip()
                if self._is_suspicious_label(prefix):
                    # The OCR line carries the merged value too; pass a
                    # label-only line so the repair helper compares against
                    # the truncated label ("S"), not the whole merged text.
                    label_line = OCRLineResult(
                        text=prefix,
                        confidence=lines[idx].confidence,
                        bounding_box=lines[idx].bounding_box,
                    )
                    repaired_label = self._repair_label_cell(
                        image, ocr_engine, label_line
                    )
                    if repaired_label:
                        prefix = repaired_label
                normalized_text[idx] = (
                    f"{prefix} {value_part}" if prefix else label_text
                )
                continue

            # Repair a truncated label such as "S" -> "Sel" before pairing.
            if self._is_suspicious_label(label_text):
                repaired_label = self._repair_label_cell(
                    image, ocr_engine, lines[idx]
                )
                if repaired_label:
                    label_text = repaired_label

            # Find the next unused value cell in this row's vertical band.
            next_label_y = min(
                (
                    boxes[j][1]
                    for j in label_rows
                    if boxes[j][1] > label_y + row_height * 0.4
                ),
                default=last_label_y + row_height * 2.0,
            )
            candidates = [
                c for c in selected_cells
                if id(c) not in used_cells
                and c.y_center >= label_y - row_height * 0.45
                and c.y_center <= label_y + row_height * 1.9
                and c.y_center <= next_label_y + row_height * 0.6
            ]
            if not candidates:
                normalized_text[idx] = label_text
                continue

            # Energy rows often have kJ and kcal in the same column; keep
            # kcal when both are present.
            if self._is_energy_label(label_text):
                kcal = [c for c in candidates if c.text.lower().endswith("kcal")]
                if kcal:
                    candidates = kcal

            chosen = min(candidates, key=lambda c: abs(c.y_center - label_y))
            used_cells.add(id(chosen))
            value_text = chosen.text.strip()

            if self._is_suspicious_value(value_text, label_text):
                repaired_value = self._repair_value_cell(
                    image, ocr_engine, chosen.line
                )
                if repaired_value:
                    value_text = repaired_value

            if _NUM_ONLY_RE.match(value_text):
                inferred = self._infer_unit(label_text, selected.cells)
                numeric_value = float(value_text.replace(",", "."))
                if inferred and self._plausible_mass(
                    label_text, numeric_value
                ):
                    value_text = f"{value_text} {inferred}"
                else:
                    # No safe unit or implausible mass: leave the row
                    # without a value rather than inventing one.
                    normalized_text[idx] = label_text
                    continue

            normalized_text[idx] = f"{label_text} {value_text}"

        # Drop all value cells in the table region; keep headers, footnotes
        # and non-table lines.  The normalised label rows carry the chosen
        # column's values.
        value_line_ids = {id(c.line) for c in value_cells}
        output: List[Tuple[float, int, OCRLineResult]] = []
        for i, line in enumerate(lines):
            if id(line) in value_line_ids:
                continue
            box = boxes[i]
            y = box[1] if box else 0.0
            text = normalized_text.get(i, line.text)
            output.append(
                (
                    y,
                    i,
                    OCRLineResult(
                        text=text,
                        confidence=line.confidence,
                        bounding_box=line.bounding_box,
                    ),
                )
            )

        output.sort(key=lambda item: (item[0], item[1]))
        result = [item[2] for item in output]
        logger.info(
            "TableLayoutNormalizer selected column %s (%s); normalised %d rows.",
            selected.index,
            selected.kind,
            len(normalized_text),
        )
        return result

    # ------------------------------------------------------------------
    # Geometry helpers
    # ------------------------------------------------------------------

    @staticmethod
    def _box_metrics(line: OCRLineResult) -> Optional[Tuple[float, float, float, float]]:
        box = line.bounding_box
        if not box:
            return None
        xs = [float(p[0]) for p in box]
        ys = [float(p[1]) for p in box]
        if not xs or not ys:
            return None
        return min(xs), sum(ys) / len(ys), max(xs), max(ys)

    @staticmethod
    def _cluster_columns(cells: List[_Cell], tolerance: float) -> List[_Column]:
        clusters: List[List[_Cell]] = []
        for cell in sorted(cells, key=lambda c: c.x_left):
            placed = False
            for cluster in clusters:
                mean_x = sum(c.x_left for c in cluster) / len(cluster)
                if abs(cell.x_left - mean_x) <= tolerance:
                    cluster.append(cell)
                    placed = True
                    break
            if not placed:
                clusters.append([cell])

        columns: List[_Column] = []
        for index, cluster in enumerate(clusters):
            mean_x = sum(c.x_left for c in cluster) / len(cluster)
            for cell in cluster:
                cell.column = index
            columns.append(_Column(index=index, cells=cluster, x_left=mean_x))
        return columns

    @staticmethod
    def _classify_column(header_texts: List[str], cells: List[_Cell]) -> str:
        header = " ".join(header_texts).lower()
        percent_cells = sum(1 for c in cells if c.text.strip().endswith("%"))
        if "%" in header or (
            cells and percent_cells / len(cells) >= 0.6
        ):
            return "percent"
        if re.search(r"100\s*g|pour\s*100\s*g|per\s*100\s*g", header):
            return "per_100g"
        if re.search(r"100\s*ml|pour\s*100\s*ml|per\s*100\s*ml", header):
            return "per_100ml"
        if re.search(
            r"per\s*serving|amount\s*per\s*serving|serving|portion|"
            r"\(\s*\d+(?:[.,]\d+)?\s*(?:g|ml)\s*\)",
            header,
        ):
            return "per_serving"
        return "unknown"

    def _select_column(
        self,
        columns: List[_Column],
        header_texts_by_col: dict[int, List[str]],
        lines: Sequence[OCRLineResult],
    ) -> Optional[_Column]:
        # Use every header line for basis detection, including a serving
        # declaration that sits over the label column rather than over a
        # numeric column (for example "Amount per serving").
        header_text = "\n".join(
            line.text
            for line in lines
            if self._is_header_line(line.text)
        )
        basis = self.serving_parser.parse(header_text or "\n".join(
            line.text for line in lines
        ))["type"]

        if basis == "per_100g":
            match = next((c for c in columns if c.kind == "per_100g"), None)
            if match:
                return match
        if basis == "per_100ml":
            match = next((c for c in columns if c.kind == "per_100ml"), None)
            if match:
                return match
        if basis == "per_serving":
            match = next((c for c in columns if c.kind == "per_serving"), None)
            if match:
                return match

        # Fall back to the left-most nutrient column (never a % column).
        return next((c for c in columns if c.kind != "percent"), None)

    # ------------------------------------------------------------------
    # Label / value helpers
    # ------------------------------------------------------------------

    @staticmethod
    def _is_header_line(text: str) -> bool:
        return bool(_HEADER_BASIS_RE.search(text or ""))

    @staticmethod
    def _is_nutrient_label(text: str) -> bool:
        raw = (text or "").strip()
        if not raw:
            return False
        low = raw.lower()
        if len(low) <= 2:
            return low in {"s", "se", "sel", "fat", "fib"}
        # OCR sometimes merges a truncated label and an adjacent value
        # into one fragment, e.g. "S 0,49g".
        merged = re.match(r"^\s*([A-Za-zÀ-ÿ]{1,3})\s+\d", raw)
        if merged and len(merged.group(1)) <= 2:
            return merged.group(1).lower() in {"s", "se", "fat", "fib"}
        return any(keyword in low for keyword in _LABEL_KEYWORDS)

    @staticmethod
    def _is_energy_label(text: str) -> bool:
        return bool(re.search(r"energie|énergie|energy|calorie", text or "", re.I))

    @staticmethod
    def _is_suspicious_label(text: str) -> bool:
        raw = (text or "").strip()
        return len(raw) <= 2 or raw.lower() in {"s", "se"}

    @staticmethod
    def _is_suspicious_value(text: str, label: str) -> bool:
        raw = (text or "").strip()
        if _NUM_ONLY_RE.match(raw):
            return True
        match = _VALUE_RE.match(raw)
        if not match:
            return True
        value = float(match.group(1).replace(",", "."))
        unit = match.group(2).lower()
        if unit in {"g", "mg"} and value > 100 and not re.search(
            r"energy|energie|énergie|calorie|sodium|salt|sel", label, re.I
        ):
            return True
        return False

    @staticmethod
    def _plausible_mass(label: str, value: float) -> bool:
        if TableLayoutNormalizer._is_energy_label(label):
            return value > 0
        if re.search(r"salt|sel|sodium", label, re.I):
            return 0 <= value <= 100
        # A per-100 g / per-serving mass row above 100 g is an OCR
        # corruption, not a real value.
        return 0 <= value <= 100

    @staticmethod
    def _infer_unit(label: str, cells: List[_Cell]) -> Optional[str]:
        units: List[str] = []
        for cell in cells:
            match = _VALUE_RE.match(cell.text.strip())
            if not match:
                continue
            unit = match.group(2).lower()
            if unit != "%":
                units.append(unit)
        if not units:
            return None
        if TableLayoutNormalizer._is_energy_label(label):
            if "kcal" in units:
                return "kcal"
            if "kj" in units:
                return "kj"
            return None
        mass_units = [u for u in units if u in {"g", "mg", "mcg"}]
        if not mass_units:
            return None
        return max(set(mass_units), key=mass_units.count)

    # ------------------------------------------------------------------
    # Targeted cell re-OCR
    # ------------------------------------------------------------------

    @staticmethod
    def _crop_cell(image: np.ndarray, line: OCRLineResult) -> Optional[np.ndarray]:
        if image is None or not line.bounding_box:
            return None
        xs = [float(p[0]) for p in line.bounding_box]
        ys = [float(p[1]) for p in line.bounding_box]
        x1, x2 = int(min(xs)), int(max(xs))
        y1, y2 = int(min(ys)), int(max(ys))
        h = max(1, y2 - y1)
        pad_x = max(10, int(h * 0.35))
        pad_y = max(6, int(h * 0.20))
        height, width = image.shape[:2]
        x1 = max(0, x1 - pad_x)
        x2 = min(width, x2 + pad_x)
        y1 = max(0, y1 - pad_y)
        y2 = min(height, y2 + pad_y)
        if x2 <= x1 or y2 <= y1:
            return None
        return image[y1:y2, x1:x2]

    def _repair_label_cell(
        self,
        image: Optional[np.ndarray],
        ocr_engine: Any,
        line: OCRLineResult,
    ) -> Optional[str]:
        if image is None or ocr_engine is None:
            return None
        crop = self._crop_cell(image, line)
        if crop is None:
            return None
        enlarged = cv2.resize(crop, None, fx=3.0, fy=3.0, interpolation=cv2.INTER_CUBIC)
        try:
            result = ocr_engine.extract_text(enlarged)
        except Exception as exc:  # noqa: BLE001
            logger.debug("Label cell re-OCR failed: %s", exc)
            return None
        candidates = [
            l.text.strip() for l in result.lines if l.text.strip()
        ]
        candidates.sort(key=lambda t: len(t), reverse=True)
        for text in candidates:
            if self._is_nutrient_label(text) and len(text) > len(line.text.strip()):
                return text
        return None

    def _repair_value_cell(
        self,
        image: Optional[np.ndarray],
        ocr_engine: Any,
        line: OCRLineResult,
    ) -> Optional[str]:
        if image is None or ocr_engine is None:
            return None
        crop = self._crop_cell(image, line)
        if crop is None:
            return None
        enlarged = cv2.resize(crop, None, fx=3.0, fy=3.0, interpolation=cv2.INTER_CUBIC)
        gray = cv2.cvtColor(enlarged, cv2.COLOR_BGR2GRAY)
        thresholded = cv2.threshold(
            gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU
        )[1]
        thresholded_bgr = cv2.cvtColor(thresholded, cv2.COLOR_GRAY2BGR)
        try:
            result = ocr_engine.extract_text(thresholded_bgr)
        except Exception as exc:  # noqa: BLE001
            logger.debug("Value cell re-OCR failed: %s", exc)
            return None
        candidates = [
            l.text.strip() for l in result.lines if l.text.strip()
        ]
        # Re-OCR can split a stray table rule into a second tiny digit line
        # ("69" + "9").  Pick the best complete cell value instead of
        # joining fragments.
        candidates.sort(key=lambda t: len(t), reverse=True)
        for text in candidates:
            if _VALUE_RE.match(text) or _NUM_ONLY_RE.match(text):
                return text
        return None
