use crate::ink::{InkStroke, PageAnnotations, StickerItem, StrokeTool, smooth_points};
use flate2::{Compression, write::ZlibEncoder};
use lopdf::{Dictionary, Document, Object, ObjectId, Stream, dictionary};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::Write;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageDimension {
    pub page: usize,
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfInfo {
    pub page_count: usize,
    pub pages: Vec<PageDimension>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportOptions {
    pub include_annotations: bool,
    /// Optional 1-indexed custom page order to bake into the exported PDF.
    pub custom_page_order: Option<Vec<usize>>,
}

impl Default for ExportOptions {
    fn default() -> Self {
        Self {
            include_annotations: true,
            custom_page_order: None,
        }
    }
}

/// Pictures to put on the pages above ink and stickers: the text labels, drawn by the app because
/// only it has the device's fonts. One picture can be put in several places.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PagePictures {
    pub pictures: Vec<PictureSize>,
    pub places: Vec<PicturePlace>,
}

/// Size in pixels. The pixels themselves (RGBA, one picture after the other) come separately.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PictureSize {
    pub width: usize,
    pub height: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PicturePlace {
    pub picture: usize,
    /// 1-indexed page.
    pub page: usize,
    /// The picture's centre, 0..1 across and down the page as it is shown.
    pub x: f32,
    pub y: f32,
    /// The picture's width as a share of the page's width as it is shown.
    pub width: f32,
}

/// Inspects a PDF in memory and extracts exact page count and page dimensions (in PDF points).
pub fn inspect_pdf(pdf_bytes: &[u8]) -> Result<PdfInfo, String> {
    let doc = Document::load_mem(pdf_bytes).map_err(|e| format!("Failed to parse PDF: {e}"))?;
    let pages_map = doc.get_pages();
    let mut pages = Vec::with_capacity(pages_map.len());

    for (page_num, page_id) in pages_map {
        let (x0, y0, x1, y1, rotation) = get_page_box(&doc, page_id);
        let mut w = (x1 - x0).abs();
        let mut h = (y1 - y0).abs();
        if rotation == 90 || rotation == 270 {
            std::mem::swap(&mut w, &mut h);
        }
        pages.push(PageDimension {
            page: page_num as usize,
            width: w,
            height: h,
        });
    }

    Ok(PdfInfo {
        page_count: pages.len(),
        pages,
    })
}

/// Exports a PDF with vector annotations (highlighter multiply blend, smooth pen/pencil strokes,
/// and music stickers) and pictures of text labels baked directly onto the pages, with optional
/// custom flip-order flattening.
pub fn export_annotated_pdf(
    pdf_bytes: &[u8],
    annotations: &PageAnnotations,
    pictures: &PagePictures,
    picture_pixels: &[u8],
    options: &ExportOptions,
) -> Result<Vec<u8>, String> {
    let mut doc = Document::load_mem(pdf_bytes).map_err(|e| format!("Failed to parse PDF: {e}"))?;
    let pages_map: BTreeMap<u32, ObjectId> = doc.get_pages();

    if options.include_annotations {
        // Group annotations by 1-indexed page
        let mut strokes_by_page: BTreeMap<usize, Vec<&InkStroke>> = BTreeMap::new();
        for stroke in &annotations.strokes {
            strokes_by_page.entry(stroke.page).or_default().push(stroke);
        }
        let mut stickers_by_page: BTreeMap<usize, Vec<&StickerItem>> = BTreeMap::new();
        for sticker in &annotations.stickers {
            stickers_by_page
                .entry(sticker.page)
                .or_default()
                .push(sticker);
        }

        // Create shared Helvetica-Bold font object for stickers if any stickers exist
        let font_id = if !stickers_by_page.is_empty() {
            Some(doc.add_object(dictionary! {
                "Type" => "Font",
                "Subtype" => "Type1",
                "BaseFont" => "Helvetica-Bold",
                "Encoding" => "WinAnsiEncoding",
            }))
        } else {
            None
        };

        let picture_ids = add_pictures(&mut doc, &pictures.pictures, picture_pixels)?;
        let mut places_by_page: BTreeMap<usize, Vec<&PicturePlace>> = BTreeMap::new();
        for place in &pictures.places {
            places_by_page.entry(place.page).or_default().push(place);
        }

        for (&page_num_u32, &page_id) in &pages_map {
            let page_num = page_num_u32 as usize;
            let page_strokes = strokes_by_page.get(&page_num);
            let page_stickers = stickers_by_page.get(&page_num);
            let page_places = places_by_page.get(&page_num);
            if page_strokes.is_none() && page_stickers.is_none() && page_places.is_none() {
                continue;
            }

            let (x0, y0, x1, y1, rotation) = get_page_box(&doc, page_id);
            let box_w = (x1 - x0).abs().max(1.0);
            let box_h = (y1 - y0).abs().max(1.0);

            let mut ext_gstates: Vec<(String, ObjectId)> = Vec::new();
            let mut ops = String::with_capacity(2048);
            ops.push_str("q\n");

            // Transform normalized (0..1, top-left origin) into PDF user space respecting MediaBox & rotation
            if let Some(strokes) = page_strokes {
                let strokes: Vec<&InkStroke> =
                    strokes.iter().copied().filter(|s| !s.points.is_empty()).collect();
                // What erasing left of one stroke is painted by a single S, so it stays one even
                // layer where the pieces overlap.
                let same_piece = |a: &InkStroke, b: &InkStroke| {
                    a.part_of.is_some() && a.part_of == b.part_of
                };
                for (i, pieces) in strokes.chunk_by(|a, b| same_piece(a, b)).enumerate() {
                    let stroke = pieces[0];
                    let gs_name = format!("FolioGS{i}");
                    let gs_dict = match stroke.tool {
                        StrokeTool::Highlighter => dictionary! {
                            "Type" => "ExtGState",
                            "ca" => stroke.opacity.clamp(0.05, 0.9),
                            "CA" => stroke.opacity.clamp(0.05, 0.9),
                            "BM" => "Multiply",
                        },
                        StrokeTool::Pencil => dictionary! {
                            "Type" => "ExtGState",
                            "ca" => (stroke.opacity * 0.88).clamp(0.1, 1.0),
                            "CA" => (stroke.opacity * 0.88).clamp(0.1, 1.0),
                            "BM" => "Normal",
                        },
                        StrokeTool::Pen => dictionary! {
                            "Type" => "ExtGState",
                            "ca" => stroke.opacity.clamp(0.1, 1.0),
                            "CA" => stroke.opacity.clamp(0.1, 1.0),
                            "BM" => "Normal",
                        },
                    };
                    let gs_id = doc.add_object(gs_dict);
                    ext_gstates.push((gs_name.clone(), gs_id));

                    let (r, g, b) = parse_hex_color(&stroke.color);
                    let display_w = if rotation == 90 || rotation == 270 {
                        box_h
                    } else {
                        box_w
                    };
                    let line_w = (stroke.width * display_w).max(0.75);
                    ops.push_str(&format!(
                        "q /{gs_name} gs {r:.3} {g:.3} {b:.3} RG {line_w:.2} w 1 J 1 j\n"
                    ));

                    for piece in pieces {
                        let smoothed = smooth_points(&piece.points, 2);
                        let (sx, sy) = map_norm_to_pdf(smoothed[0].x, smoothed[0].y, x0, y0, box_w, box_h, rotation);
                        ops.push_str(&format!("{sx:.2} {sy:.2} m\n"));
                        if smoothed.len() == 1 {
                            ops.push_str(&format!("{:.2} {:.2} l\n", sx + 0.2, sy));
                        }
                        for pt in &smoothed[1..] {
                            let (px, py) = map_norm_to_pdf(pt.x, pt.y, x0, y0, box_w, box_h, rotation);
                            ops.push_str(&format!("{px:.2} {py:.2} l\n"));
                        }
                    }
                    ops.push_str("S\nQ\n");
                }
            }

            if let (Some(stickers), Some(_)) = (page_stickers, font_id) {
                let display_w = if rotation == 90 || rotation == 270 {
                    box_h
                } else {
                    box_w
                };
                for sticker in stickers {
                    let (r, g, b) = parse_hex_color(&sticker.color);
                    let (px, py) =
                        map_norm_to_pdf(sticker.x, sticker.y, x0, y0, box_w, box_h, rotation);
                    let font_size = (display_w * 0.028 * sticker.scale.clamp(0.4, 3.0)).max(8.0);
                    let ascii_text = sanitize_pdf_sticker_text(&sticker.symbol, &sticker.label);
                    let escaped = escape_pdf_string(&ascii_text);
                    // Subtle rounded-feel badge + centered bold notation mark
                    let approx_w = (ascii_text.len() as f32 * font_size * 0.56).max(font_size * 0.8);
                    let tx = px - approx_w * 0.5;
                    let ty = py - font_size * 0.35;
                    ops.push_str(&format!(
                        "q {r:.3} {g:.3} {b:.3} rg BT /FolioFont {font_size:.1} Tf {tx:.2} {ty:.2} Td ({escaped}) Tj ET Q\n"
                    ));
                }
            }

            let mut xobjects: Vec<(String, ObjectId)> = Vec::new();
            for place in page_places.into_iter().flatten() {
                let (Some(size), Some(&id)) =
                    (pictures.pictures.get(place.picture), picture_ids.get(place.picture))
                else {
                    continue;
                };
                let name = format!("FolioLabel{}", place.picture);
                let (shown_w, shown_h) = if rotation == 90 || rotation == 270 {
                    (box_h, box_w)
                } else {
                    (box_w, box_h)
                };
                let half_w = place.width / 2.0;
                let half_h = half_w * size.height as f32 / size.width as f32 * shown_w / shown_h;
                // Three corners as shown, so the picture stands upright on turned pages too.
                let corner =
                    |nx: f32, ny: f32| map_norm_to_pdf(nx, ny, x0, y0, box_w, box_h, rotation);
                let (ox, oy) = corner(place.x - half_w, place.y + half_h);
                let (rx, ry) = corner(place.x + half_w, place.y + half_h);
                let (tx, ty) = corner(place.x - half_w, place.y - half_h);
                ops.push_str(&format!(
                    "q {:.3} {:.3} {:.3} {:.3} {ox:.3} {oy:.3} cm /{name} Do Q\n",
                    rx - ox,
                    ry - oy,
                    tx - ox,
                    ty - oy,
                ));
                xobjects.push((name, id));
            }

            ops.push_str("Q\n");

            // Attach ExtGState, XObject & Font resources cleanly to this page's Resources dict
            attach_page_resources(&mut doc, page_id, &ext_gstates, &xobjects, font_id)?;
            append_page_content_stream(&mut doc, page_id, ops.into_bytes())?;
        }
    }

    // Optionally reorder or repeat pages according to custom flip order
    if let Some(order) = &options.custom_page_order {
        let valid_ids: Vec<ObjectId> = order
            .iter()
            .filter_map(|&p| pages_map.get(&(p as u32)).copied())
            .collect();
        if !valid_ids.is_empty() {
            apply_page_order(&mut doc, &valid_ids)?;
        }
    }

    let mut out = Vec::new();
    doc.save_to(&mut out)
        .map_err(|e| format!("Failed to export PDF: {e}"))?;
    Ok(out)
}

/// Generates a crisp 6-page engraved sheet music sample score in pure Rust so the app is
/// immediately playable and testable with multi-page spreads, D.S. al Coda, and annotations.
pub fn generate_demo_score_pdf() -> Result<Vec<u8>, String> {
    let mut doc = Document::with_version("1.7");
    let pages_id = doc.new_object_id();

    let font_regular = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Times-Roman",
    });
    let font_bold = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Times-Bold",
    });
    let font_italic = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Times-BoldItalic",
    });

    let page_w = 612.0f32;
    let page_h = 792.0f32;
    let mut page_ids = Vec::new();

    let page_titles = [
        ("Nocturne in E Minor, Op. 12", "Andante espressivo", "mf"),
        ("Section A — Cantabile (Segno)", "dolce", "p"),
        ("Development — Agitato", "cresc. poco a poco", "f"),
        ("Transition — D.S. al Coda (Jump to Page 2)", "rallentando", "mp"),
        ("Coda — Maestoso", "a tempo", "ff"),
        ("Finale — Morendo (Fine)", "diminuendo al fine", "pp"),
    ];

    for page_idx in 0..6usize {
        let page_num = page_idx + 1;
        let mut s = String::with_capacity(8192);

        // Warm crisp paper background
        s.push_str("1 0.996 0.985 rg 0 0 612 792 re f\n");
        s.push_str("0.1 0.1 0.12 RG 0.1 0.1 0.12 rg\n");

        // Header & title
        let (subtitle, tempo, dynamic) = page_titles[page_idx];
        if page_num == 1 {
            s.push_str(&format!(
                "BT /F2 22 Tf 168 738 Td ({}) Tj ET\n",
                escape_pdf_string(subtitle)
            ));
            s.push_str("BT /F1 11 Tf 236 718 Td (Folio Engraved Demo Score) Tj ET\n");
            s.push_str("BT /F3 12 Tf 56 690 Td (Andante espressivo, q = 72) Tj ET\n");
        } else {
            s.push_str(&format!(
                "BT /F1 10 Tf 56 754 Td (Nocturne in E Minor  —  {}) Tj ET\n",
                escape_pdf_string(subtitle)
            ));
        }

        // Page number top-right
        s.push_str(&format!(
            "BT /F2 11 Tf 548 754 Td ({page_num}) Tj ET\n"
        ));

        // Structural markers for testing D.S. al Coda workflow!
        if page_num == 2 {
            s.push_str("0.75 0.35 0.05 rg BT /F2 14 Tf 56 720 Td ([SEGNO %] Start of Repeat) Tj ET 0.1 0.1 0.12 rg\n");
        } else if page_num == 3 {
            s.push_str("0.75 0.35 0.05 rg BT /F2 12 Tf 430 142 Td (To Coda (O) -> p. 5) Tj ET 0.1 0.1 0.12 rg\n");
        } else if page_num == 4 {
            s.push_str("0.75 0.35 0.05 rg BT /F2 13 Tf 382 76 Td (D.S. al Coda -> p. 2) Tj ET 0.1 0.1 0.12 rg\n");
        } else if page_num == 5 {
            s.push_str("0.75 0.35 0.05 rg BT /F2 15 Tf 56 720 Td ((O) CODA) Tj ET 0.1 0.1 0.12 rg\n");
        } else if page_num == 6 {
            s.push_str("0.1 0.1 0.12 rg BT /F3 13 Tf 505 76 Td (Fine) Tj ET\n");
        }

        // Draw 4 Grand Staff Systems per page (3 on page 1 to leave title room)
        let systems = if page_num == 1 { 3 } else { 4 };
        let top_y = if page_num == 1 { 655.0 } else { 688.0 };
        let system_gap = 158.0;

        for sys in 0..systems {
            let treble_top = top_y - (sys as f32) * system_gap;
            let bass_top = treble_top - 64.0;
            let left_x = 56.0f32;
            let right_x = 556.0f32;

            // Left system bracket
            s.push_str("1.6 w\n");
            s.push_str(&format!(
                "{left_x:.1} {:.1} m {left_x:.1} {:.1} l S\n",
                treble_top,
                bass_top - 28.0
            ));

            // 5 staff lines for treble and bass
            s.push_str("0.65 w\n");
            for staff_top in [treble_top, bass_top] {
                for line in 0..5 {
                    let y = staff_top - (line as f32) * 7.0;
                    s.push_str(&format!("{left_x:.1} {y:.1} m {right_x:.1} {y:.1} l S\n"));
                }
            }

            // Clef labels (clean typographic placeholders that render identically across all viewers)
            s.push_str(&format!(
                "BT /F3 14 Tf {:.1} {:.1} Td (G) Tj ET\n",
                left_x + 7.0,
                treble_top - 22.0
            ));
            s.push_str(&format!(
                "BT /F3 13 Tf {:.1} {:.1} Td (F:) Tj ET\n",
                left_x + 7.0,
                bass_top - 18.0
            ));

            // Measure bars (4 measures per system)
            let measure_w = (right_x - (left_x + 36.0)) / 4.0;
            s.push_str("0.9 w\n");
            for m in 1..=4 {
                let mx = left_x + 36.0 + (m as f32) * measure_w;
                s.push_str(&format!(
                    "{mx:.1} {treble_top:.1} m {mx:.1} {:.1} l S\n",
                    bass_top - 28.0
                ));
            }
            // Double barline on final measure of page 6
            if page_num == 6 && sys == systems - 1 {
                s.push_str("3.0 w\n");
                s.push_str(&format!(
                    "{right_x:.1} {treble_top:.1} m {right_x:.1} {:.1} l S\n",
                    bass_top - 28.0
                ));
            }

            // Measure number above start of system
            let measure_num = (page_idx * 16) + (sys * 4) + 1;
            s.push_str(&format!(
                "BT /F3 9 Tf {left_x:.1} {:.1} Td ({measure_num}) Tj ET\n",
                treble_top + 9.0
            ));

            // Dynamic marking between staves on first system
            if sys == 0 {
                s.push_str(&format!(
                    "BT /F3 12 Tf {:.1} {:.1} Td ({dynamic}  {tempo}) Tj ET\n",
                    left_x + 42.0,
                    treble_top - 47.0
                ));
            }

            // Deterministic musical melody + accompaniment notes across all 4 measures
            for m in 0..4 {
                let m_start = left_x + 46.0 + (m as f32) * measure_w;
                let seed = (page_idx * 31 + sys * 13 + m * 7) as i32;

                // Treble eighth/quarter notes with stems & beams
                let mut prev_stem_top: Option<(f32, f32)> = None;
                for n in 0..4 {
                    let nx = m_start + (n as f32) * (measure_w * 0.22);
                    let pitch_step = ((seed + n * 3 + (n % 2) * 2) % 9) as f32;
                    let ny = treble_top - 28.0 + pitch_step * 3.5;

                    // Oval notehead
                    draw_notehead(&mut s, nx, ny, 3.6, 2.5);
                    // Stem
                    let stem_x = nx + 3.4;
                    let stem_y = ny + 22.0;
                    s.push_str(&format!("0.9 w {stem_x:.1} {ny:.1} m {stem_x:.1} {stem_y:.1} l S\n"));

                    // Beam pairs of eighth notes
                    if n % 2 == 1 {
                        if let Some((px, py)) = prev_stem_top {
                            s.push_str(&format!(
                                "2.8 w {px:.1} {py:.1} m {stem_x:.1} {stem_y:.1} l S\n"
                            ));
                        }
                    }
                    prev_stem_top = Some((stem_x, stem_y));
                }

                // Bass half-note arpeggio / chord
                for b in 0..2 {
                    let bx = m_start + (b as f32) * (measure_w * 0.44);
                    let bass_step = ((seed + b * 4) % 7) as f32;
                    let by = bass_top - 24.5 + bass_step * 3.5;
                    draw_notehead(&mut s, bx, by, 3.6, 2.5);
                    let stem_x = bx - 3.4;
                    s.push_str(&format!(
                        "0.9 w {stem_x:.1} {by:.1} m {stem_x:.1} {:.1} l S\n",
                        by - 20.0
                    ));
                }
            }
        }

        let content_id = doc.add_object(Stream::new(dictionary! {}, s.into_bytes()));
        let resources = dictionary! {
            "Font" => dictionary! {
                "F1" => font_regular,
                "F2" => font_bold,
                "F3" => font_italic,
            },
        };
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), page_w.into(), page_h.into()],
            "Resources" => resources,
            "Contents" => content_id,
        });
        page_ids.push(Object::Reference(page_id));
    }

    doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => page_ids.clone(),
            "Count" => page_ids.len() as i64,
        }),
    );

    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
    });
    doc.trailer.set("Root", catalog_id);

    let mut out = Vec::new();
    doc.save_to(&mut out)
        .map_err(|e| format!("Failed to generate demo score PDF: {e}"))?;
    Ok(out)
}

fn draw_notehead(s: &mut String, cx: f32, cy: f32, rx: f32, ry: f32) {
    // 4-segment cubic Bezier approximation of an ellipse
    let kx = rx * 0.55228;
    let ky = ry * 0.55228;
    s.push_str(&format!(
        "{:.2} {:.2} m {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c f\n",
        cx + rx, cy,
        cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry,
        cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy,
        cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry,
        cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy,
    ));
}

fn get_page_box(doc: &Document, page_id: ObjectId) -> (f32, f32, f32, f32, i64) {
    let rotation = get_inherited_int(doc, page_id, b"Rotate").unwrap_or(0).rem_euclid(360);
    let box_vals = get_inherited_box(doc, page_id, b"CropBox")
        .or_else(|| get_inherited_box(doc, page_id, b"MediaBox"))
        .unwrap_or((0.0, 0.0, 612.0, 792.0));
    (box_vals.0, box_vals.1, box_vals.2, box_vals.3, rotation)
}

fn get_inherited_box(doc: &Document, mut id: ObjectId, key: &[u8]) -> Option<(f32, f32, f32, f32)> {
    for _ in 0..16 {
        let dict = doc.get_dictionary(id).ok()?;
        if let Ok(obj) = dict.get(key) {
            if let Ok(arr) = doc.dereference(obj).and_then(|(_, o)| o.as_array()) {
                if arr.len() >= 4 {
                    let n = |o: &Object| -> Option<f32> {
                        match o {
                            Object::Integer(i) => Some(*i as f32),
                            Object::Real(f) => Some(*f),
                            _ => None,
                        }
                    };
                    if let (Some(a), Some(b), Some(c), Some(d)) =
                        (n(&arr[0]), n(&arr[1]), n(&arr[2]), n(&arr[3]))
                    {
                        return Some((a, b, c, d));
                    }
                }
            }
        }
        id = dict.get(b"Parent").ok()?.as_reference().ok()?;
    }
    None
}

fn get_inherited_int(doc: &Document, mut id: ObjectId, key: &[u8]) -> Option<i64> {
    for _ in 0..16 {
        let dict = doc.get_dictionary(id).ok()?;
        if let Ok(obj) = dict.get(key) {
            if let Ok(val) = obj.as_i64() {
                return Some(val);
            }
        }
        id = dict.get(b"Parent").ok()?.as_reference().ok()?;
    }
    None
}

fn map_norm_to_pdf(
    nx: f32,
    ny: f32,
    x0: f32,
    y0: f32,
    box_w: f32,
    box_h: f32,
    rotation: i64,
) -> (f32, f32) {
    match rotation {
        90 => (x0 + ny * box_w, y0 + nx * box_h),
        180 => (x0 + (1.0 - nx) * box_w, y0 + ny * box_h),
        270 => (x0 + (1.0 - ny) * box_w, y0 + (1.0 - nx) * box_h),
        _ => (x0 + nx * box_w, y0 + (1.0 - ny) * box_h),
    }
}

/// Adds each picture once, as an image with its transparency beside it.
fn add_pictures(
    doc: &mut Document,
    sizes: &[PictureSize],
    pixels: &[u8],
) -> Result<Vec<ObjectId>, String> {
    let mut rest = pixels;
    let mut ids = Vec::with_capacity(sizes.len());
    for size in sizes {
        let count = size.width * size.height;
        if count == 0 || rest.len() < count * 4 {
            return Err("A text label's picture is incomplete".to_string());
        }
        let (rgba, after) = rest.split_at(count * 4);
        rest = after;
        let mut colors = Vec::with_capacity(count * 3);
        let mut alphas = Vec::with_capacity(count);
        for px in rgba.chunks_exact(4) {
            colors.extend_from_slice(&px[..3]);
            alphas.push(px[3]);
        }
        // Fast compression: flat colors get small anyway, and someone is waiting.
        let mut add = |space: &str, data: Vec<u8>, mask: Option<ObjectId>| -> Result<ObjectId, String> {
            let mut packed = ZlibEncoder::new(Vec::new(), Compression::fast());
            let data = packed
                .write_all(&data)
                .and_then(|()| packed.finish())
                .map_err(|e| format!("Failed to compress a text label: {e}"))?;
            let mut dict = dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => size.width as i64,
                "Height" => size.height as i64,
                "ColorSpace" => space,
                "BitsPerComponent" => 8,
                "Filter" => "FlateDecode",
            };
            if let Some(mask) = mask {
                dict.set("SMask", Object::Reference(mask));
            }
            Ok(doc.add_object(Stream::new(dict, data)))
        };
        let mask = add("DeviceGray", alphas, None)?;
        ids.push(add("DeviceRGB", colors, Some(mask))?);
    }
    Ok(ids)
}

/// The page's resources. Many PDFs keep them on a parent, for all pages together.
fn inherited_resources(doc: &Document, mut id: ObjectId) -> Dictionary {
    for _ in 0..16 {
        let Ok(dict) = doc.get_dictionary(id) else { break };
        if let Ok(found) = dict.get(b"Resources") {
            return doc
                .dereference(found)
                .and_then(|(_, o)| o.as_dict())
                .cloned()
                .unwrap_or_default();
        }
        let Ok(parent) = dict.get(b"Parent").and_then(Object::as_reference) else { break };
        id = parent;
    }
    Dictionary::new()
}

fn attach_page_resources(
    doc: &mut Document,
    page_id: ObjectId,
    ext_gstates: &[(String, ObjectId)],
    xobjects: &[(String, ObjectId)],
    font_id: Option<ObjectId>,
) -> Result<(), String> {
    // The page gets its own copy, with the additions
    let mut resources = inherited_resources(doc, page_id);
    let fonts: Vec<(String, ObjectId)> =
        font_id.map(|id| ("FolioFont".to_string(), id)).into_iter().collect();
    for (kind, added) in [("ExtGState", ext_gstates), ("XObject", xobjects), ("Font", &fonts)] {
        if added.is_empty() {
            continue;
        }
        let mut dict = resources
            .get(kind.as_bytes())
            .and_then(|o| doc.dereference(o))
            .and_then(|(_, o)| o.as_dict())
            .cloned()
            .unwrap_or_default();
        for (name, id) in added {
            dict.set(name.as_bytes(), Object::Reference(*id));
        }
        resources.set(kind, Object::Dictionary(dict));
    }

    let page_dict = doc
        .get_dictionary_mut(page_id)
        .map_err(|e| format!("Failed to mutate page dictionary: {e}"))?;
    page_dict.set("Resources", Object::Dictionary(resources));
    Ok(())
}

fn append_page_content_stream(
    doc: &mut Document,
    page_id: ObjectId,
    overlay_bytes: Vec<u8>,
) -> Result<(), String> {
    // Wrap existing content with q / Q so page CTM state never leaks into our overlay!
    let save_id = doc.add_object(Stream::new(dictionary! {}, b"q\n".to_vec()));
    let restore_and_overlay = {
        let mut buf = b"\nQ\n".to_vec();
        buf.extend_from_slice(&overlay_bytes);
        doc.add_object(Stream::new(dictionary! {}, buf))
    };

    let existing_contents = doc
        .get_dictionary(page_id)
        .ok()
        .and_then(|d| d.get(b"Contents").ok())
        // The list of streams can be an object of its own; a list inside a list is not allowed.
        .map(|o| match doc.dereference(o) {
            Ok((_, Object::Array(streams))) => Object::Array(streams.clone()),
            _ => o.clone(),
        });

    let new_contents = match existing_contents {
        Some(Object::Reference(r)) => Object::Array(vec![
            Object::Reference(save_id),
            Object::Reference(r),
            Object::Reference(restore_and_overlay),
        ]),
        Some(Object::Array(mut arr)) => {
            let mut combined = Vec::with_capacity(arr.len() + 2);
            combined.push(Object::Reference(save_id));
            combined.append(&mut arr);
            combined.push(Object::Reference(restore_and_overlay));
            Object::Array(combined)
        }
        _ => Object::Reference(restore_and_overlay),
    };

    let page_dict = doc
        .get_dictionary_mut(page_id)
        .map_err(|e| format!("Failed to update page contents: {e}"))?;
    page_dict.set("Contents", new_contents);
    Ok(())
}

fn apply_page_order(doc: &mut Document, ordered_page_ids: &[ObjectId]) -> Result<(), String> {
    let root_id = doc
        .trailer
        .get(b"Root")
        .and_then(Object::as_reference)
        .map_err(|_| "PDF missing Root catalog".to_string())?;
    let pages_root_id = doc
        .get_dictionary(root_id)
        .and_then(|d| d.get(b"Pages"))
        .and_then(Object::as_reference)
        .map_err(|_| "PDF missing Pages root".to_string())?;

    // Clone duplicated pages so each entry in Kids has a distinct Page object
    let mut final_kids = Vec::with_capacity(ordered_page_ids.len());
    let mut seen = std::collections::HashSet::new();

    for &pid in ordered_page_ids {
        let target_id = if seen.insert(pid) {
            pid
        } else {
            let cloned = doc
                .get_dictionary(pid)
                .map_err(|e| format!("Failed to clone repeated page: {e}"))?
                .clone();
            doc.add_object(Object::Dictionary(cloned))
        };
        if let Ok(page_dict) = doc.get_dictionary_mut(target_id) {
            page_dict.set("Parent", Object::Reference(pages_root_id));
        }
        final_kids.push(Object::Reference(target_id));
    }

    let pages_dict = doc
        .get_dictionary_mut(pages_root_id)
        .map_err(|e| format!("Failed to update Pages tree: {e}"))?;
    pages_dict.set("Count", Object::Integer(final_kids.len() as i64));
    pages_dict.set("Kids", Object::Array(final_kids));
    Ok(())
}

fn parse_hex_color(hex: &str) -> (f32, f32, f32) {
    let trimmed = hex.trim().trim_start_matches('#');
    if trimmed.len() == 6 {
        let r = u8::from_str_radix(&trimmed[0..2], 16).unwrap_or(0);
        let g = u8::from_str_radix(&trimmed[2..4], 16).unwrap_or(0);
        let b = u8::from_str_radix(&trimmed[4..6], 16).unwrap_or(0);
        return (r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0);
    }
    (0.1, 0.1, 0.1)
}

fn sanitize_pdf_sticker_text(symbol: &str, label: &str) -> String {
    // Map musical Unicode symbols to clean WinAnsi fallback text for standard PDF Type1 fonts
    let mapped = match symbol {
        "𝄋" => "Segno",
        "⌖" | "𝄌" => "Coda",
        "𝄐" => "fermata",
        "∨" => "V",
        "∏" => "Dn",
        "△" => "Up",
        "♯" => "#",
        "♭" => "b",
        "♮" => "nat",
        other => other,
    };
    let ascii: String = mapped
        .chars()
        .filter(|c| c.is_ascii_graphic() || *c == ' ')
        .collect();
    if ascii.trim().is_empty() {
        label
            .chars()
            .filter(|c| c.is_ascii_graphic() || *c == ' ')
            .take(12)
            .collect()
    } else {
        ascii
    }
}

fn escape_pdf_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '(' => out.push_str("\\("),
            ')' => out.push_str("\\)"),
            c if c.is_ascii() => out.push(c),
            _ => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ink::InkPoint;

    fn page_content(doc: &Document, page: u32) -> String {
        let content = doc.get_page_content(doc.get_pages()[&page]).unwrap();
        String::from_utf8_lossy(&content).into_owned()
    }

    /// The six numbers that place a label on the page.
    fn placed(content: &str) -> Vec<f32> {
        let end = content.find(" cm /FolioLabel0 Do").expect("a label on the page");
        let start = content[..end].rfind("q ").unwrap() + 2;
        content[start..end].split(' ').map(|n| n.parse().unwrap()).collect()
    }

    const KEEP_ORDER: ExportOptions =
        ExportOptions { include_annotations: true, custom_page_order: None };

    /// A label of 4 x 2 pixels, a quarter of the page wide, on pages 1 and 2.
    fn one_label() -> (PagePictures, Vec<u8>) {
        let place = |page| PicturePlace { picture: 0, page, x: 0.5, y: 0.25, width: 0.25 };
        let pictures = PagePictures {
            pictures: vec![PictureSize { width: 4, height: 2 }],
            places: vec![place(1), place(2)],
        };
        (pictures, [[220, 38, 38, 128]; 8].concat())
    }

    #[test]
    fn labels_are_put_where_they_are_shown_and_stored_once() {
        let (pictures, pixels) = one_label();
        let pdf = generate_demo_score_pdf().unwrap();
        let exported =
            export_annotated_pdf(&pdf, &PageAnnotations::default(), &pictures, &pixels, &KEEP_ORDER)
                .unwrap();
        let doc = Document::load_mem(&exported).unwrap();
        // 612 x 792 points: a quarter wide is 153, half as high, centred on (306, 594).
        assert_eq!(placed(&page_content(&doc, 1)), [153.0, 0.0, 0.0, 76.5, 229.5, 555.75]);
        assert_eq!(placed(&page_content(&doc, 2)), [153.0, 0.0, 0.0, 76.5, 229.5, 555.75]);
        assert!(!page_content(&doc, 3).contains("FolioLabel"));
        let images: Vec<&Stream> = doc
            .objects
            .values()
            .filter_map(|o| o.as_stream().ok())
            .filter(|s| s.dict.get(b"Subtype").and_then(Object::as_name).is_ok_and(|n| n == b"Image"))
            .collect();
        assert_eq!(images.len(), 2, "one picture and its transparency");
        let picture = images.iter().find(|s| s.dict.has(b"SMask")).unwrap();
        let mask = picture.dict.get(b"SMask").and_then(Object::as_reference).unwrap();
        let data = |s: &Stream| s.decompressed_content().unwrap();
        assert_eq!(data(picture), [[220, 38, 38]; 8].concat());
        assert_eq!(data(doc.get_object(mask).unwrap().as_stream().unwrap()), [128; 8]);
    }

    #[test]
    fn labels_stand_upright_on_turned_pages() {
        let (pictures, pixels) = one_label();
        let mut doc = Document::load_mem(&generate_demo_score_pdf().unwrap()).unwrap();
        let page = doc.get_pages()[&1];
        doc.get_dictionary_mut(page).unwrap().set("Rotate", 90);
        let mut pdf = Vec::new();
        doc.save_to(&mut pdf).unwrap();
        let exported =
            export_annotated_pdf(&pdf, &PageAnnotations::default(), &pictures, &pixels, &KEEP_ORDER)
                .unwrap();
        // Shown 792 wide: 198 x 99, its width running up the page before the turn.
        assert_eq!(
            placed(&page_content(&Document::load_mem(&exported).unwrap(), 1)),
            [0.0, 198.0, -99.0, 0.0, 202.5, 297.0]
        );
    }

    #[test]
    fn a_page_keeps_its_music_when_resources_and_contents_are_kept_elsewhere() {
        let (pictures, pixels) = one_label();
        let mut doc = Document::load_mem(&generate_demo_score_pdf().unwrap()).unwrap();
        let page = doc.get_pages()[&1];
        // Resources on the parent, and the list of contents as an object of its own.
        let dict = doc.get_dictionary_mut(page).unwrap();
        let resources = dict.remove(b"Resources").unwrap();
        let contents = dict.remove(b"Contents").unwrap();
        let parent = dict.get(b"Parent").and_then(Object::as_reference).unwrap();
        doc.get_dictionary_mut(parent).unwrap().set("Resources", resources);
        let list = doc.add_object(Object::Array(vec![contents]));
        doc.get_dictionary_mut(page).unwrap().set("Contents", Object::Reference(list));
        let mut pdf = Vec::new();
        doc.save_to(&mut pdf).unwrap();

        let exported =
            export_annotated_pdf(&pdf, &PageAnnotations::default(), &pictures, &pixels, &KEEP_ORDER)
                .unwrap();
        let doc = Document::load_mem(&exported).unwrap();
        let page = doc.get_dictionary(doc.get_pages()[&1]).unwrap();
        let resources = page.get(b"Resources").and_then(Object::as_dict).unwrap();
        assert!(resources.get(b"Font").and_then(Object::as_dict).unwrap().has(b"F2"));
        assert!(resources.get(b"XObject").and_then(Object::as_dict).unwrap().has(b"FolioLabel0"));
        let parts = page.get(b"Contents").and_then(Object::as_array).unwrap();
        assert!(parts.iter().all(|p| {
            doc.get_object(p.as_reference().unwrap()).unwrap().as_stream().is_ok()
        }));
        assert_eq!(parts.len(), 3);
    }

    #[test]
    fn a_label_without_all_its_pixels_is_an_error() {
        let (pictures, pixels) = one_label();
        let pdf = generate_demo_score_pdf().unwrap();
        let none = PageAnnotations::default();
        assert!(export_annotated_pdf(&pdf, &none, &pictures, &pixels[1..], &KEEP_ORDER).is_err());
    }

    #[test]
    fn demo_score_generates_six_valid_pages() {
        let pdf = generate_demo_score_pdf().expect("demo score should build");
        let info = inspect_pdf(&pdf).expect("generated PDF should parse");
        assert_eq!(info.page_count, 6);
        assert!((info.pages[0].width - 612.0).abs() < 0.1);
        assert!((info.pages[0].height - 792.0).abs() < 0.1);
    }

    #[test]
    fn export_bakes_annotations_and_custom_order() {
        let pdf = generate_demo_score_pdf().unwrap();
        let annotations = PageAnnotations {
            strokes: vec![InkStroke {
                id: "hl1".into(),
                page: 1,
                tool: StrokeTool::Highlighter,
                color: "#facc15".into(),
                width: 0.025,
                opacity: 0.4,
                part_of: None,
                points: vec![
                    InkPoint { x: 0.1, y: 0.3, pressure: 0.5 },
                    InkPoint { x: 0.5, y: 0.3, pressure: 0.5 },
                    InkPoint { x: 0.8, y: 0.3, pressure: 0.5 },
                ],
            }],
            stickers: vec![StickerItem {
                id: "st1".into(),
                page: 1,
                symbol: "mf".into(),
                label: "Mezzo Forte".into(),
                x: 0.25,
                y: 0.4,
                scale: 1.0,
                rotation: 0.0,
                color: "#b91c1c".into(),
            }],
        };

        let exported = export_annotated_pdf(
            &pdf,
            &annotations,
            &PagePictures::default(),
            &[],
            &ExportOptions {
                include_annotations: true,
                custom_page_order: Some(vec![1, 2, 3, 2, 5, 6]),
            },
        )
        .expect("export should succeed");

        let info = inspect_pdf(&exported).expect("exported PDF should be valid");
        assert_eq!(info.page_count, 6);
    }

    #[test]
    fn what_erasing_left_of_a_stroke_is_exported_as_one_layer() {
        let piece = |id: &str, part_of: Option<&str>, y: f32| InkStroke {
            id: id.into(),
            page: 1,
            tool: StrokeTool::Highlighter,
            color: "#facc15".into(),
            width: 0.025,
            opacity: 0.4,
            part_of: part_of.map(Into::into),
            points: vec![
                InkPoint { x: 0.1, y, pressure: 0.5 },
                InkPoint { x: 0.8, y, pressure: 0.5 },
            ],
        };
        let annotations = PageAnnotations {
            strokes: vec![
                piece("a", Some("a"), 0.300),
                piece("b", Some("a"), 0.305),
                piece("c", Some("c"), 0.310),
                piece("d", None, 0.315),
                piece("e", None, 0.320),
            ],
            stickers: vec![],
        };
        let options = ExportOptions { include_annotations: true, custom_page_order: None };
        let pdf = generate_demo_score_pdf().unwrap();
        let exported =
            export_annotated_pdf(&pdf, &annotations, &PagePictures::default(), &[], &options).unwrap();
        let doc = Document::load_mem(&exported).unwrap();
        let content = page_content(&doc, 1);
        let ink = &content[content.find("/FolioGS0 gs").expect("ink on the page")..];
        assert_eq!(ink.matches(" gs ").count(), 4);
        assert_eq!(ink.matches("\nS\n").count(), 4);
        assert_eq!(ink.matches(" m\n").count(), 5);
    }
}
