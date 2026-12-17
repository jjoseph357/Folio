use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum SpreadOrientation {
    #[default]
    Horizontal,
    Vertical,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutConfig {
    /// Number of pages displayed simultaneously (1..=6).
    pub pages_per_view: usize,
    /// Number of sequence positions to advance/rewind per flip (1..=6).
    pub flip_step: usize,
    /// Horizontal (side-by-side) or vertical (stacked) multi-page spread.
    pub orientation: SpreadOrientation,
    /// Optional custom 1-indexed page playback sequence (e.g. [1,2,3,4,2,3,5,6]).
    /// When None or empty, defaults to natural order 1..=total_pages.
    pub flip_order: Option<Vec<usize>>,
}

impl Default for LayoutConfig {
    fn default() -> Self {
        Self {
            pages_per_view: 1,
            flip_step: 1,
            orientation: SpreadOrientation::Horizontal,
            flip_order: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JumpMarker {
    pub id: String,
    /// 1-indexed physical page where this jump button is placed.
    pub source_page: usize,
    /// Normalized x position (0.0..=1.0) on the source page.
    pub x: f32,
    /// Normalized y position (0.0..=1.0) on the source page.
    pub y: f32,
    /// Display label (e.g. "D.S.", "To Coda", "D.C.", "Fine").
    pub label: String,
    /// 1-indexed physical destination page.
    pub target_page: usize,
    /// Optional exact 0-indexed position in `flip_order`.
    pub target_sequence_index: Option<usize>,
    /// Accent color hex (e.g. "#d97706").
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpreadSlot {
    /// 0-indexed position within the effective playback sequence.
    pub sequence_index: usize,
    /// 1-indexed physical page number in the PDF.
    pub page_number: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpreadView {
    /// Clamped 0-indexed cursor into the effective sequence.
    pub cursor: usize,
    /// Visible page slots in display order.
    pub slots: Vec<SpreadSlot>,
    /// Total length of the effective playback sequence.
    pub sequence_len: usize,
    /// Maximum valid cursor position.
    pub max_cursor: usize,
    pub can_prev: bool,
    pub can_next: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JumpResult {
    pub new_cursor: usize,
    pub target_page: usize,
    pub previous_cursor: usize,
}

/// Resolves the active 1-indexed page sequence, filtering out invalid page numbers.
pub fn effective_sequence(total_pages: usize, config: &LayoutConfig) -> Vec<usize> {
    if total_pages == 0 {
        return Vec::new();
    }
    if let Some(order) = &config.flip_order {
        let filtered: Vec<usize> = order
            .iter()
            .copied()
            .filter(|&p| p >= 1 && p <= total_pages)
            .collect();
        if !filtered.is_empty() {
            return filtered;
        }
    }
    (1..=total_pages).collect()
}

fn normalized_pages_per_view(config: &LayoutConfig) -> usize {
    config.pages_per_view.clamp(1, 6)
}

fn normalized_flip_step(config: &LayoutConfig) -> usize {
    config.flip_step.clamp(1, 6)
}

pub fn max_cursor_for(seq_len: usize, pages_per_view: usize) -> usize {
    seq_len.saturating_sub(pages_per_view.max(1))
}

/// Computes the currently visible spread given total pages, layout config, and cursor.
pub fn visible_spread(total_pages: usize, config: &LayoutConfig, cursor: usize) -> SpreadView {
    let seq = effective_sequence(total_pages, config);
    if seq.is_empty() {
        return SpreadView {
            cursor: 0,
            slots: Vec::new(),
            sequence_len: 0,
            max_cursor: 0,
            can_prev: false,
            can_next: false,
        };
    }

    let ppv = normalized_pages_per_view(config);
    let max_cursor = max_cursor_for(seq.len(), ppv);
    let clamped_cursor = cursor.min(max_cursor);
    let end = (clamped_cursor + ppv).min(seq.len());

    let slots = (clamped_cursor..end)
        .map(|idx| SpreadSlot {
            sequence_index: idx,
            page_number: seq[idx],
        })
        .collect();

    SpreadView {
        cursor: clamped_cursor,
        slots,
        sequence_len: seq.len(),
        max_cursor,
        can_prev: clamped_cursor > 0,
        can_next: clamped_cursor < max_cursor,
    }
}

/// Advances cursor forward by `flip_step`, clamped cleanly to `max_cursor`.
pub fn step_forward(total_pages: usize, config: &LayoutConfig, cursor: usize) -> usize {
    let seq = effective_sequence(total_pages, config);
    if seq.is_empty() {
        return 0;
    }
    let ppv = normalized_pages_per_view(config);
    let step = normalized_flip_step(config);
    let max_cursor = max_cursor_for(seq.len(), ppv);
    cursor.min(max_cursor).saturating_add(step).min(max_cursor)
}

/// Rewinds cursor backward by `flip_step`, clamped to 0.
pub fn step_backward(total_pages: usize, config: &LayoutConfig, cursor: usize) -> usize {
    let seq = effective_sequence(total_pages, config);
    if seq.is_empty() {
        return 0;
    }
    let ppv = normalized_pages_per_view(config);
    let step = normalized_flip_step(config);
    let max_cursor = max_cursor_for(seq.len(), ppv);
    cursor.min(max_cursor).saturating_sub(step)
}

/// Resolves a jump from a placed JumpMarker, accounting for custom flip orders and multi-page spreads.
pub fn resolve_jump(
    total_pages: usize,
    config: &LayoutConfig,
    current_cursor: usize,
    marker: &JumpMarker,
) -> JumpResult {
    let seq = effective_sequence(total_pages, config);
    if seq.is_empty() {
        return JumpResult {
            new_cursor: 0,
            target_page: 1,
            previous_cursor: 0,
        };
    }

    let ppv = normalized_pages_per_view(config);
    let max_cursor = max_cursor_for(seq.len(), ppv);
    let prev = current_cursor.min(max_cursor);

    let target_idx = if let Some(explicit_idx) = marker.target_sequence_index {
        if explicit_idx < seq.len() {
            explicit_idx
        } else {
            find_page_in_sequence(&seq, marker.target_page, prev)
        }
    } else {
        find_page_in_sequence(&seq, marker.target_page, prev)
    };

    let new_cursor = target_idx.min(max_cursor);
    let target_page = seq.get(target_idx).copied().unwrap_or(1);

    JumpResult {
        new_cursor,
        target_page,
        previous_cursor: prev,
    }
}

/// Finds the best index for `target_page` in `seq`:
/// If the page appears multiple times in a custom flip order, prefers the next occurrence
/// after `current_cursor`, falling back to the first occurrence.
fn find_page_in_sequence(seq: &[usize], target_page: usize, current_cursor: usize) -> usize {
    if let Some(pos) = seq
        .iter()
        .enumerate()
        .skip(current_cursor.saturating_add(1))
        .find_map(|(i, &p)| (p == target_page).then_some(i))
    {
        return pos;
    }
    seq.iter()
        .position(|&p| p == target_page)
        .unwrap_or_else(|| target_page.saturating_sub(1).min(seq.len().saturating_sub(1)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_page_spread_with_one_page_flip_rolls_smoothly() {
        let cfg = LayoutConfig {
            pages_per_view: 2,
            flip_step: 1,
            orientation: SpreadOrientation::Horizontal,
            flip_order: None,
        };
        let v0 = visible_spread(5, &cfg, 0);
        assert_eq!(v0.slots.iter().map(|s| s.page_number).collect::<Vec<_>>(), vec![1, 2]);
        assert!(!v0.can_prev);
        assert!(v0.can_next);

        let c1 = step_forward(5, &cfg, v0.cursor);
        let v1 = visible_spread(5, &cfg, c1);
        assert_eq!(v1.slots.iter().map(|s| s.page_number).collect::<Vec<_>>(), vec![2, 3]);

        let c_last = step_forward(5, &cfg, 3);
        let v_last = visible_spread(5, &cfg, c_last);
        assert_eq!(v_last.cursor, 3);
        assert_eq!(v_last.slots.iter().map(|s| s.page_number).collect::<Vec<_>>(), vec![4, 5]);
        assert!(!v_last.can_next);
    }

    #[test]
    fn two_page_spread_with_two_page_flip_clamps_odd_page_count() {
        let cfg = LayoutConfig {
            pages_per_view: 2,
            flip_step: 2,
            orientation: SpreadOrientation::Horizontal,
            flip_order: None,
        };
        assert_eq!(step_forward(5, &cfg, 0), 2);
        assert_eq!(step_forward(5, &cfg, 2), 3); // Shows [4, 5] without blank slot
        assert_eq!(step_backward(5, &cfg, 3), 1);
        assert_eq!(step_backward(5, &cfg, 1), 0);
    }

    #[test]
    fn custom_flip_order_and_ds_coda_jump() {
        let cfg = LayoutConfig {
            pages_per_view: 2,
            flip_step: 1,
            orientation: SpreadOrientation::Horizontal,
            flip_order: Some(vec![1, 2, 3, 4, 2, 3, 5, 6]),
        };
        // Standing at index 3 (pages [4, 2])
        let v = visible_spread(6, &cfg, 3);
        assert_eq!(v.slots.iter().map(|s| s.page_number).collect::<Vec<_>>(), vec![4, 2]);

        let marker = JumpMarker {
            id: "coda".into(),
            source_page: 3,
            x: 0.85,
            y: 0.8,
            label: "To Coda".into(),
            target_page: 5,
            target_sequence_index: None,
            color: "#d97706".into(),
        };
        let jump = resolve_jump(6, &cfg, 4, &marker);
        assert_eq!(jump.new_cursor, 6); // index 6 -> [5, 6]
        assert_eq!(jump.target_page, 5);
        assert_eq!(jump.previous_cursor, 4);
    }
}
