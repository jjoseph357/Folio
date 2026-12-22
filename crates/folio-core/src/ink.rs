use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StrokeTool {
    Pen,
    Pencil,
    Highlighter,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct InkPoint {
    /// Normalized x coordinate (0.0..=1.0 across page width).
    pub x: f32,
    /// Normalized y coordinate (0.0..=1.0 across page height).
    pub y: f32,
    /// Stylus pressure (0.0..=1.0, defaults to 0.5 for mouse/touch).
    pub pressure: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InkStroke {
    pub id: String,
    /// 1-indexed physical page number.
    pub page: usize,
    pub tool: StrokeTool,
    /// Hex color string (e.g. "#1d4ed8", "#facc15").
    pub color: String,
    /// Width as a fraction of page width (e.g. 0.003 for fine pen, 0.024 for highlighter).
    pub width: f32,
    /// Opacity 0.0..=1.0.
    pub opacity: f32,
    /// What erasing left of one stroke: its pieces share this, and are painted as one layer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub part_of: Option<String>,
    pub points: Vec<InkPoint>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StickerItem {
    pub id: String,
    /// 1-indexed physical page number.
    pub page: usize,
    /// Musical symbol or glyph text (e.g. "mf", "𝄋", "⌖", "∨", "1", "rit.").
    pub symbol: String,
    /// Short accessible label (e.g. "Mezzo Forte", "Fermata").
    pub label: String,
    /// Normalized center x (0.0..=1.0).
    pub x: f32,
    /// Normalized center y (0.0..=1.0).
    pub y: f32,
    /// Relative scale (1.0 = default).
    pub scale: f32,
    /// Rotation in degrees.
    pub rotation: f32,
    /// Hex color string.
    pub color: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageAnnotations {
    pub strokes: Vec<InkStroke>,
    pub stickers: Vec<StickerItem>,
}

/// Ramer-Douglas-Peucker simplification in normalized page space to reduce storage and PDF size
/// without losing visible Apple Pencil fidelity.
pub fn simplify_points(points: &[InkPoint], epsilon: f32) -> Vec<InkPoint> {
    if points.len() <= 2 || epsilon <= 0.0 {
        return points.to_vec();
    }

    let first = points[0];
    let last = points[points.len() - 1];
    let mut max_dist = 0.0f32;
    let mut max_idx = 0usize;

    for (i, pt) in points.iter().enumerate().skip(1).take(points.len() - 2) {
        let d = point_to_segment_dist(pt.x, pt.y, first.x, first.y, last.x, last.y);
        if d > max_dist {
            max_dist = d;
            max_idx = i;
        }
    }

    if max_dist > epsilon {
        let mut left = simplify_points(&points[..=max_idx], epsilon);
        let right = simplify_points(&points[max_idx..], epsilon);
        left.pop();
        left.extend(right);
        left
    } else {
        vec![first, last]
    }
}

/// Smooths a raw pointer path with centripetal Catmull-Rom interpolation for natural ink curves.
pub fn smooth_points(points: &[InkPoint], subdivisions: usize) -> Vec<InkPoint> {
    if points.len() < 3 || subdivisions == 0 {
        return points.to_vec();
    }

    let mut out = Vec::with_capacity(points.len() * (subdivisions + 1));
    out.push(points[0]);

    for i in 0..(points.len() - 1) {
        let p0 = points[i.saturating_sub(1)];
        let p1 = points[i];
        let p2 = points[i + 1];
        let p3 = points[(i + 2).min(points.len() - 1)];

        for step in 1..=subdivisions {
            let t = step as f32 / (subdivisions + 1) as f32;
            out.push(catmull_rom(p0, p1, p2, p3, t));
        }
        out.push(p2);
    }

    out
}

fn catmull_rom(p0: InkPoint, p1: InkPoint, p2: InkPoint, p3: InkPoint, t: f32) -> InkPoint {
    let t2 = t * t;
    let t3 = t2 * t;
    let interp = |a: f32, b: f32, c: f32, d: f32| {
        0.5 * ((2.0 * b)
            + (-a + c) * t
            + (2.0 * a - 5.0 * b + 4.0 * c - d) * t2
            + (-a + 3.0 * b - 3.0 * c + d) * t3)
    };
    InkPoint {
        x: interp(p0.x, p1.x, p2.x, p3.x).clamp(0.0, 1.0),
        y: interp(p0.y, p1.y, p2.y, p3.y).clamp(0.0, 1.0),
        pressure: interp(p0.pressure, p1.pressure, p2.pressure, p3.pressure).clamp(0.05, 1.0),
    }
}

/// Fast AABB + exact segment distance hit-test returning IDs of strokes intersecting the eraser circle.
pub fn hit_test_strokes(
    strokes: &[InkStroke],
    page: usize,
    x: f32,
    y: f32,
    radius: f32,
    aspect_ratio: f32,
) -> Vec<String> {
    let aspect = if aspect_ratio > 0.01 { aspect_ratio } else { 0.77 };
    let mut hits = Vec::new();

    for stroke in strokes {
        if stroke.page != page || stroke.points.is_empty() {
            continue;
        }
        let pad = radius + stroke.width * 0.6;

        // Quick bounding box rejection
        let mut min_x = f32::MAX;
        let mut max_x = f32::MIN;
        let mut min_y = f32::MAX;
        let mut max_y = f32::MIN;
        for pt in &stroke.points {
            min_x = min_x.min(pt.x);
            max_x = max_x.max(pt.x);
            min_y = min_y.min(pt.y);
            max_y = max_y.max(pt.y);
        }
        if x + pad < min_x || x - pad > max_x || y + pad * aspect < min_y || y - pad * aspect > max_y
        {
            continue;
        }

        let mut hit = false;
        if stroke.points.len() == 1 {
            let p = stroke.points[0];
            let dx = p.x - x;
            let dy = (p.y - y) / aspect;
            if (dx * dx + dy * dy).sqrt() <= pad {
                hit = true;
            }
        } else {
            for w in stroke.points.windows(2) {
                let d = point_to_segment_dist(
                    x,
                    y / aspect,
                    w[0].x,
                    w[0].y / aspect,
                    w[1].x,
                    w[1].y / aspect,
                );
                if d <= pad {
                    hit = true;
                    break;
                }
            }
        }

        if hit {
            hits.push(stroke.id.clone());
        }
    }

    hits
}

pub fn point_to_segment_dist(px: f32, py: f32, ax: f32, ay: f32, bx: f32, by: f32) -> f32 {
    let abx = bx - ax;
    let aby = by - ay;
    let apx = px - ax;
    let apy = py - ay;
    let len_sq = abx * abx + aby * aby;
    let t = if len_sq > 1e-10 {
        ((apx * abx + apy * aby) / len_sq).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let cx = ax + t * abx;
    let cy = ay + t * aby;
    ((px - cx).powi(2) + (py - cy).powi(2)).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rdp_simplifies_collinear_points() {
        let pts = vec![
            InkPoint { x: 0.1, y: 0.1, pressure: 0.5 },
            InkPoint { x: 0.2, y: 0.2, pressure: 0.5 },
            InkPoint { x: 0.3, y: 0.3, pressure: 0.5 },
            InkPoint { x: 0.4, y: 0.4, pressure: 0.5 },
        ];
        let simplified = simplify_points(&pts, 0.001);
        assert_eq!(simplified.len(), 2);
        assert_eq!(simplified[0].x, 0.1);
        assert_eq!(simplified[1].x, 0.4);
    }

    #[test]
    fn hit_test_detects_nearby_stroke_and_ignores_distant() {
        let strokes = vec![
            InkStroke {
                id: "s1".into(),
                page: 1,
                tool: StrokeTool::Pen,
                color: "#000000".into(),
                width: 0.004,
                opacity: 1.0,
                part_of: None,
                points: vec![
                    InkPoint { x: 0.2, y: 0.5, pressure: 0.5 },
                    InkPoint { x: 0.8, y: 0.5, pressure: 0.5 },
                ],
            },
            InkStroke {
                id: "s2".into(),
                page: 2,
                tool: StrokeTool::Pen,
                color: "#000000".into(),
                width: 0.004,
                opacity: 1.0,
                part_of: None,
                points: vec![
                    InkPoint { x: 0.2, y: 0.5, pressure: 0.5 },
                    InkPoint { x: 0.8, y: 0.5, pressure: 0.5 },
                ],
            },
        ];

        assert_eq!(hit_test_strokes(&strokes, 1, 0.5, 0.505, 0.015, 0.77), vec!["s1"]);
        assert!(hit_test_strokes(&strokes, 1, 0.5, 0.9, 0.015, 0.77).is_empty());
    }
}
