/** Attribute Tauri looks for: on mousedown on the element itself it starts a window drag (children do not inherit it). */
export const dragRegion = (isOverlay: boolean) => (isOverlay ? ({ "data-tauri-drag-region": "" } as const) : ({} as const));
