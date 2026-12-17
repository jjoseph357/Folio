use folio_core::{
    ExportOptions, ImageInput, InkPoint, InkStroke, JumpMarker, LayoutConfig, PageAnnotations,
    ink, navigation, pdf_engine, prefetch,
};
use js_sys::{Array, Uint8Array};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn visible_spread(
    total_pages: usize,
    config_js: JsValue,
    cursor: usize,
) -> Result<JsValue, JsValue> {
    let config: LayoutConfig = serde_wasm_bindgen::from_value(config_js)?;
    let spread = navigation::visible_spread(total_pages, &config, cursor);
    serde_wasm_bindgen::to_value(&spread).map_err(Into::into)
}

#[wasm_bindgen]
pub fn step_forward(
    total_pages: usize,
    config_js: JsValue,
    cursor: usize,
) -> Result<usize, JsValue> {
    let config: LayoutConfig = serde_wasm_bindgen::from_value(config_js)?;
    Ok(navigation::step_forward(total_pages, &config, cursor))
}

#[wasm_bindgen]
pub fn step_backward(
    total_pages: usize,
    config_js: JsValue,
    cursor: usize,
) -> Result<usize, JsValue> {
    let config: LayoutConfig = serde_wasm_bindgen::from_value(config_js)?;
    Ok(navigation::step_backward(total_pages, &config, cursor))
}

#[wasm_bindgen]
pub fn resolve_jump(
    total_pages: usize,
    config_js: JsValue,
    current_cursor: usize,
    marker_js: JsValue,
) -> Result<JsValue, JsValue> {
    let config: LayoutConfig = serde_wasm_bindgen::from_value(config_js)?;
    let marker: JumpMarker = serde_wasm_bindgen::from_value(marker_js)?;
    let res = navigation::resolve_jump(total_pages, &config, current_cursor, &marker);
    serde_wasm_bindgen::to_value(&res).map_err(Into::into)
}

#[wasm_bindgen]
pub fn compute_prefetch_plan(
    total_pages: usize,
    config_js: JsValue,
    cursor: usize,
    markers_js: JsValue,
    max_cache_pages: usize,
) -> Result<JsValue, JsValue> {
    let config: LayoutConfig = serde_wasm_bindgen::from_value(config_js)?;
    let markers: Vec<JumpMarker> = serde_wasm_bindgen::from_value(markers_js)?;
    let plan = prefetch::compute_prefetch_plan(
        total_pages,
        &config,
        cursor,
        &markers,
        max_cache_pages,
    );
    serde_wasm_bindgen::to_value(&plan).map_err(Into::into)
}

#[wasm_bindgen]
pub fn simplify_stroke(points_js: JsValue, epsilon: f32) -> Result<JsValue, JsValue> {
    let points: Vec<InkPoint> = serde_wasm_bindgen::from_value(points_js)?;
    let out = ink::simplify_points(&points, epsilon);
    serde_wasm_bindgen::to_value(&out).map_err(Into::into)
}

#[wasm_bindgen]
pub fn smooth_stroke(points_js: JsValue, subdivisions: usize) -> Result<JsValue, JsValue> {
    let points: Vec<InkPoint> = serde_wasm_bindgen::from_value(points_js)?;
    let out = ink::smooth_points(&points, subdivisions);
    serde_wasm_bindgen::to_value(&out).map_err(Into::into)
}

#[wasm_bindgen]
pub fn hit_test_strokes(
    strokes_js: JsValue,
    page: usize,
    x: f32,
    y: f32,
    radius: f32,
    aspect_ratio: f32,
) -> Result<JsValue, JsValue> {
    let strokes: Vec<InkStroke> = serde_wasm_bindgen::from_value(strokes_js)?;
    let hits = ink::hit_test_strokes(&strokes, page, x, y, radius, aspect_ratio);
    serde_wasm_bindgen::to_value(&hits).map_err(Into::into)
}

#[wasm_bindgen]
pub fn inspect_pdf(pdf_bytes: &[u8]) -> Result<JsValue, JsValue> {
    let info = pdf_engine::inspect_pdf(pdf_bytes).map_err(|e| JsValue::from_str(&e))?;
    serde_wasm_bindgen::to_value(&info).map_err(Into::into)
}

#[wasm_bindgen]
pub fn images_to_pdf(image_arrays: Array) -> Result<Uint8Array, JsValue> {
    let mut buffers: Vec<Vec<u8>> = Vec::with_capacity(image_arrays.length() as usize);
    for item in image_arrays.iter() {
        let arr = Uint8Array::new(&item);
        buffers.push(arr.to_vec());
    }
    let inputs: Vec<ImageInput<'_>> = buffers
        .iter()
        .map(|b| ImageInput { bytes: b.as_slice() })
        .collect();
    let pdf = pdf_engine::images_to_pdf(&inputs).map_err(|e| JsValue::from_str(&e))?;
    Ok(Uint8Array::from(pdf.as_slice()))
}

#[wasm_bindgen]
pub fn export_annotated_pdf(
    pdf_bytes: &[u8],
    annotations_js: JsValue,
    options_js: JsValue,
) -> Result<Uint8Array, JsValue> {
    let annotations: PageAnnotations = serde_wasm_bindgen::from_value(annotations_js)?;
    let options: ExportOptions = serde_wasm_bindgen::from_value(options_js)?;
    let out = pdf_engine::export_annotated_pdf(pdf_bytes, &annotations, &options)
        .map_err(|e| JsValue::from_str(&e))?;
    Ok(Uint8Array::from(out.as_slice()))
}

#[wasm_bindgen]
pub fn generate_demo_score_pdf() -> Result<Uint8Array, JsValue> {
    let pdf = pdf_engine::generate_demo_score_pdf().map_err(|e| JsValue::from_str(&e))?;
    Ok(Uint8Array::from(pdf.as_slice()))
}
