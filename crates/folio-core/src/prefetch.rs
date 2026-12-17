use crate::navigation::{
    JumpMarker, LayoutConfig, resolve_jump, step_backward, step_forward, visible_spread,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrefetchPlan {
    /// 1-indexed page numbers ordered from highest priority (visible now) to lowest (lookahead).
    pub pages_by_priority: Vec<usize>,
    /// Pages that should stay pinned in the bitmap cache to guarantee <1 frame turns & jumps.
    pub keep_alive: Vec<usize>,
}

/// Computes an optimal pre-render queue so normal flips AND D.S./D.C./Coda jumps are instantaneous.
pub fn compute_prefetch_plan(
    total_pages: usize,
    config: &LayoutConfig,
    cursor: usize,
    jump_markers: &[JumpMarker],
    max_cache_pages: usize,
) -> PrefetchPlan {
    if total_pages == 0 {
        return PrefetchPlan {
            pages_by_priority: Vec::new(),
            keep_alive: Vec::new(),
        };
    }

    let budget = max_cache_pages.max(config.pages_per_view.clamp(1, 6));
    let mut seen = HashSet::new();
    let mut ordered = Vec::new();

    let mut push_page = |p: usize| {
        if p >= 1 && p <= total_pages && seen.insert(p) {
            ordered.push(p);
        }
    };

    // Priority 0: Currently visible spread
    let current = visible_spread(total_pages, config, cursor);
    let visible_pages: HashSet<usize> = current.slots.iter().map(|s| s.page_number).collect();
    for slot in &current.slots {
        push_page(slot.page_number);
    }

    // Priority 1: Immediate next spread (most frequent turn direction)
    let next1_cursor = step_forward(total_pages, config, current.cursor);
    let next1 = visible_spread(total_pages, config, next1_cursor);
    for slot in &next1.slots {
        push_page(slot.page_number);
    }

    // Priority 2: Immediate previous spread
    let prev1_cursor = step_backward(total_pages, config, current.cursor);
    let prev1 = visible_spread(total_pages, config, prev1_cursor);
    for slot in &prev1.slots {
        push_page(slot.page_number);
    }

    // Priority 3: Jump marker targets placed on any currently visible page (instant D.S./Coda!)
    for marker in jump_markers {
        if visible_pages.contains(&marker.source_page) {
            let jump = resolve_jump(total_pages, config, current.cursor, marker);
            let jump_spread = visible_spread(total_pages, config, jump.new_cursor);
            for slot in &jump_spread.slots {
                push_page(slot.page_number);
            }
        }
    }

    // Priority 4: 2-step lookahead forward & backward
    let next2_cursor = step_forward(total_pages, config, next1_cursor);
    let next2 = visible_spread(total_pages, config, next2_cursor);
    for slot in &next2.slots {
        push_page(slot.page_number);
    }

    let prev2_cursor = step_backward(total_pages, config, prev1_cursor);
    let prev2 = visible_spread(total_pages, config, prev2_cursor);
    for slot in &prev2.slots {
        push_page(slot.page_number);
    }

    ordered.truncate(budget);
    let keep_alive = ordered.clone();

    PrefetchPlan {
        pages_by_priority: ordered,
        keep_alive,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::navigation::SpreadOrientation;

    #[test]
    fn prefetch_includes_visible_neighbors_and_coda_jump_target() {
        let cfg = LayoutConfig {
            pages_per_view: 2,
            flip_step: 2,
            orientation: SpreadOrientation::Horizontal,
            flip_order: None,
        };
        let markers = vec![JumpMarker {
            id: "to-coda".into(),
            source_page: 2,
            x: 0.9,
            y: 0.85,
            label: "To Coda".into(),
            target_page: 11,
            target_sequence_index: None,
            color: "#d97706".into(),
        }];

        let plan = compute_prefetch_plan(12, &cfg, 0, &markers, 10);
        // Visible: [1, 2], Next: [3, 4], Jump target spread: [11, 12], Next2: [5, 6]
        assert_eq!(plan.pages_by_priority, vec![1, 2, 3, 4, 11, 12, 5, 6]);
    }
}
