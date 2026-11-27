"""
Layout reconstruction service.

Reconstructs OCR reading order using bounding box coordinates.
Nutrition labels are tables (label column + value column, sometimes a
second language column), and PaddleOCR's detection order is NOT
guaranteed to follow visual reading order — detections can arrive in
roughly-top-to-bottom order but interleaved across columns, which
would otherwise scramble "Energy" onto the wrong row's value.

This groups detections into rows by Y-coordinate proximity, then
sorts each row left-to-right by X-coordinate, producing true reading
order before any text parsing happens.
"""

from typing import List

from app.services.ocr_engine import OCRLineResult

# Vertical distance (px) within which two detections are considered
# part of the same text row. Images are normalized to a consistent
# resolution range by ImagePreprocessor (PREPROCESS_MIN/MAX_DIMENSION),
# so a fixed pixel threshold is stable across inputs.
_ROW_THRESHOLD = 15.0


class LayoutReconstructor:
    """
    Groups OCR detections into rows using their Y coordinates,
    then sorts each row from left to right.
    """

    def reconstruct(self, lines: List[OCRLineResult]) -> List[OCRLineResult]:
        """Reorder detections into left-to-right, top-to-bottom reading order.

        Args:
            lines: Raw OCR detections in whatever order the engine
                returned them.

        Returns:
            The same detections, reordered. Nothing is dropped or
            modified beyond order.
        """
        if not lines:
            return []

        # Each row tracks its member lines plus a running mean Y, so a
        # row's matching threshold follows the row's actual center as
        # it grows instead of anchoring forever to the first line's Y
        # (which would let a row's rows gradually drift out of range
        # on the taller tables real labels often have).
        rows: List[dict] = []  # [{"mean_y": float, "lines": [...]}]

        for line in lines:
            box = line.bounding_box
            if not box:
                # No coordinates to group by — keep it, own row.
                rows.append({"mean_y": None, "lines": [line]})
                continue

            y_center = sum(point[1] for point in box) / len(box)

            best_row = None
            best_dist = None
            for row in rows:
                if row["mean_y"] is None:
                    continue
                dist = abs(row["mean_y"] - y_center)
                if dist <= _ROW_THRESHOLD and (best_dist is None or dist < best_dist):
                    best_row = row
                    best_dist = dist

            if best_row is None:
                rows.append({"mean_y": y_center, "lines": [line]})
            else:
                n = len(best_row["lines"])
                best_row["mean_y"] = (best_row["mean_y"] * n + y_center) / (n + 1)
                best_row["lines"].append(line)

        # Sort rows top-to-bottom, then each row's detections left-to-right.
        rows.sort(key=lambda r: r["mean_y"] if r["mean_y"] is not None else 0.0)

        reconstructed: List[OCRLineResult] = []
        for row in rows:
            row_lines = row["lines"]
            row_lines.sort(
                key=lambda l: min((p[0] for p in l.bounding_box), default=0.0)
            )
            reconstructed.extend(row_lines)

        return reconstructed