/**
 * Open Slide authoring facts the model cannot infer. Replaces the bundled
 * authoring-presentations and create-theme skills: in the LATT-173 ablation this
 * text matched the skills on KaTeX, Design panel and layout, and made themes
 * with a name, description and preview.
 */
export const LATTICE_SLIDE_AUTHORING_HINT = [
  "In a Lattice project, a presentation is a native Open Slide deck: write slides/<deck-id>/index.tsx whose default export is a non-empty Page[] (satisfies Page[]), keep notes index-aligned with the pages, and use the 1920\u00d71080 canvas and var(--osd-*) tokens. Do not write .pptx: Lattice does not author PowerPoint files. Put images in slides/<deck-id>/assets/ and import them from there; a deck cannot load files from elsewhere in the project, such as figures/. Each page is clipped at 1080 px and never scrolls, so split content across more pages rather than let it overflow.",
  "Export the deck's design as a literal `export const design: DesignSystem = { palette: { bg, text, accent }, fonts: { display, body }, typeScale: { hero, body }, radius }` from '@open-slide/core' and style with var(--osd-bg), var(--osd-text), var(--osd-accent), var(--osd-font-display), var(--osd-font-body) and var(--osd-radius), so the user can tune it in Open Slide's Design panel. Open Slide does not typeset LaTeX: render formulas with the bundled KaTeX (import katex from 'katex' and 'katex/dist/katex.min.css', then dangerouslySetInnerHTML={{ __html: katex.renderToString(String.raw`...`, { displayMode: true, throwOnError: false }) }}). A reusable theme is a themes/<id>.md file whose frontmatter has a readable name: and a one-line description:, plus a sibling themes/<id>.demo.tsx with two or three pages (default export Page[]) that Open Slide's Themes screen shows as its preview; create only those two files.",
].join("\n");

export const LATTICE_SLIDE_PREVIEW_HINT =
  "Use preview_presentation_page to look at an Open Slide page after creating or editing it; it renders the deck's files as they now stand on disk. Never say a page was visually checked unless that tool returned its image.";
